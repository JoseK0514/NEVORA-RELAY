// Live event stream (Server-Sent Events). Durable location_events rows are the source; a
// LISTEN/NOTIFY wakeup only says "look now". Clients load a snapshot with a cursor, then resume here.
import type { ServerResponse } from 'node:http';
import pg from 'pg';
import { type AuthDeps, sessionStillValid } from '../app/auth.ts';
import { cursorOf, parseCursor } from '../app/location-tx.ts';
import { withTx } from '../db/pool.ts';
import { type Scope, seesWholeKitchen } from '../domain/permissions.ts';

interface Subscriber {
  scope: Scope;
  res: ServerResponse;
  epoch: number;
  /** Highest sequence the server has read for this client (delivered, filtered or advanced past). */
  sequence: number;
  /** The last cursor actually sent to the client; every message names it so the client can prove continuity. */
  told: number;
  draining: boolean;
  again: boolean;
  closed: boolean;
  /** Told that the screen was left alone; its tickets keep coming. */
  idle: boolean;
  management: boolean;
  whole: boolean;
}

const MANAGEMENT = ['inventory.view', 'orders.view', 'audit.view', 'config.manage', 'team.manage', 'devices.manage', 'pos.manage', 'exceptions.manage'] as const;

/** The last event of a stream that the server ends, by why it ends. */
const ENDINGS = { locked: 'session.locked', revoked: 'session.revoked', closed: 'location.closed' } as const;

export class EventHub {
  private readonly deps: AuthDeps;
  private readonly subs = new Map<string, Set<Subscriber>>();
  private listener: pg.Client | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private poll: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(deps: AuthDeps) {
    this.deps = deps;
  }

  async start(): Promise<void> {
    await this.listen();
    this.heartbeat = setInterval(() => this.beat(), this.deps.config.heartbeatMs);
    // Fallback: if a notification is ever missed, the next poll still finds the durable rows.
    this.poll = setInterval(() => this.wakeAll(), 3000);
    this.heartbeat.unref();
    this.poll.unref();
  }

  private async listen(): Promise<void> {
    if (this.stopped) return;
    const client = new pg.Client({ connectionString: this.deps.config.database.app });
    client.on('notification', (n) => {
      if (n.payload) this.wake(n.payload);
    });
    client.on('error', () => this.relisten(client));
    client.on('end', () => this.relisten(client));
    try {
      await client.connect();
      await client.query('LISTEN relay_events');
      this.listener = client;
      this.wakeAll();
    } catch {
      this.relisten(client);
    }
  }

