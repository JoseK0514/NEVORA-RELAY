// Who is signed in as an owner or manager, which restaurant they are looking at, and how the
// owner screens talk to the server. Every number and every rule stays on the server.
import { ApiClient, ApiError, type CommandReceipt, type TokenStore } from '../api.ts';
import type { Meta, SessionLocation, SessionOverview } from '../types.ts';

export type OwnerPhase = 'launching' | 'unreachable' | 'signedOut' | 'noRestaurant' | 'ready';

/** A place this person can manage, with the restaurant it belongs to. */
export interface Place {
  businessId: string;
  businessName: string;
  role: string;
  location: SessionLocation & { serviceDayCutoff?: string; targetTicketMinutes?: number };
}

export interface OwnerState {
  phase: OwnerPhase;
  meta: Meta | null;
  session: SessionOverview | null;
  place: Place | null;
  notice: string | null;
  /** Goes up whenever something on the server may have changed; every screen reloads on it. */
  changes: number;
}

/**
 * An owner's session is separate from the kitchen pairing on the same browser and ends with the
 * tab. Browser storage is for development only; hardened sign-in belongs to the hosting step.
 */
const ownerTokens: TokenStore = {
  get(key) {
    if (key === 'device') return null;
    try {
      return sessionStorage.getItem('relay.owner');
    } catch {
      return null;
    }
  },
  set(key, value) {
    if (key === 'device') return;
    try {
      if (value === null) sessionStorage.removeItem('relay.owner');
      else sessionStorage.setItem('relay.owner', value);
    } catch {
      // Storage is blocked: the sign-in lasts for this visit only.
    }
  },
};

export function placesOf(session: SessionOverview): Place[] {
  return session.businesses.flatMap((b) => b.locations.map((location) => ({ businessId: b.id, businessName: b.name, role: b.role, location })));
}

export class OwnerModel {
  state: OwnerState = { phase: 'launching', meta: null, session: null, place: null, notice: null, changes: 0 };
  readonly api: ApiClient;
  private readonly listeners = new Set<() => void>();
  private retry: ReturnType<typeof setTimeout> | null = null;

  constructor(api: ApiClient = new ApiClient('/api/v1', ownerTokens)) {
    this.api = api;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getState = (): OwnerState => this.state;

  private set(patch: Partial<OwnerState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  async start(quietly = false): Promise<void> {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    if (!quietly) this.set({ phase: 'launching' });
    try {
      this.set({ meta: await this.api.get<Meta>('/meta', { credential: 'none' }) });
      if (this.api.sessionToken) await this.loadSession();
      else this.set({ phase: 'signedOut' });
    } catch (error) {
      if (error instanceof ApiError && error.sessionEnded) this.accessLost();
      else {
        this.set({ phase: 'unreachable' });
        this.retry = setTimeout(() => void this.start(true), 4000);
      }
    }
  }

  /** Reads who is signed in. Call it again after creating a restaurant or changing its settings. */
  async loadSession(): Promise<void> {
    const session = await this.api.get<SessionOverview>('/session');
    const places = placesOf(session);
    const place = places.find((p) => p.location.id === this.state.place?.location.id) ?? places[0] ?? null;
    this.set({ session, place, phase: place ? 'ready' : 'noRestaurant', notice: null });
  }

  async signIn(email: string, password: string): Promise<void> {
    const { token } = await this.api.post<{ token: string }>('/auth/signin', { email, password }, 'none');
    this.api.sessionToken = token;
    await this.loadSession();
  }

  async signUp(displayName: string, email: string, password: string): Promise<void> {
    const { token } = await this.api.post<{ token: string }>('/auth/signup', { displayName, email, password }, 'none');
    this.api.sessionToken = token;
    await this.loadSession();
  }

  async signOut(): Promise<void> {
    try {
      await this.api.post('/auth/signout');
    } catch {
      // Leaving this browser is what matters; the server ends the session on its own clock.
    }
    this.leave(null);
  }

  choose(place: Place): void {
    this.set({ place, changes: this.state.changes + 1 });
  }

  /** Something on the server may have changed: every open screen reloads. */
  bump(): void {
    this.set({ changes: this.state.changes + 1 });
  }

  private leave(notice: string | null): void {
    this.api.sessionToken = null;
    this.set({ session: null, place: null, phase: 'signedOut', notice });
  }

  private accessLost(): void {
    this.leave('Your session ended. Sign in to continue.');
  }

  private at(path: string): string {
    const id = this.state.place?.location.id;
    if (!id) throw new ApiError('server', 'Choose a restaurant first.');
    return `/locations/${id}${path}`;
  }

  private async guarded<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ApiError && error.sessionEnded && this.state.phase === 'ready') this.accessLost();
      throw error;
    }
  }

  can = (permission: string): boolean => this.state.place?.location.permissions.includes(permission) ?? false;
  canAny = (permissions: string[]): boolean => permissions.some(this.can);

  /** Reads something of this restaurant, e.g. `get<Today>('/today')`. */
  get<T>(path: string, query?: Record<string, string | null | undefined>): Promise<T> {
    return this.guarded(() => this.api.get<T>(this.at(path), { query }));
  }

  /** Posts to something of this restaurant that is not a command (the Simulated POS, exports). */
  post<T>(path: string, body: unknown = {}): Promise<T> {
    return this.guarded(() => this.api.post<T>(this.at(path), body));
  }

  /** Sends one command, once, whatever happens to the answer; open screens then reload. */
  async command(type: string, payload: Record<string, unknown>): Promise<CommandReceipt> {
    const id = this.state.place?.location.id;
    if (!id) throw new ApiError('server', 'Choose a restaurant first.');
    const receipt = await this.guarded(() => this.api.command(id, type, payload));
    this.bump();
    return receipt;
  }
}
