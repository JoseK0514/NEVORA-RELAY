// Who is signed in as an owner or manager, which restaurant they are looking at, and how the
// owner screens talk to the server. Every number and every rule stays on the server.
import { t } from '../i18n.ts';
import { ApiClient, ApiError, browserTokens, type CommandReceipt, type TokenStore } from '../api.ts';
import { LiveStore } from '../live.ts';
import { sessionNamed } from '../names.ts';
import type { Meta, SessionLocation, SessionOverview } from '../types.ts';
import { type CodeKind, toKind } from './codeKind.ts';
import { type PasswordStep, plainly } from './passwords.ts';
import { type Asked, type AskedOutside, browserName, type Challenge, type OwnerTokens, ownerTokens, rememberAsked, rememberedPlace, rememberPlace } from './session.ts';

export type OwnerPhase = 'launching' | 'unreachable' | 'signedOut' | 'noRestaurant' | 'ready';

/** What the server says about itself, with the facts only the owner's screens use. */
export type OwnerMeta = Meta & { developmentControls?: boolean; minimumPasswordLength?: number; email?: { available: boolean }; trustedDeviceDays?: number };

/** How someone who is signed in shows that it is still them: an open screen is not enough. */
export type Proof = { password: string } | { challengeId: string; code: string };

/** What becomes of a restaurant when its owner's account goes. */
export type RestaurantChoice = { businessId: string; action: 'close' } | { businessId: string; action: 'hand_over'; membershipId: string };

/** The answer to an invitation code. Without a token the person works on a paired kitchen screen. */
export interface Redeemed {
  token: string | null;
  role: string;
  displayName: string;
}

/** A place this person can manage, with the restaurant it belongs to. */
export interface Place {
  businessId: string;
  businessName: string;
  role: string;
  /** The practice kitchen: made by Relay to try things in, and kept apart from every real restaurant. */
  demo: boolean;
  location: SessionLocation & { serviceDayCutoff?: string; targetTicketMinutes?: number };
}

export interface OwnerState {
  phase: OwnerPhase;
  meta: OwnerMeta | null;
  session: SessionOverview | null;
  place: Place | null;
  notice: string | null;
  /** The notice says that something worked. */
  noticeGood: boolean;
  /** The kitchen board and the event stream of the restaurant being looked at. */
  live: LiveStore | null;
  /** Goes up whenever something on the server may have changed; every screen reloads on it. */
  changes: number;
  /** The last change was reported by the server, not made here: it may wait for a calm moment. */
  elsewhere: boolean;
  /** How many changes this person has made here. An answer asked for before the last of them may not know of it. */
  sent: number;
  /** The demo restaurant is being made or opened, which takes seconds. */
  openingDemo: 'open' | 'over' | null;
  /** Goes up when the restaurant being looked at was closed to this person and another took its place. */
  moves: number;
  /** Made with the account or by using the one before; on screen until its owner says it is saved. */
  recoveryCode: string | null;
}

interface TokenAndCode {
  token: string;
  /** For whoever may have one. */
  recoveryCode: string | null;
}

/** How long to wait before asking again where to go: twice as long each time, up to the longest. */
const FIRST_PAUSE_MS = 1000;
const LONGEST_PAUSE_MS = 10_000;

/** Bursts of events (one tap can cause several) reload the open screen once. */
const COALESCE_MS = 200;

export function placesOf(session: SessionOverview): Place[] {
  return session.businesses.flatMap((b) => b.locations.map((location) => ({ businessId: b.id, businessName: b.name, role: b.role, demo: b.demo === true, location })));
}

export class OwnerModel {
  state: OwnerState = { phase: 'launching', meta: null, session: null, place: null, notice: null, noticeGood: false, live: null, changes: 0, elsewhere: false, sent: 0, openingDemo: null, moves: 0, recoveryCode: null };
  readonly api: ApiClient;
  private readonly tokens: OwnerTokens;
  private readonly listeners = new Set<() => void>();
  private retry: ReturnType<typeof setTimeout> | null = null;
  private soon: ReturnType<typeof setTimeout> | null = null;
  /**
   * A restaurant or location that was created while the session that lists it could not be loaded. Trying again
   * with the same details opens it, and does not create a second one.
   */
  private madeButNotOpened: { details: string; locationId: string } | null = null;
  /** A location asked for without an answer, and the locations there were before: any other one with its name is it. */
  private unanswered: { wanted: string; before: ReadonlySet<string> } | null = null;

