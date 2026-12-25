// Live state for one location: a board snapshot plus the event stream that follows it.
//
// The store never computes kitchen state. An event only says "something changed"; the store then
// reloads the server's snapshot. If continuity cannot be proven (a gap, an expired cursor, a new
// authority after recovery) it reloads. The same rules as ios/Relay/Core/LiveStore.swift.
import { ApiError, type ApiClient } from './api.ts';
import { hands } from './calm.ts';
import { t } from './i18n.ts';
import { continuity, ServerEventParser, type ServerEvent } from './sse.ts';
import type { Board } from './types.ts';

export type Connection = 'connecting' | 'live' | 'reconnecting';

export interface LiveState {
  board: Board | null;
  boardError: string | null;
  boardAvailable: boolean;
  connection: Connection;
  lastSyncedAt: number | null;
  /** How far the server's clock is ahead of this device's, in milliseconds, when the board last loaded. */
  serverClockOffset: number;
  authorityNotice: string | null;
}

interface StreamPayload {
  cursor?: string;
  previousCursor?: string | null;
}

/** Silence this long means the stream is dead: the server sends a heartbeat every few seconds. */
const SILENCE_MS = 25_000;

export class LiveStore {
  state: LiveState = { board: null, boardError: null, boardAvailable: true, connection: 'connecting', lastSyncedAt: null, serverClockOffset: 0, authorityNotice: null };

  private readonly api: ApiClient;
  private readonly locationId: string;
  private readonly onAccessLost: (error: ApiError) => void;
  /** Told of every change the server reports, for screens that read something other than the board. */
  private readonly onChange: () => void;
  private readonly listeners = new Set<() => void>();
  private stopper: AbortController | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private streamCursor: string | null = null;
  private needsSnapshot = true;
  /** Snapshots are numbered as they are asked for: an older one never replaces a newer one. */
  private asked = 0;
  private shown = 0;

  constructor(api: ApiClient, locationId: string, onAccessLost: (error: ApiError) => void, onChange: () => void = () => {}) {
    this.api = api;
    this.locationId = locationId;
    this.onAccessLost = onAccessLost;
    this.onChange = onChange;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): LiveState => this.state;