  private relisten(old: pg.Client): void {
    if (this.listener !== old && this.listener !== null) return;
    this.listener = null;
    old.removeAllListeners();
    old.end().catch(() => {});
    if (!this.stopped) setTimeout(() => this.listen().catch(() => {}), 1000).unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.poll) clearInterval(this.poll);
    for (const set of this.subs.values()) for (const s of set) this.end(s);
    this.subs.clear();
    const l = this.listener;
    this.listener = null;
    if (l) {
      l.removeAllListeners();
      await l.end().catch(() => {});
    }
  }

  subscriberCount(): number {
    let n = 0;
    for (const s of this.subs.values()) n += s.size;
    return n;
  }

  private send(sub: Subscriber, event: string, data: Record<string, unknown>, id?: string): void {
    if (sub.closed) return;
    sub.res.write(`${id ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  private end(sub: Subscriber): void {
    if (sub.closed) return;
    sub.closed = true;
    sub.res.end();
    this.subs.get(sub.scope.locationId)?.delete(sub);
  }

  /** Attach a response as an event stream starting after `cursor` (the cursor of the client's snapshot). */
  async subscribe(scope: Scope, cursor: string | null, res: ServerResponse): Promise<void> {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write('retry: 2000\n\n');
    const rt = await withTx(this.deps.pool, { businessId: scope.businessId, locationId: scope.locationId }, (tx) =>
      tx.one('SELECT authority_epoch, last_sequence, min_retained_sequence, status FROM location_runtime WHERE location_id = $1', [scope.locationId]),
    );
    const sub: Subscriber = {
      scope,
      res,
      epoch: rt.authority_epoch,
      sequence: rt.last_sequence,
      told: rt.last_sequence,
      draining: false,
      again: false,
      closed: false,
      idle: false,
      management: MANAGEMENT.some((p) => scope.permissions.has(p)),
      whole: seesWholeKitchen(scope),
    };
    const parsed = cursor ? parseCursor(cursor) : null;
    const current = cursorOf(scope.locationId, rt.authority_epoch, rt.last_sequence);
    if (cursor && (!parsed || parsed.locationId !== scope.locationId)) {
      this.send(sub, 'reset.required', { reason: 'invalid_cursor', cursor: current });
    } else if (parsed && parsed.epoch !== rt.authority_epoch) {
      // The location authority changed (recovery). Cached state from the old epoch is not trustworthy.
      this.send(sub, 'authority.changed', { epoch: rt.authority_epoch, status: rt.status, cursor: current });
      this.send(sub, 'reset.required', { reason: 'authority_changed', cursor: current });
    } else if (parsed && (parsed.sequence < rt.min_retained_sequence || parsed.sequence > rt.last_sequence)) {
      // Too old to replay (or from a future this authority never had): reload the snapshot.
      this.send(sub, 'reset.required', { reason: 'cursor_expired', cursor: current });
    } else if (parsed) {
      sub.sequence = parsed.sequence;
    }
    sub.told = sub.sequence;
    this.send(sub, 'stream.open', {
      cursor: cursorOf(scope.locationId, sub.epoch, sub.sequence),
      heartbeatMs: this.deps.config.heartbeatMs,
      authority: { epoch: rt.authority_epoch, status: rt.status },
    });
    let set = this.subs.get(scope.locationId);
    if (!set) {
      set = new Set();
      this.subs.set(scope.locationId, set);
    }
    set.add(sub);
    res.on('close', () => {
      sub.closed = true;
      this.subs.get(scope.locationId)?.delete(sub);
    });
    void this.drain(sub);
  }

  wake(locationId: string): void {
    for (const s of this.subs.get(locationId) ?? []) void this.drain(s);
  }

  private wakeAll(): void {
    for (const id of this.subs.keys()) this.wake(id);
  }

  private visible(sub: Subscriber, e: { station_ids: string[] | null; audience: string }): boolean {
    if (e.audience === 'management') return sub.management;
    if (e.station_ids === null || sub.whole) return true;
    const mine = sub.scope.stationIds;
    return mine === null || e.station_ids.some((s) => mine.includes(s));
  }

  private async drain(sub: Subscriber): Promise<void> {
    if (sub.closed) return;
    if (sub.draining) {
      sub.again = true;
      return;
    }
    sub.draining = true;
    try {
      do {
        sub.again = false;
        const { rt, events } = await withTx(
          this.deps.pool,
          { businessId: sub.scope.businessId, locationId: sub.scope.locationId },
          async (tx) => {
            const rt = await tx.one('SELECT authority_epoch, last_sequence, status FROM location_runtime WHERE location_id = $1', [sub.scope.locationId]);
            const events = (
              await tx.query(
                `SELECT sequence, event_id, event_type, station_ids, audience, order_id, payload, occurred_at FROM location_events
                 WHERE location_id = $1 AND authority_epoch = $2 AND sequence > $3 ORDER BY sequence LIMIT 500`,
                [sub.scope.locationId, sub.epoch, sub.sequence],
              )
            ).rows;
            return { rt, events };
          },
          { readOnly: true, snapshot: true },
        );
        if (rt.authority_epoch !== sub.epoch) {
          sub.epoch = rt.authority_epoch;
          sub.sequence = rt.last_sequence;
          sub.told = sub.sequence;
          const c = cursorOf(sub.scope.locationId, sub.epoch, sub.sequence);
          this.send(sub, 'authority.changed', { epoch: rt.authority_epoch, status: rt.status, cursor: c });
          this.send(sub, 'reset.required', { reason: 'authority_changed', cursor: c });
          continue;
        }
        let accessChanged = false;
        for (const e of events) {
          sub.sequence = e.sequence;
          if (e.event_type === 'access.changed') accessChanged = true;
          // Events outside this client's scope are skipped; the next message still names the last
          // cursor the client was told, so a filtered predecessor never looks like a gap.
          if (!this.visible(sub, e)) continue;
          const previous = cursorOf(sub.scope.locationId, sub.epoch, sub.told);
          sub.told = e.sequence;
          const cursor = cursorOf(sub.scope.locationId, sub.epoch, e.sequence);
          // previousCursor lets the client prove it missed nothing it was entitled to see.
          this.send(
            sub,
            e.event_type,
            { eventId: e.event_id, type: e.event_type, cursor, previousCursor: previous, orderId: e.order_id, payload: e.payload, occurredAt: e.occurred_at },
            cursor,
          );
        }
        if (events.length === 500) sub.again = true;
        else if (sub.told < rt.last_sequence) {
          // Sequences used by stock movements or filtered events: move the cursor without content.
          const previous = cursorOf(sub.scope.locationId, sub.epoch, sub.told);
          sub.sequence = rt.last_sequence;
          sub.told = sub.sequence;
          this.send(sub, 'cursor.advance', { cursor: cursorOf(sub.scope.locationId, sub.epoch, sub.sequence), previousCursor: previous });
        }
        if (accessChanged && !(await this.checkAccess(sub))) return;
      } while (sub.again && !sub.closed);
    } catch {
      // A failed read is retried by the next wakeup or poll; the cursor has not moved past unread rows.
    } finally {
      sub.draining = false;
    }
  }

  /**
   * End streams whose session, device or membership was revoked or locked. Someone who only lost this
   * place is still signed in: they are told `location.closed`, never that their session ended.
   */
  private async checkAccess(sub: Subscriber): Promise<boolean> {
    const state = await sessionStillValid(this.deps, sub.scope.sessionId, sub.scope.membershipId, sub.scope.locationId).catch(() => 'ok' as const);
    if (state === 'ok') return true;
    if (state === 'idle') {
      if (!sub.idle) this.send(sub, 'session.idle', { reason: state });
      sub.idle = true;
      return true;
    }
    this.send(sub, ENDINGS[state], { reason: state });
    this.end(sub);
    return false;
  }

  private beat(): void {
    for (const set of this.subs.values()) {
      for (const sub of set) {
        void this.checkAccess(sub).then((ok) => {
          if (ok) this.send(sub, 'heartbeat', { cursor: cursorOf(sub.scope.locationId, sub.epoch, sub.told), serverTime: new Date().toISOString() });
        });
      }
    }
  }
}