  /** When the recovery code was made that its owner last said is written down. */
  private savedCode: string | null = null;

  constructor(api?: ApiClient, tokens: OwnerTokens = ownerTokens) {
    this.tokens = tokens;
    this.api = api ?? new ApiClient('/api/v1', tokens);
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
      if (error instanceof ApiError && error.sessionEnded) this.accessLost(error);
      else {
        this.set({ phase: 'unreachable' });
        this.retry = setTimeout(() => void this.start(true), 4000);
      }
    }
  }

  /** Who is signed in and where they may go, with the names that are shown. Every read of it comes through here. */
  private async session(): Promise<SessionOverview> {
    return sessionNamed(await this.api.get<SessionOverview>('/session'));
  }

  /** Reads who is signed in, and opens `goTo` or stays where one was. Call it again after changing a restaurant's settings. */
  async loadSession(goTo?: string): Promise<void> {
    this.enter(await this.session(), goTo);
  }

  private enter(answer: SessionOverview, goTo?: string): void {
    // Asked before the code was confirmed, and answered after.
    const known = this.savedCode !== null && answer.user.recoveryCodeSaved === false && answer.user.recoveryCodeCreatedAt === this.savedCode;
    const session = known ? { ...answer, user: { ...answer.user, recoveryCodeSaved: true } } : answer;
    const places = placesOf(session);
    const current = this.state.place;
    const wanted = goTo ?? current?.location.id ?? rememberedPlace();
    // From a restaurant that is gone, stay among the real ones or in the demo: a lesson in the demo
    // must not go on in a real kitchen.
    const place = places.find((p) => p.location.id === wanted) ?? places.find((p) => p.demo === current?.demo) ?? places[0] ?? null;
    const wentThere = goTo !== undefined && place?.location.id === goTo;
    const moved = current !== null && !wentThere && !places.some((p) => p.location.id === current.location.id);
    this.open(place, { session, phase: place ? 'ready' : 'noRestaurant', notice: null, moves: this.state.moves + (moved ? 1 : 0) });
  }

  /**
   * The restaurant being followed is no longer open to this person, who is still signed in: they
   * were removed from it, or the demo was started over somewhere else. Go where they still may.
   */
  private async leaveClosed(live: LiveStore): Promise<void> {
    let pause = FIRST_PAUSE_MS;
    while (this.state.live === live) {
      // Whoever starts the demo over here is taken to the new one by that.
      if (!this.state.openingDemo) {
        try {
          const session = await this.session();
          if (this.state.live !== live) return;
          this.enter(session);
          if (this.state.live !== live) return;
          // The server still lists it: follow it again, though not at once.
          await new Promise((resolve) => setTimeout(resolve, LONGEST_PAUSE_MS));
          if (this.state.live === live) live.start();
          return;
        } catch (error) {
          if (this.state.live !== live) return;
          if (error instanceof ApiError && error.sessionEnded) {
            this.accessLost(error);
            return;
          }
          // Not reached: the screen says that it is reconnecting, and this tries again.
        }
      }
      await new Promise((resolve) => setTimeout(resolve, pause));
      pause = Math.min(pause * 2, LONGEST_PAUSE_MS);
    }
  }

  /** Shows a place and follows it live. Nothing of one restaurant is carried into another. */
  private open(place: Place | null, patch: Partial<OwnerState>): void {
    const id = place?.location.id ?? null;
    let live = this.state.live;
    if (this.state.place?.location.id !== id || !live) {
      live?.stop();
      live = id ? this.follow(id) : null;
    }
    rememberPlace(id);
    this.set({ ...patch, place, live });
  }

  private follow(locationId: string): LiveStore {
    const live: LiveStore = new LiveStore(
      this.api,
      locationId,
      (error) => {
        if (error.placeClosed) void this.leaveClosed(live);
        else this.accessLost(error);
      },
      () => this.bumpSoon(),
    );
    let before = live.getState().connection;
    live.subscribe(() => {
      const now = live.getState().connection;
      // Something may have failed to load while the connection was down.
      if (before === 'reconnecting' && now === 'live') this.bumpSoon();
      before = now;
    });
    live.start();
    return live;
  }

  /** Back to this tab after a while: access, the board and the open screen may all have changed. */
  async resume(): Promise<void> {
    if (this.state.phase !== 'ready') return;
    try {
      await this.loadSession();
    } catch (error) {
      if (error instanceof ApiError && error.sessionEnded) {
        this.accessLost(error);
        return;
      }
      // A failure on the way changes nothing: what is on screen stays, with the reconnecting notice.
    }
    void this.state.live?.refresh();
    this.bump();
  }

  /** Goes on every request that signs someone in here: what this browser is called, and whether it is theirs to stay on. */
  private on(remember: boolean): { deviceLabel?: string; remember?: true } {
    const deviceLabel = typeof navigator === 'undefined' ? null : browserName(navigator.userAgent);
    return { ...(deviceLabel ? { deviceLabel } : {}), ...(remember ? { remember } : {}) };
  }

  /**
   * Signed in, and on to where they were. What got them here may work only once, so a connection that
   * goes down now is waited for, and nothing is asked again.
   */
  private async goIn(token: string, remember = false): Promise<void> {
    this.tokens.stay = remember;
    this.api.sessionToken = token;
    rememberAsked(null);
    try {
      await this.loadSession();
    } catch (error) {
      if (error instanceof ApiError && error.sessionEnded) throw error;
      void this.start(true);
    }
  }

  async signIn(email: string, password: string, remember = false): Promise<void> {
    const { token } = await this.api.post<{ token: string }>('/auth/signin', { email, password, ...this.on(remember) }, 'none');
    await this.goIn(token, remember);
  }

  /** Has a code sent, to sign in or to choose a new password. The answer does not say whether there is such an account. */
  async askCode(to: 'signin' | 'reset', email: string, remember = false): Promise<AskedOutside> {
    const challenge = await plainly('email', () => this.api.post<Challenge>(to === 'signin' ? '/auth/email-code' : '/auth/password/email', { email }, 'none'));
    const asked = { ...challenge, to, email, remember, at: Date.now() };
    rememberAsked(asked);
    return asked;
  }

  async signInWithCode(asked: AskedOutside, code: string): Promise<void> {
    const { token } = await plainly('email', () => this.api.post<{ token: string }>('/auth/email-code/use', { challengeId: asked.challengeId, code, ...this.on(asked.remember) }, 'none'));
    await this.goIn(token, asked.remember);
  }

  /** A new password with an emailed code. It ends every sign-in there was, and an owner's recovery code. */
  async resetWithCode(asked: AskedOutside, code: string, password: string): Promise<void> {
    const answer = await plainly('email', () => this.api.post<TokenAndCode>('/auth/password/email/use', { challengeId: asked.challengeId, code, password, ...this.on(false) }, 'none'));
    if (answer.recoveryCode) this.enterWithCode(answer.token, answer.recoveryCode);
    else await this.goIn(answer.token);
  }

  async signUp(displayName: string, email: string, password: string): Promise<void> {
    const { token, recoveryCode } = await this.api.post<TokenAndCode>('/auth/signup', { displayName, email, password, ...this.on(false) }, 'none');
    this.enterWithCode(token, recoveryCode ?? '');
  }

  /** For an owner who forgot the password: a new one, with their email and the code they saved. */
  async recover(email: string, code: string, password: string): Promise<void> {
    const { token, recoveryCode } = await plainly('recovery', () => this.api.post<TokenAndCode>('/auth/recovery-code/use', { email, code, password, ...this.on(false) }, 'none'));
    this.enterWithCode(token, recoveryCode ?? '');
  }

  /**
   * The answer holds a recovery code that is never sent again, so it is shown before anything else,
   * whatever happens to the connection meanwhile. What comes after it loads behind it.
   */
  private enterWithCode(token: string, recoveryCode: string): void {
    this.tokens.stay = false;
    this.api.sessionToken = token;
    rememberAsked(null);
    this.set({ recoveryCode: recoveryCode || null, phase: 'launching' });
    void this.start(true);
  }

  /** The code on screen is written down. */
  codeSaved(): void {
    const code = this.state.recoveryCode;
    this.set({ recoveryCode: null });
    if (code) void this.confirmCode(code);
  }

  /** Tells the server that its owner has this code. When that does not arrive, Setup goes on reminding them. */
  async confirmCode(code: string): Promise<void> {
    try {
      const { createdAt } = await this.api.post<{ createdAt: string | null }>('/auth/recovery-code/saved', { code });
      if (!createdAt) return;
      this.savedCode = createdAt;
      this.note({ recoveryCodeCreatedAt: createdAt, recoveryCodeSaved: true });
    } catch {
      // See above.
    }
  }

  /** What just changed about the person, without reading the whole session again. */
  private note(news: Partial<SessionOverview['user']>): void {
    const { session } = this.state;
    if (session) this.set({ session: { ...session, user: { ...session.user, ...news } } });
  }

  /** A new recovery code in place of the one before. It is shown once. */
  async createRecoveryCode(proof: Proof): Promise<string> {
    const { recoveryCode, createdAt } = await this.mine('make', '/auth/recovery-code', { proof });
    this.note({ recoveryCodeCreatedAt: createdAt, recoveryCodeSaved: false });
    return recoveryCode;
  }

  /**
   * Accepts an invitation. Kitchen staff get no sign-in here: they unlock a paired screen with their PIN.
   * `newPassword` is for someone who worked here before and forgot theirs.
   */
  async redeem(code: string, password: string, pin: string | null, newPassword = false): Promise<Redeemed> {
    const answer = await plainly('invitation', () => this.api.post<Redeemed>('/auth/invitations/redeem', { code, password, ...(pin ? { pin } : {}), ...(newPassword ? { newPassword } : {}), ...this.on(false) }, 'none'));
    if (answer.token) await this.goIn(answer.token);
    return answer;
  }

  /** What a code is for. `null` where the server is older and cannot say: then the person does. Looking uses nothing up. */
  async kindOfCode(code: string): Promise<CodeKind | null> {
    try {
      return toKind((await plainly('code', () => this.api.post<{ kind: string }>('/auth/code/kind', { code }, 'none'))).kind);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  /** Makes this browser one of the kitchen's screens. It goes on at the address of those screens. */
  async pairHere(code: string, kitchen: TokenStore = browserTokens): Promise<void> {
    const { deviceToken } = await this.api.post<{ deviceToken: string }>('/auth/devices/enroll', { code }, 'none');
    kitchen.set('session', null);
    kitchen.set('device', deviceToken);
  }

  /** Uses the code an owner handed over to choose a new password, and signs in with it. */
  async resetPassword(code: string, password: string): Promise<void> {
    const { token } = await plainly('code', () => this.api.post<{ token: string }>('/auth/password/reset', { code, password, ...this.on(false) }, 'none'));
    await this.goIn(token);
  }

  /**
   * This sign-in stays; every other one with the old password ends. An owner's recovery code ends too,
   * and the next one is the answer. A manager has none.
   */
  async changePassword(currentPassword: string, newPassword: string): Promise<string | null> {
    return this.newCode(await this.mine('change', '/auth/password', { currentPassword, newPassword }));
  }

  /** A first password for an account that signs in by email. The account stays the same one. */
  async createPassword(newPassword: string, proof: Proof): Promise<string | null> {
    const code = this.newCode(await this.mine('prove', '/auth/password/create', { newPassword, proof }));
    this.note({ hasPassword: true });
    return code;
  }

  private newCode({ recoveryCode }: { recoveryCode?: string | null }): string | null {
    if (recoveryCode) this.note({ recoveryCodeCreatedAt: new Date().toISOString(), recoveryCodeSaved: false });
    return recoveryCode ?? null;
  }

  /** Something about this person's own account, whichever restaurant is open, or none. */
  private mine<T = { recoveryCode: string; createdAt: string }>(step: PasswordStep, path: string, body: unknown = {}): Promise<T> {
    return this.guarded(() => plainly(step, () => this.api.post<T>(path, body)));
  }

  /** Reads something of the account, such as where it is signed in. */
  getMine<T>(path: string): Promise<T> {
    return this.guarded(() => this.api.get<T>(path));
  }

  private async sent(path: string, body: unknown, email: string): Promise<Asked> {
    return { ...(await this.mine<Challenge>('prove', path, body)), email, at: Date.now() };
  }

  /** A code to this person's own address, to show that it is still them. */
  askProof = (): Promise<Asked> => this.sent('/auth/proof-code', {}, this.state.session?.user.email ?? '');
  askConfirm = (): Promise<Asked> => this.sent('/auth/email/confirm', {}, this.state.session?.user.email ?? '');
  /** The code goes to the new address, which takes over once it has come back. */
  askChange = (email: string, proof: Proof): Promise<Asked> => this.sent('/auth/email/change', { email, proof }, email);

  async confirmEmail(asked: Asked, code: string): Promise<void> {
    const { email } = await this.mine<{ email: string }>('email', '/auth/email/confirm/use', { challengeId: asked.challengeId, code });
    this.note({ email, emailConfirmed: true });
  }

  /** One that ended by itself meanwhile is as good as ended. */
  async endSignIn(sessionId: string): Promise<void> {
    try {
      await this.mine('change', '/auth/sessions/end', { sessionId });
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
    }
  }

  async endOtherSignIns(): Promise<number> {
    return (await this.mine<{ ended: number }>('change', '/auth/sessions/end-others')).ended;
  }

  /**
   * The end of this account. An answer that got lost is asked for again: the sign-in then says that the
   * account is gone, and until something says so, nobody is told that it is.
   */
  async deleteAccount(proof: Proof, restaurants: RestaurantChoice[]): Promise<void> {
    this.deleting = true;
    try {
      await plainly('prove', () => this.api.post('/auth/account/delete', { proof, restaurants }));
    } catch (error) {
      const gone = await this.isGone(error).finally(() => {
        this.deleting = false;
      });
      if (!gone) {
        if (error instanceof ApiError && error.sessionEnded) this.accessLost(error);
        throw error;
      }
    }
    this.deleting = false;
    this.leave(t('Your account is deleted.'), true);
  }

  private async isGone(error: unknown): Promise<boolean> {
    const gone = (e: unknown) => e instanceof ApiError && e.code === 'ACCOUNT_DELETED';
    if (gone(error)) return true;
    // A refusal is an answer: nothing was deleted.
    if (error instanceof ApiError && error.kind === 'server' && error.status < 500) return false;
    try {
      await this.api.get('/session');
      return false;
    } catch (second) {
      if (gone(second)) return true;
      if (second instanceof ApiError && second.sessionEnded) {
        this.deleting = false;
        this.accessLost(second);
        return false;
      }
      throw new ApiError('unreachable', t('Relay didn’t answer, so your account may already be deleted. Once you’re connected, try again: that finishes it or says that it is done.'));
    }
  }

  async createRestaurant(names: { businessName: string; locationName: string; timezone: string; serviceDayCutoff: string }): Promise<void> {
    await this.makeAndOpen('/businesses', names);
  }

  /** Another location of the restaurant being looked at, which is then opened. Only its owner may add one. */
  async createLocation(names: { locationName: string; timezone: string; serviceDayCutoff: string }): Promise<void> {
    const businessId = this.state.place?.businessId;
    if (!businessId) throw new ApiError('server', t('Choose a restaurant first.'));
    const name = names.locationName.trim().toLowerCase();
    const wanted = JSON.stringify([businessId, name]);
    const before = this.unanswered?.wanted === wanted ? this.unanswered.before : new Set(this.state.session ? placesOf(this.state.session).map((p) => p.location.id) : []);
    try {
      await this.makeAndOpen(`/businesses/${businessId}/locations`, names);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.kind !== 'server' || error.status >= 500) this.unanswered = { wanted, before };
      if (error.code !== 'LOCATION_EXISTS') throw error;
      // It may be the one just asked for, when the answer to that was lost on the way.
      const session = await this.guarded(() => this.session());
      const made = placesOf(session).find((p) => p.businessId === businessId && !before.has(p.location.id) && p.location.name.toLowerCase() === name)?.location;
      const asAsked = made?.timezone === names.timezone && made.serviceDayCutoff?.slice(0, 5) === names.serviceDayCutoff;
      // Made with other details than these, it is listed from now on, and the name is taken.
      if (made) this.enter(session, asAsked ? made.id : undefined);
      if (!asAsked) throw error;
    }
    this.unanswered = null;
  }

  private async makeAndOpen(path: string, names: Record<string, string>): Promise<void> {
    const details = JSON.stringify([path, names]);
    if (this.madeButNotOpened?.details !== details) {
      const { locationId } = await this.guarded(() => this.api.post<{ locationId: string }>(path, names));
      this.madeButNotOpened = { details, locationId };
    }
    await this.loadSession(this.madeButNotOpened.locationId);
    this.madeButNotOpened = null;
  }

  /** Opens this person's demo restaurant, made the first time. `startOver` replaces it with a fresh one. */
  async openDemo(startOver = false): Promise<void> {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    this.set({ openingDemo: startOver ? 'over' : 'open' });
    try {
      const { locationId } = await this.guarded(() => this.api.post<{ locationId: string }>('/demo-restaurant', { timezone, ...(startOver ? { startOver } : {}) }));
      await this.loadSession(locationId);
    } finally {
      this.set({ openingDemo: null });
    }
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
    this.open(place, { changes: this.state.changes + 1, elsewhere: false });
  }

  /** Something on the server may have changed: every open screen reloads. */
  bump(elsewhere = false): void {
    this.set({ changes: this.state.changes + 1, elsewhere });
  }

  private bumpSoon(): void {
    if (this.soon) return;
    this.soon = setTimeout(() => {
      this.soon = null;
      this.bump(true);
    }, COALESCE_MS);
  }

  /** The end of this account is on its way. */
  private deleting = false;

  private leave(notice: string | null, noticeGood = false): void {
    this.api.sessionToken = null;
    this.tokens.stay = false;
    rememberAsked(null);
    this.savedCode = null;
    this.madeButNotOpened = null;
    // Everything of this person and place goes before anything else is shown.
    this.open(null, { session: null, phase: 'signedOut', notice, noticeGood });
  }

  private accessLost(error?: ApiError): void {
    // The live updates may notice the end of the sign-in before the answer is here. What it meant is asked with that sign-in.
    if (this.deleting) return;
    if (error?.code === 'ACCOUNT_DELETED') this.leave(t('Your account is deleted.'), true);
    else this.leave(t('Your access ended. Sign in again to continue.'));
  }

  private at(path: string): string {
    const id = this.state.place?.location.id;
    if (!id) throw new ApiError('server', t('Choose a restaurant first.'));
    return `/locations/${id}${path}`;
  }

  private async guarded<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ApiError && error.sessionEnded && (this.state.phase === 'ready' || this.state.phase === 'noRestaurant')) this.accessLost(error);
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

  /** Reads a file of this restaurant, such as an export, with the name the server gave it. */
  download(path: string, query?: Record<string, string | null | undefined>): Promise<{ name: string; blob: Blob }> {
    return this.guarded(async () => {
      const response = await this.api.open('GET', this.at(path), { accept: '*/*', query, signal: AbortSignal.timeout(60_000) });
      const name = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1] ?? 'relay-export.csv';
      return { name, blob: await response.blob() };
    });
  }

  /** Sends one command, once, whatever happens to the answer; open screens then reload. */
  async command(type: string, payload: Record<string, unknown>): Promise<CommandReceipt> {
    const id = this.state.place?.location.id;
    if (!id) throw new ApiError('server', t('Choose a restaurant first.'));
    const receipt = await this.guarded(() => this.api.command(id, type, payload));
    this.set({ sent: this.state.sent + 1, changes: this.state.changes + 1, elsewhere: false });
    return receipt;
  }
}
