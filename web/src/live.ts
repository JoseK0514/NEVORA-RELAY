// Live state for one location: a board snapshot plus the event stream that follows it.
//
// The store never computes kitchen state. An event only says "something changed"; the store then
// reloads the server's snapshot. If continuity cannot be proven (a gap, an expired cursor, a new
// authority after recovery) it reloads. The same rules as ios/Relay/Core/LiveStore.swift.
import { ApiError, type ApiClient, placeClosed } from './api.ts';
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
  /** Nobody has used this kitchen screen for a while: the tickets keep coming, and acting takes a PIN. */
  pinRequired: boolean;
  /** Which session the board was read with. After a PIN it may be another person's, with other stations. */
  reader: number;
  authorityNotice: string | null;
}

interface StreamPayload {
  cursor?: string;
  previousCursor?: string | null;
}

/** Silence this long means the stream is dead: the server sends a heartbeat every few seconds. */
const SILENCE_MS = 25_000;
/** Changes that arrive together are read once, this long after the last of them, so that a ticket's
 *  half-finished steps don't flash by ... */
const SETTLE_MS = 120;
/** ... but never later than this after the first: a steady stream must not hold the board back. */
const LONGEST_SETTLE_MS = 500;
/** How long to wait after a board read that failed: twice as long each time, up to the longest. */
const FIRST_PAUSE_MS = 500;
const LONGEST_PAUSE_MS = 10_000;

export class LiveStore {
  state: LiveState = { board: null, boardError: null, boardAvailable: true, connection: 'connecting', lastSyncedAt: null, serverClockOffset: 0, pinRequired: false, reader: 0, authorityNotice: null };

