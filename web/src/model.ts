// What the page is showing and who is using it: launch, pairing, PIN unlock, the live board.
// The browser version covers a paired kitchen or pass screen only; owners and managers use the app.
import { ApiClient, ApiError, type CommandReceipt } from './api.ts';
import { t } from './i18n.ts';
import { LiveStore } from './live.ts';
import { deviceNamed, sessionNamed } from './names.ts';
import type { DeviceContext, Meta, SessionLocation, SessionOverview } from './types.ts';

export type Phase = 'launching' | 'unreachable' | 'unpaired' | 'locked' | 'ready';
export type BoardMode = 'station' | 'expediter' | 'none';

export interface Workspace {
  businessName: string;
  role: string;
  location: SessionLocation;
  userName: string;
  mode: BoardMode;
  can(permission: string): boolean;
}

/** Whoever sends the kitchen's actions: a paired screen, or the owner's own session. */
export interface Commander {
  command(type: string, payload: Record<string, unknown>): Promise<CommandReceipt>;
}

/** The pauses between attempts to read whose session it is, after a PIN that was right. */
const WHO_PAUSES_MS = [300, 700, 1500, 3000];

export interface AppState {
  phase: Phase;
  meta: Meta | null;
  deviceContext: DeviceContext | null;
  session: SessionOverview | null;
  workspace: Workspace | null;
  live: LiveStore | null;
  /** Shown on the pairing or unlock screen after access ends. */
  notice: string | null;
  /** Somebody tapped an action on a screen that was left alone: their PIN is asked for over the board. */
  pinAsked: boolean;
}

export function workspaceOf(session: SessionOverview): Workspace | null {
  const wanted = session.device?.locationId;
  for (const business of session.businesses) {
    for (const location of business.locations) {
      if (wanted && location.id !== wanted) continue;
      const can = (permission: string) => location.permissions.includes(permission);
      let mode: BoardMode = 'none';
      if (session.device?.mode === 'station') mode = 'station';
      else if (session.device?.mode === 'expediter') mode = 'expediter';
      else if (can('expedite.view') || can('kitchen.handoff')) mode = 'expediter';
      else if (can('kitchen.work')) mode = 'station';
      return { businessName: business.name, role: business.role, location, userName: session.user.displayName, mode, can };
    }
  }
  return null;
}

export class AppModel {
  state: AppState = { phase: 'launching', meta: null, deviceContext: null, session: null, workspace: null, live: null, notice: null, pinAsked: false };
  readonly api: ApiClient;
  private readonly listeners = new Set<() => void>();
  private retry: ReturnType<typeof setTimeout> | null = null;
  /** The question for a PIN that is open now, and how to answer everything that waits for it. */
  private pin: { answer: Promise<boolean>; settle: (entered: boolean) => void } | null = null;

  constructor(api: ApiClient = new ApiClient()) {
    this.api = api;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): AppState => this.state;