  private set(patch: Partial<LiveState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  start(): void {
    if (this.stopper) return;
    this.stopper = new AbortController();
    void this.run(this.stopper.signal);
  }

  stop(): void {
    this.stopper?.abort();
    this.stopper = null;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    if (this.state.connection === 'live') this.set({ connection: 'reconnecting' });
  }

  dismissAuthorityNotice(): void {
    this.set({ authorityNotice: null });
  }

  /** Reload now (after an action, or the retry button). */
  async refresh(): Promise<void> {
    try {
      await this.loadSnapshot(false);
    } catch (error) {
      if (error instanceof ApiError && (error.sessionEnded || error.locked)) this.onAccessLost(error);
      else if (!this.state.board) this.set({ boardError: error instanceof Error ? error.message : String(error) });
    }
  }

  private async run(signal: AbortSignal): Promise<void> {
    let delay = 1000;
    while (!signal.aborted) {
      try {
        if (this.needsSnapshot) await this.loadSnapshot(true);
        await this.consume(signal, () => {
          delay = 1000;
        });
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && (error.sessionEnded || error.locked)) {
          this.onAccessLost(error);
          return;
        }
        if (error instanceof ApiError && error.kind === 'server' && !this.state.board && this.state.boardAvailable) this.set({ boardError: error.message });
        // Anything else is a dropped connection or a timeout: fall through and reconnect.
      }
      if (signal.aborted) return;
      this.set({ connection: 'reconnecting' });
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 10_000);
    }
  }

  /** `gently`: not while a finger is on the screen, so nothing changes under a tap on its way. */
  private async loadSnapshot(adoptCursor: boolean, gently = false): Promise<void> {
    const turn = ++this.asked;
    try {
      const fresh = await this.api.get<Board>(`/locations/${this.locationId}/board`);
      const offset = Date.parse(fresh.serverTime) - Date.now();
      if (gently) await hands.lifted();
      if (turn > this.shown) {
        this.shown = turn;
        this.set({ board: fresh, boardError: null, boardAvailable: true, lastSyncedAt: Date.now(), serverClockOffset: Number.isFinite(offset) ? offset : 0 });
      }
      if (adoptCursor) {
        this.streamCursor = fresh.cursor;
        this.needsSnapshot = false;
      }
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 403) throw error;
      // No kitchen access for this person.
      this.set({ boardAvailable: false, board: null });
      if (adoptCursor) {
        this.streamCursor = null;
        this.needsSnapshot = false;
      }
    }
  }

  private async consume(signal: AbortSignal, onOpen: () => void): Promise<void> {
    const attempt = new AbortController();
    const abort = () => attempt.abort();
    signal.addEventListener('abort', abort, { once: true });
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const heard = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(abort, SILENCE_MS);
    };
    try {
      heard();
      let response: Response;
      try {
        response = await this.api.open('GET', `/locations/${this.locationId}/events`, { query: { cursor: this.streamCursor }, accept: 'text/event-stream', signal: attempt.signal });
      } catch (error) {
        if (error instanceof ApiError && error.kind === 'server') {
          const code = error.status === 423 ? 'SESSION_LOCKED' : error.status === 401 ? 'SESSION_REVOKED' : 'STREAM_REFUSED';
          throw new ApiError('server', t('Your access on this device has ended.'), error.status, code);
        }
        throw error;
      }
      if (!response.body) throw new ApiError('unreachable', '');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      const parser = new ServerEventParser();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        heard();
        for (const event of parser.feed(value)) {
          if (event.name === 'stream.open') onOpen();
          this.handle(event);
        }
      }
    } finally {
      clearTimeout(watchdog);
      signal.removeEventListener('abort', abort);
      attempt.abort();
    }
  }

  private handle(event: ServerEvent): void {
    let payload: StreamPayload = {};
    try {
      payload = JSON.parse(event.data) as StreamPayload;
    } catch {
      // An event with no readable body still counts as "something changed".
    }
    switch (event.name) {
      case 'stream.open':
        if (payload.cursor) this.streamCursor = payload.cursor;
        this.set({ connection: 'live' });
        break;
      case 'heartbeat':
        if (this.state.connection !== 'live') this.set({ connection: 'live' });
        break;
      case 'cursor.advance':
        this.accept(payload);
        break;
      case 'reset.required':
        // The server could not replay from our position. Reload what it holds now.
        this.streamCursor = payload.cursor ?? this.streamCursor;
        this.scheduleRefresh();
        break;
      case 'authority.changed':
        this.streamCursor = payload.cursor ?? this.streamCursor;
        this.set({ board: null, authorityNotice: t('This location was recovered from a backup. Review open orders and stock before continuing.') });
        this.scheduleRefresh();
        break;
      case 'session.revoked':
        throw new ApiError('server', t('Your access on this device has ended.'), 401, 'SESSION_REVOKED');
      case 'session.locked':
        throw new ApiError('server', t('This device was locked.'), 423, 'SESSION_LOCKED');
      default:
        if (this.accept(payload)) this.scheduleRefresh();
    }
  }

  /** Moves the stream position, proving continuity. Returns false for an event already seen. */
  private accept(payload: StreamPayload): boolean {
    if (!payload.cursor) return true;
    const step = continuity(this.streamCursor, payload.cursor, payload.previousCursor);
    if (step === 'duplicate') return false;
    this.streamCursor = payload.cursor;
    if (step === 'gap') {
      // The event does not follow the last one we were told about: something was missed.
      this.scheduleRefresh();
      return false;
    }
    return true;
  }

  /** Coalesces bursts of events into one snapshot reload. */
  private scheduleRefresh(): void {
    this.onChange();
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      if (!this.state.boardAvailable) return;
      this.loadSnapshot(false, true).catch((error: unknown) => {
        if (error instanceof ApiError && (error.sessionEnded || error.locked)) this.onAccessLost(error);
        // Otherwise the stream loop notices a dead connection and reconnects; the banner covers it.
      });
    }, 120);
  }
}