  private readonly api: ApiClient;
  private readonly locationId: string;
  private readonly onAccessLost: (error: ApiError) => void;
  /** Told of every change the server reports, for screens that read something other than the board. */
  private readonly onChange: () => void;
  private readonly listeners = new Set<() => void>();
  private stopper: AbortController | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the read that is waiting has to go ahead, whatever else is reported. */
  private readBy = 0;
  /** A read for a reported change is on its way. It is never cut short: another follows it if need be. */
  private catchingUp = false;
  /** The stream is up and the server is heard on it. */
  private streaming = false;
  /** Board reads that failed in a row while the board was known to be old. */
  private failedReads = 0;
  private streamCursor: string | null = null;
  private needsSnapshot = true;
  /** Snapshots are numbered as they are asked for: an older one never replaces a newer one. */
  private asked = 0;
  private shown = 0;
  /** The first snapshot asked for after the last reported change. Until it is shown, the board is old. */
  private needed = 0;
  /** Counts the sessions this place was followed with. */
  private reader = 0;
  /** A new session is being opened: nothing is read until that is over. */
  private changing: { over: Promise<void>; end: () => void; following: boolean; lost: boolean } | null = null;
  /** The last attempt to open one did not get as far as a person with a name: whoever acts types their PIN first. */
  private nobody = false;
  private stopped = false;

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
    this.stopped = false;
    this.stopper = new AbortController();
    void this.run(this.stopper.signal);
  }

  stop(): void {
    this.stopped = true;
    this.stopper?.abort();
    this.stopper = null;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this.streaming = false;
    if (this.state.connection === 'live') this.set({ connection: 'reconnecting' });
  }

  /** Learned from the answer to an action, or when the page opened, before the stream says it. */
  leftAlone(): void {
    if (!this.state.pinRequired) this.set({ pinRequired: true });
  }

  /**
   * Goes on with another session, which `open` opens and says whose it is. The tickets stay on the
   * screen. The server ends the old session as it opens the new one, and what it says about that end
   * is not listened to. If `open` fails the screen still asks for a PIN, whatever the server says.
   */
  async changeSession(open: () => Promise<void>): Promise<void> {
    const before = this.api.sessionToken;
    const following = this.stopper !== null || this.changing?.following === true;
    this.stopper?.abort();
    this.stopper = null;
    this.reader += 1;
    if (this.changing) this.changing.following = following;
    else {
      let end = () => {};
      const over = new Promise<void>((resolve) => {
        end = resolve;
      });
      this.changing = { over, end, following, lost: false };
    }
    const { changing } = this;
    try {
      await open();
      this.nobody = false;
      this.set({ pinRequired: false });
    } catch (error) {
      this.nobody = true;
      // The answer was lost on its way: the old session may have ended, and nobody can tell. Nothing is
      // read with it while the PIN can be typed again, or that end would close the board under it.
      if (error instanceof ApiError && error.kind !== 'server') changing.lost = true;
      if (changing.lost && this.api.sessionToken === before) {
        this.streaming = false;
        if (following && !this.stopped) this.set({ connection: 'reconnecting' });
      } else this.changed();
      throw error;
    }
    this.changed();
  }

  /** Reads on with the session there is now, whichever that is. */
  changed(): void {
    const { changing } = this;
    if (!changing) return;
    this.changing = null;
    this.needsSnapshot = true;
    changing.end();
    if (changing.following && !this.stopped) this.start();
  }

  /** The session ended or was locked, or this place was closed to the person: there is nothing left to follow here. */
  private ended(error: ApiError): void {
    this.stop();
    this.onAccessLost(error);
  }

  /** The stream reported a change that the board on screen does not hold yet, or the last read failed. */
  private get behind(): boolean {
    return this.state.boardAvailable && this.shown < this.needed;
  }

  /** Live means both: the server is heard, and the board it reported on can be read. */
  private showConnection(): void {
    if (!this.streaming) return;
    const connection = this.behind && this.failedReads > 0 ? 'reconnecting' : 'live';
    if (this.state.connection !== connection) this.set({ connection });
  }

  dismissAuthorityNotice(): void {
    this.set({ authorityNotice: null });
  }

  /** Reload now (after an action, on coming back to the page, or the retry button). */
  async refresh(): Promise<void> {
    const turn = this.asked + 1;
    try {
      await this.loadSnapshot(false);
    } catch (error) {
      if (error instanceof ApiError && error.endsAccess) this.ended(error);
      else if (this.state.board) this.notRefreshed(turn);
      else this.set({ boardError: error instanceof Error ? error.message : String(error) });
    }
  }

  /**
   * The tickets stay, and nobody can tell how old they are: the screen says when they were last read, as
   * it does for a change that could not be read, and this goes on until one read works.
   */
  private notRefreshed(turn: number): void {
    // One that was asked for later is on screen already.
    if (turn <= this.shown) return;
    this.needed = Math.max(this.needed, turn);
    this.failedReads += 1;
    this.showConnection();
    if (!this.catchingUp && !this.refreshTimer) this.catchUpIn(this.pause());
  }

  /** How long to leave the server alone after reads that failed. */
  private pause(): number {
    return Math.min(FIRST_PAUSE_MS * 2 ** (this.failedReads - 1), LONGEST_PAUSE_MS);
  }

  private async run(signal: AbortSignal): Promise<void> {
    let delay = 1000;
    while (!signal.aborted) {
      try {
        if (this.needsSnapshot) await this.loadSnapshot(true);
        if (signal.aborted) return;
        await this.consume(signal, () => {
          delay = 1000;
        });
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && error.endsAccess) {
          this.ended(error);
          return;
        }
        if (error instanceof ApiError && error.kind === 'server' && !this.state.board && this.state.boardAvailable) this.set({ boardError: error.message });
        // Anything else is a dropped connection or a timeout: fall through and reconnect.
      }
      if (signal.aborted) return;
      this.streaming = false;
      this.set({ connection: 'reconnecting' });
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 10_000);
    }
  }

  /** The board as the session that is on now reads it. What was asked for with an earlier one is asked again. */
  private async readBoard(gently: boolean): Promise<{ board: Board; offset: number; reader: number }> {
    for (;;) {
      while (this.changing) await this.changing.over;
      const reader = this.reader;
      try {
        const board = await this.api.get<Board>(`/locations/${this.locationId}/board`);
        const offset = Date.parse(board.serverTime) - Date.now();
        if (gently) await hands.lifted();
        if (reader === this.reader) return { board, offset, reader };
      } catch (error) {
        if (reader === this.reader) throw error;
      }
    }
  }

  /** `gently`: not while a finger is on the screen, so nothing changes under a tap on its way. */
  private async loadSnapshot(adoptCursor: boolean, gently = false): Promise<void> {
    const turn = ++this.asked;
    try {
      const { board: fresh, offset, reader } = await this.readBoard(gently);
      if (turn > this.shown) {
        this.shown = turn;
        this.failedReads = 0;
        this.set({ board: fresh, boardError: null, boardAvailable: true, lastSyncedAt: Date.now(), serverClockOffset: Number.isFinite(offset) ? offset : 0, pinRequired: this.nobody || fresh.pinRequired === true, reader });
        this.showConnection();
        if (!this.catchingUp) {
          // Reads work, so there is no pause left to wait out. This one may still have been asked
          // for before the last change.
          if (this.refreshTimer) clearTimeout(this.refreshTimer);
          this.refreshTimer = null;
          if (this.behind) this.catchUpIn(SETTLE_MS);
        }
      }
      if (adoptCursor) {
        this.streamCursor = fresh.cursor;
        this.needsSnapshot = false;
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) throw placeClosed();
      if (!(error instanceof ApiError) || error.status !== 403) throw error;
      // No kitchen access for this person.
      if (turn > this.shown) {
        this.shown = turn;
        this.failedReads = 0;
        this.set({ boardAvailable: false, board: null });
        this.showConnection();
      }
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
          if (error.status === 404) throw placeClosed();
          if (error.pinRequired) throw error;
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
        this.streaming = true;
        this.showConnection();
        // A change reported before the connection dropped is not reported again: read the board now.
        if (this.behind) this.catchUpIn(0);
        break;
      case 'heartbeat':
        this.streaming = true;
        this.showConnection();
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
        // An answer still on its way is from before the recovery.
        this.shown = this.asked;
        this.set({ board: null, authorityNotice: t('This location was recovered from a backup. Review open orders and stock before continuing.') });
        this.scheduleRefresh();
        break;
      case 'session.idle':
        // The tickets keep coming. The board is read again for what it no longer offers, such as Undo.
        this.leftAlone();
        this.scheduleRefresh();
        break;
      case 'session.revoked':
        throw new ApiError('server', t('Your access on this device has ended.'), 401, 'SESSION_REVOKED');
      case 'session.locked':
        throw new ApiError('server', t('This device was locked.'), 423, 'SESSION_LOCKED');
      case 'location.closed':
        throw placeClosed();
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

  /** The board has to be read again. Bursts of events are read once. */
  private scheduleRefresh(): void {
    this.onChange();
    this.needed = this.asked + 1;
    // While reads fail, the next one is already due, no sooner than its pause allows.
    if (this.failedReads > 0) return;
    this.catchUpIn(this.refreshTimer ? Math.min(SETTLE_MS, Math.max(0, this.readBy - Date.now())) : SETTLE_MS);
  }

  private catchUpIn(ms: number): void {
    if (!this.stopper) return;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    else this.readBy = Date.now() + LONGEST_SETTLE_MS;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.catchUp();
    }, ms);
  }

  /** Reads the board until it holds the last change the stream reported, however often that fails. */
  private async catchUp(): Promise<void> {
    if (this.catchingUp || !this.behind) return;
    this.catchingUp = true;
    try {
      await this.loadSnapshot(false, true);
    } catch (error) {
      if (error instanceof ApiError && error.endsAccess) {
        this.ended(error);
        return;
      }
      this.failedReads += 1;
    } finally {
      this.catchingUp = false;
    }
    this.showConnection();
    if (this.behind) this.catchUpIn(this.failedReads === 0 ? SETTLE_MS : this.pause());
  }
}
