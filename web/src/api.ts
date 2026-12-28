// Talks to the RELAY server. The same endpoints, credentials and command rules as the iPad app
// (ios/Relay/Core/APIClient.swift, AppModel.command).
import { t } from './i18n.ts';
import { posSaid } from './names.ts';

export type ApiErrorKind = 'server' | 'unreachable' | 'unreadable';

const PLACE_CLOSED = 'LOCATION_CLOSED';
const PIN_REQUIRED = 'PIN_REQUIRED';

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number;
  readonly code: string;
  readonly reasons: string[];
  /** Asked too often: how long until the server listens again. */
  readonly retryAfterSeconds: number | null;
  /** The PIN was typed in between, so the ticket had time to change after the tap. */
  afterPin = false;

  constructor(kind: ApiErrorKind, message: string, status = 0, code = '', reasons: string[] = [], retryAfterSeconds: number | null = null) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
    this.code = code;
    this.reasons = reasons;
    this.retryAfterSeconds = retryAfterSeconds;
  }

  get sessionEnded(): boolean {
    return this.kind === 'server' && this.status === 401 && this.code !== 'INVALID_PIN' && this.code !== 'INVALID_CREDENTIALS';
  }

  get locked(): boolean {
    return this.kind === 'server' && this.status === 423 && this.code !== PIN_REQUIRED;
  }

  /** A kitchen screen that was left alone. The session goes on, and acting takes somebody's PIN. */
  get pinRequired(): boolean {
    return this.kind === 'server' && this.status === 423 && this.code === PIN_REQUIRED;
  }

  /** Still signed in, but this place is no longer open to this person. Only the live store says so. */
  get placeClosed(): boolean {
    return this.code === PLACE_CLOSED;
  }

  /** Nothing more can be read of this place with this session. */
  get endsAccess(): boolean {
    return this.sessionEnded || this.locked || this.placeClosed;
  }
}

export const placeClosed = () => new ApiError('server', t('Your access on this device has ended.'), 404, PLACE_CLOSED);

export const unreachable = () => new ApiError('unreachable', t('Can’t reach the server. Check the connection and try again.'));

/** What the practice kitchen refuses, or its POS, in the words the screens use for it. The most open orders there may be is in the server's sentence. */
export function practiceWording(code: string, said = ''): string | null {
  switch (code) {
    case 'NOT_A_DEMO_RESTAURANT':
      return t('You can only send these orders in the practice kitchen.');
    case 'SAMPLE_ORDERS_FULL':
      return t('The kitchen has %@ open orders. Finish one, then send another.', said.match(/\d+/)?.[0] ?? '12');
    case 'DEMO_HAS_ONE_LOCATION':
      return t('The practice kitchen has one location. Add locations in your own restaurant.');
    case 'DEMO_RESTAURANT':
      return t('The practice kitchen works without a POS. Connect one in your own restaurant.');
    case 'DEMO_NOT_READY':
      return t('The practice kitchen is still getting ready. Try again.');
    case 'PROVIDER_UNAVAILABLE':
    case 'SIMULATOR_UNAVAILABLE':
      return posSaid(said);
    default:
      return null;
  }
}

/** Kitchen refusals in the reader's own language. Anything else shows the server's own sentence. */
export function kitchenWording(code: string, status: number, command?: string): string | null {
  // The server uses the same codes for every step that can be taken back.
  const handoff = command === 'kitchen.undoHandoff';
  switch (code) {
    case 'ORDER_VERSION_CONFLICT':
    case 'RUN_VERSION_CONFLICT':
    case 'ATTEMPT_VERSION_CONFLICT':
    case 'ATTEMPT_NOT_CURRENT':
    case 'ATTEMPT_NOT_QUEUED':
    case 'ATTEMPT_CLOSED':
    case 'TASK_ALREADY_STARTED':
    case 'TASK_ALREADY_READY':
    case 'TASK_NOT_READY':
      return t('Someone changed this on another device first. Check the ticket and try again.');
    case 'TASK_NOT_STARTED':
      return t('Start it before marking it ready.');
    case 'UNDO_WINDOW_CLOSED':
      return handoff ? t('Hand off can only be undone for 30 seconds. If something is missing, open a replacement.') : t('Start can only be undone for 30 seconds. If it won’t be served, report a mistake.');
    case 'UNDO_OTHER_STATION_STARTED':
      return t('Another station has already started this one, so Start can’t be undone.');
    case 'UNDO_NOT_YOURS':
      return handoff ? t('Only the person who tapped Hand off can undo it.') : t('Only the person who tapped Start can undo it.');
    case 'UNDO_NOT_AVAILABLE':
      return handoff ? t('This order is not handed off, so there is nothing to undo.') : t('There is no Start to undo here.');
    case 'UNDO_ORDER_CHANGED':
      return t('The order changed after it was handed off, so this can’t be undone. Check the change on the ticket.');
    case 'ALREADY_HANDED_OFF':
      return t('This order was already handed off.');
    case 'RUN_CLOSED':
      return t('This order was already handed off or canceled.');
    case 'HANDOFF_BLOCKED':
      return t('This order is not ready to hand off yet.');
    case 'NOTHING_TO_REMAKE':
      return t('This one has not been started, so there is nothing to remake.');
    case 'STATION_NOT_ASSIGNED':
      return t('This belongs to a station you are not assigned to.');
    case 'ORDER_IN_RECOVERY':
      return t('This order is on hold until a manager checks it.');
    case 'INVALID_PIN':
      return status === 401 ? t('That PIN didn’t match. Try again.') : null;
    default:
      return null;
  }
}

export type Credential = 'none' | 'session' | 'device';

export interface TokenStore {
  get(key: 'device' | 'session'): string | null;
  set(key: 'device' | 'session', value: string | null): void;
}