  private set(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** Connects and works out which screen to show. `quietly` keeps the current screen up while trying. */
  async start(quietly = false): Promise<void> {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    if (!quietly) this.set({ phase: 'launching' });
    try {
      const meta = await this.api.get<Meta>('/meta', { credential: 'none' });
      this.set({ meta });
    } catch {
      this.unreachable();
      return;
    }
    if (this.api.sessionToken) {
      try {
        await this.loadSession();
        return;
      } catch (error) {
        if (error instanceof ApiError && (error.sessionEnded || error.locked)) this.api.sessionToken = null;
        else {
          this.unreachable();
          return;
        }
      }
    }
    await this.showPairingOrLock();
  }

  /** The "Can't reach the server" screen keeps trying on its own. */
  private unreachable(): void {
    this.set({ phase: 'unreachable' });
    this.retry = setTimeout(() => void this.start(true), 4000);
  }

  private async showPairingOrLock(): Promise<void> {
    this.set({ session: null, workspace: null });
    if (this.api.deviceToken) {
      try {
        const deviceContext = deviceNamed(await this.api.get<DeviceContext>('/auth/device', { credential: 'device' }));
        this.set({ deviceContext, phase: 'locked' });
        return;
      } catch (error) {
        if (error instanceof ApiError && (error.status === 401 || error.status === 404)) {
          // The pairing was removed by a manager.
          this.api.deviceToken = null;
          this.set({ deviceContext: null, notice: t('This device is no longer paired with the restaurant. Ask a manager for a new pairing code.') });
        } else {
          this.unreachable();
          return;
        }
      }
    }
    this.set({ phase: 'unpaired' });
  }

  private async loadSession(): Promise<void> {
    const session = sessionNamed(await this.api.get<SessionOverview>('/session'));
    const workspace = workspaceOf(session);
    this.state.live?.stop();
    const live = workspace && workspace.mode !== 'none' ? new LiveStore(this.api, workspace.location.id, (error) => this.accessLost(error)) : null;
    if (session.pinRequired) live?.leftAlone();
    this.set({ session, workspace, live, phase: 'ready', notice: null });
    live?.start();
  }

  async pair(code: string): Promise<void> {
    const response = await this.api.post<{ deviceToken: string }>('/auth/devices/enroll', { code }, 'none');
    this.api.sessionToken = null;
    this.api.deviceToken = response.deviceToken;
    this.set({ notice: null });
    await this.showPairingOrLock();
  }

  async unlock(membershipId: string, pin: string): Promise<void> {
    const token = await this.api.post<{ token: string }>('/auth/device/unlock', { membershipId, pin }, 'device');
    this.api.sessionToken = token.token;
    await this.loadSession();
  }

  /** Asks for a PIN over the board. Several actions that need one wait for the same answer. */
  private askForPin(): Promise<boolean> {
    if (!this.pin) {
      let settle = (_entered: boolean) => {};
      const answer = new Promise<boolean>((resolve) => {
        settle = resolve;
      });
      this.pin = { answer, settle };
      this.set({ pinAsked: true });
    }
    return this.pin.answer;
  }

  private closePin(entered: boolean): void {
    const pin = this.pin;
    if (!pin) return;
    this.pin = null;
    this.set({ pinAsked: false });
    pin.settle(entered);
  }

  /** The PIN sheet was closed without a PIN: what was tapped is not sent. */
  cancelPin(): void {
    this.closePin(false);
    // If the answer to a PIN was lost, this finds out whether the session is still there.
    this.state.live?.changed();
  }

  /** Who may unlock this device. The page may have been opened on a screen that was left alone, so it is read when it is needed. */
  async readDevice(): Promise<void> {
    this.set({ deviceContext: deviceNamed(await this.api.get<DeviceContext>('/auth/device', { credential: 'device' })) });
  }

  /**
   * Somebody is back at a screen that was left alone. The board stays as it is, now with their session,
   * and what was tapped goes on. Not before the server has said who they are: the board never acts for
   * somebody it does not name. If that cannot be read, the screen names nobody and asks for a PIN again.
   */
  async returnWithPin(membershipId: string, pin: string): Promise<void> {
    const { live } = this.state;
    if (!live) return;
    await live.changeSession(async () => {
      const token = await this.api.post<{ token: string }>('/auth/device/unlock', { membershipId, pin }, 'device');
      if (this.state.live !== live) return;
      this.api.sessionToken = token.token;
      const session = await this.whoIsIt(live);
      if (session) this.set({ session, workspace: workspaceOf(session) });
    });
    if (this.state.live === live) this.closePin(true);
  }

  /** Whose the new session is. Null when the board has been left meanwhile. */
  private async whoIsIt(live: LiveStore): Promise<SessionOverview | null> {
    for (const pause of [...WHO_PAUSES_MS, null]) {
      try {
        const session = sessionNamed(await this.api.get<SessionOverview>('/session'));
        return this.state.live === live ? session : null;
      } catch (error) {
        if (this.state.live !== live) return null;
        if (error instanceof ApiError && (error.sessionEnded || error.locked)) {
          this.accessLost(error);
          return null;
        }
        if (pause !== null) await new Promise((resolve) => setTimeout(resolve, pause));
      }
    }
    if (this.state.workspace) this.set({ workspace: { ...this.state.workspace, userName: '' } });
    throw new Error(t('Relay couldn’t check who is working. Enter your PIN again.'));
  }

  /** Locks the shared screen so the next person must enter their own PIN. */
  async lock(): Promise<void> {
    try {
      await this.api.post('/auth/lock');
    } catch {
      // Leaving the session on this screen is what matters; the server ends it on its own clock.
    }
    await this.leaveSession(null);
  }

  /** Removes the pairing. The server checks the PIN belongs to someone who manages devices. */
  async removePairing(membershipId: string, pin: string): Promise<void> {
    try {
      await this.api.post('/auth/device/unpair', { membershipId, pin }, 'device');
    } catch (error) {
      // A manager already removed this device: the server has nothing left to forget.
      if (!(error instanceof ApiError) || (error.code !== 'DEVICE_REVOKED' && error.code !== 'DEVICE_NOT_PAIRED')) throw error;
    }
    this.api.deviceToken = null;
    this.set({ deviceContext: null });
    await this.leaveSession(null);
  }

  /** Called from anywhere a request reports that this session ended or was locked. */
  accessLost(error: ApiError): void {
    if (this.state.phase !== 'ready') return;
    const message = error.locked ? t('This device was locked. Enter your PIN to continue.') : t('Your session on this device ended. Enter your PIN to continue.');
    void this.leaveSession(message);
  }

  private async leaveSession(message: string | null): Promise<void> {
    // Drop everything scoped to the person before showing anything else.
    this.state.live?.stop();
    this.api.sessionToken = null;
    this.cancelPin();
    // The lock screen this device showed last stands in until the server confirms it.
    this.set({ live: null, session: null, workspace: null, notice: message, phase: this.state.deviceContext ? 'locked' : 'launching' });
    await this.showPairingOrLock();
  }

  async command(type: string, payload: Record<string, unknown>): Promise<CommandReceipt> {
    const locationId = this.state.workspace?.location.id;
    if (!locationId) throw new ApiError('server', t('Something went wrong. Try again.'));
    // After the PIN the same step is sent, with the versions the ticket had when it was tapped: the
    // server refuses it if the ticket is no longer as it was.
    for (let asked = false; ; ) {
      const { live } = this.state;
      if (live?.getState().pinRequired) {
        if (!(await this.askForPin())) throw SKIPPED;
        asked = true;
      }
      try {
        return await this.api.command(locationId, type, payload);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        if (error.pinRequired && live) {
          live.leftAlone();
          continue;
        }
        error.afterPin = asked;
        if (error.sessionEnded || error.locked) this.accessLost(error);
        throw error;
      }
    }
  }
}

/** The same list as ios/Relay/Core/APIClient.swift. */
const MOVED_ON = new Set([
  'AUTHORITY_EPOCH_MISMATCH', 'TASK_ALREADY_STARTED', 'ALREADY_HANDED_OFF', 'RUN_CLOSED', 'ATTEMPT_CLOSED', 'ATTEMPT_NOT_CURRENT',
  'ATTEMPT_NOT_QUEUED', 'EXCEPTION_ALREADY_RESOLVED', 'COUNT_CLOSED', 'COUNT_ALREADY_FINALIZED', 'ALREADY_CORRECTED',
  'ALREADY_RECONCILED', 'RECOVERY_CLOSED', 'JOB_NOT_FAILED',
]);

/**
 * Someone got there first, or it was changed elsewhere. Other refusals with the same status ("that
 * email is already in use") are about what was entered and must not be described this way.
 */
export const changedElsewhere = (error: ApiError): boolean => error.status === 409 && (error.code.endsWith('_VERSION_CONFLICT') || MOVED_ON.has(error.code));

/** A short title for a refusal, by what kind it is. */
export function refusalTitle(error: unknown): string {
  if (!(error instanceof ApiError)) return t('Couldn’t do that');
  if (error.kind === 'unreachable') return t('Not sent');
  if (changedElsewhere(error)) return t('This changed on another device');
  if (error.code === 'HANDOFF_BLOCKED') return t('Can’t hand off yet');
  if (error.status === 403) return t('Not allowed');
  if (error.code === 'INVALID_PIN') return t('That didn’t match');
  return t('Couldn’t do that');
}

export interface Feedback {
  kind: 'error' | 'success';
  title?: string;
  message: string;
  id: number;
  /** A rare success worth a drawn check mark. */
  mark?: boolean;
}

/**
 * Runs the board's actions. Every action on a ticket changes the ticket's versions, and the
 * server refuses an action that carries old ones. So taps on one ticket are sent one after
 * another, each reading the versions the board holds when its turn comes; taps on different
 * tickets do not wait for each other.
 */
export class ActionRunner {
  pending = new Set<string>();
  feedback: Feedback | null = null;
  /** Being sent right now, so the same thing is never sent twice at once. */
  private readonly running = new Set<string>();
  private readonly lanes = new Map<string, Promise<void>>();
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private counter = 0;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this.version;