/**
 * The pairing stays with the browser until a manager removes it; the PIN session ends when the
 * tab is closed. Both are ordinary browser storage, which is as far as a page can go on its own.
 */
export const browserTokens: TokenStore = {
  get(key) {
    try {
      return (key === 'device' ? localStorage : sessionStorage).getItem(`relay.${key}`);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      const store = key === 'device' ? localStorage : sessionStorage;
      if (value === null) store.removeItem(`relay.${key}`);
      else store.setItem(`relay.${key}`, value);
    } catch {
      // Storage is blocked: the pairing lasts for this visit only.
    }
  },
};

/** A random version-4 identifier. `crypto.randomUUID` is missing on plain-http LAN addresses. */
export function uuid(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0'));
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10).join('')}`;
}

export interface CommandReceipt {
  commandId: string;
  type: string;
  status: string;
  replayed: boolean;
  result?: Record<string, unknown>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class ApiClient {
  private readonly base: string;
  private readonly tokens: TokenStore;
  private readonly fetcher: typeof fetch;

  constructor(base = '/api/v1', tokens: TokenStore = browserTokens, fetcher: typeof fetch = (...args) => fetch(...args)) {
    this.base = base;
    this.tokens = tokens;
    this.fetcher = fetcher;
  }

  get deviceToken(): string | null {
    return this.tokens.get('device');
  }
  set deviceToken(value: string | null) {
    this.tokens.set('device', value);
  }
  get sessionToken(): string | null {
    return this.tokens.get('session');
  }
  set sessionToken(value: string | null) {
    this.tokens.set('session', value);
  }

  headers(credential: Credential, extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = { Accept: 'application/json', ...extra };
    if (credential === 'session' && this.sessionToken) headers.Authorization = `Bearer ${this.sessionToken}`;
    if (credential === 'device' && this.deviceToken) headers['X-Relay-Device'] = this.deviceToken;
    return headers;
  }

  url(path: string, query: Record<string, string | null | undefined> = {}): string {
    const params = new URLSearchParams();
    for (const key of Object.keys(query).sort()) {
      const value = query[key];
      if (value !== null && value !== undefined) params.set(key, value);
    }
    const text = params.toString();
    return `${this.base}${path}${text ? `?${text}` : ''}`;
  }

  /** Opens a request and turns a refusal into an ApiError. The caller reads the body. */
  async open(method: string, path: string, options: { body?: unknown; credential?: Credential; query?: Record<string, string | null | undefined>; signal?: AbortSignal; accept?: string } = {}): Promise<Response> {
    const credential = options.credential ?? 'session';
    const headers = this.headers(credential, options.accept ? { Accept: options.accept } : {});
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    let response: Response;
    try {
      response = await this.fetcher(this.url(path, options.query), {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal,
        cache: 'no-store',
      });
    } catch (error) {
      if (options.signal?.aborted && (options.signal.reason as { name?: string } | undefined)?.name !== 'TimeoutError') throw error;
      throw unreachable();
    }
    if (response.ok) return response;
    const command = (options.body as { type?: string } | undefined)?.type;
    // The development server answers 502 or 504 itself when the API behind it is down.
    if (response.status === 502 || response.status === 503 || response.status === 504) {
      const text = await response.text().catch(() => '');
      if (!text.includes('"error"')) throw unreachable();
      return this.refuse(response.status, text, command);
    }
    return this.refuse(response.status, await response.text().catch(() => ''), command);
  }

  private refuse(status: number, text: string, command?: string): never {
    try {
      const envelope = JSON.parse(text) as { error?: { code?: string; message?: string; reasons?: string[]; retryAfterSeconds?: number } };
      if (envelope.error?.code) {
        const code = envelope.error.code;
        const message = kitchenWording(code, status, command) ?? practiceWording(code, envelope.error.message) ?? envelope.error.message ?? t('The server couldn’t complete that. Try again.');
        throw new ApiError('server', message, status, code, envelope.error.reasons ?? [], envelope.error.retryAfterSeconds ?? null);
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
    }
    throw new ApiError('server', t('The server couldn’t complete that. Try again.'), status, `HTTP_${status}`);
  }

  private async json<T>(response: Response): Promise<T> {
    try {
      return (await response.json()) as T;
    } catch {
      throw new ApiError('unreadable', t('Something went wrong. Try again.'));
    }
  }

  async get<T>(path: string, options: { credential?: Credential; query?: Record<string, string | null | undefined> } = {}): Promise<T> {
    return this.json<T>(await this.open('GET', path, { ...options, signal: AbortSignal.timeout(15_000) }));
  }

  async post<T>(path: string, body: unknown = {}, credential: Credential = 'session'): Promise<T> {
    return this.json<T>(await this.open('POST', path, { body, credential, signal: AbortSignal.timeout(15_000) }));
  }

  /**
   * Sends one command. The same command ID is reused for every retry, so a lost answer can never
   * apply the action twice: the server returns the original outcome.
   */
  async command(locationId: string, type: string, payload: Record<string, unknown>, pause: (ms: number) => Promise<unknown> = sleep): Promise<CommandReceipt> {
    const commandId = uuid();
    const body = { commandId, type, payload };
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.post<CommandReceipt>(`/locations/${locationId}/commands`, body);
      } catch (error) {
        if (!(error instanceof ApiError) || error.kind !== 'unreachable') throw error;
        // The answer was lost, or the request never arrived. Ask what happened before sending again.
        try {
          return await this.get<CommandReceipt>(`/locations/${locationId}/commands/${commandId}`);
        } catch {
          // Not known to the server (or still unreachable): send it again.
        }
        if (attempt >= 3) throw error;
        await pause(attempt * 1000);
      }
    }
  }
}