  private changed(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  isPending(key: string): boolean {
    return this.pending.has(key);
  }

  confirm(message: string, mark = false): void {
    this.feedback = { kind: 'success', message, id: ++this.counter, mark };
    this.changed();
  }

  fail(error: unknown, title = refusalTitle(error)): void {
    const message = error instanceof Error ? error.message : String(error);
    this.feedback = { kind: 'error', title, message, id: ++this.counter };
    this.changed();
  }

  dismiss(): void {
    this.feedback = null;
    this.changed();
  }

  /** Runs one action now. Resolves true when the server accepted it. */
  async run(key: string, op: () => Promise<unknown>, success?: string): Promise<boolean> {
    // Two taps in one moment: the button could not show yet that the first one went out.
    if (this.running.has(key)) return false;
    this.running.add(key);
    this.pending.add(key);
    this.changed();
    try {
      await op();
      if (success) this.confirm(success);
      return true;
    } catch (error) {
      if (error !== SKIPPED) this.fail(error);
      return false;
    } finally {
      this.running.delete(key);
      this.pending.delete(key);
      this.changed();
    }
  }

  /** Queues an action behind the others on the same ticket. */
  enqueue(lane: string, key: string, op: () => Promise<unknown>, success?: string): Promise<void> {
    if (this.pending.has(key)) return this.lanes.get(lane) ?? Promise.resolve();
    this.pending.add(key);
    this.changed();
    const previous = this.lanes.get(lane) ?? Promise.resolve();
    const next = previous.then(() => this.run(key, op, success)).then(() => undefined);
    this.lanes.set(lane, next);
    void next.then(() => {
      if (this.lanes.get(lane) === next) this.lanes.delete(lane);
    });
    return next;
  }
}

/** Thrown by an action that found nothing left to do (the ticket left the board while it waited). */
export const SKIPPED = Symbol('skipped');
