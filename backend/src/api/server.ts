// HTTP API. Thin transport over the application layer: authenticate, resolve scope, call a query
// or the command executor, and map errors to one stable JSON shape.
import { randomUUID } from 'node:crypto';
import swagger from '@fastify/swagger';
import { Type } from '@sinclair/typebox';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import * as accounts from '../app/accounts.ts';
import * as auth from '../app/auth.ts';
import { openDemo } from '../app/demo.ts';
import { type AppDeps, commandSchemas, executeCommand, receiptFromRow } from '../app/executor.ts';
import { registerAllHandlers } from '../app/handlers/index.ts';
import { providerLocations } from '../app/handlers/integration.ts';
import { acceptWebhook } from '../app/integration.ts';
import type { Language, Mailer } from '../app/mail.ts';
import { board } from '../app/queries/board.ts';
import * as q from '../app/queries/management.ts';
import { today } from '../app/queries/today.ts';
import { recoveryStatus } from '../app/recovery.ts';
import type { SimulatorClient } from '../app/simulator-client.ts';
import type { Config } from '../config.ts';
import { direct, type Tx, withTx } from '../db/pool.ts';
import type { Permission, Scope } from '../domain/permissions.ts';
import { forbidden, notFound, RelayError } from '../errors.ts';
import { answerInSpanish, inSpanish } from '../spanish.ts';
import { EventHub } from './stream.ts';

export interface ApiDeps extends AppDeps {
  config: Config;
  simulatorClient?: SimulatorClient | null;
  logger?: boolean;
  /** The trial needs both the reviewed schema and an independent recovery registry. */
  checkAcceptance?: () => Promise<number>;
  /** Without one, nothing that needs mail is offered. */
  mail?: Mailer | null;
  /** Called with unexpected (500) errors; tests use it to surface failures. */
  onInternalError?: (err: Error) => void;
}

export interface Api {
  app: FastifyInstance;
  hub: EventHub;
  close(): Promise<void>;
}

const ErrorBody = Type.Object({
  error: Type.Object({ code: Type.String(), message: Type.String(), retryable: Type.Boolean(), correlationId: Type.String() }, { additionalProperties: true }),
});
const Loose = Type.Object({}, { additionalProperties: true });
const LocationParams = Type.Object({ locationId: Type.String({ format: 'uuid' }) });

function bearer(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7).trim() : null;
}

function deviceToken(req: FastifyRequest): string | null {
  const h = req.headers['x-relay-device'];
  return typeof h === 'string' && h.length > 0 ? h : null;
}

/** What the person reads. Most of an answer is worded by the client; the sentences the server writes follow this. */
function languageOf(req: FastifyRequest): Language {
  return /^\s*es\b/i.test(req.headers['accept-language'] ?? '') ? 'es' : 'en';
}

/** A refusal, in the language of the person who gets it. */
function refusal(req: FastifyRequest, code: string, message: string, retryable = false, extra: Record<string, unknown> = {}) {
  const say = languageOf(req) === 'es' ? inSpanish : (sentence: string) => sentence;
  const { reasons } = extra;
  return {
    error: {
      code,
      message: say(message),
      retryable,
      correlationId: req.id,
      ...extra,
      ...(Array.isArray(reasons) ? { reasons: reasons.map((reason) => say(String(reason))) } : {}),
    },
  };
}

export async function buildApi(deps: ApiDeps): Promise<Api> {
  registerAllHandlers();
  const { config } = deps;
  const authDeps: auth.AuthDeps = {
    pool: deps.pool,
    config,
    onCommitted: deps.onCommitted ?? null,
    mail: deps.mail ?? null,
    // Which kind of message, and never to whom.
    onMailFailed: (kind, error) => app.log.error({ mail: kind, reason: error.name }, 'a message could not be sent'),
  };
  const hub = new EventHub(authDeps);

  const app = Fastify({
    // Never trust an arbitrary forwarded address or assume a particular number of hops.
    trustProxy: config.env === 'acceptance' ? (config.trustedProxies ?? false) : false,
    logger: deps.logger
      ? {
          level: 'info',
          // Credentials never reach the logs.
          redact: { paths: ['req.headers.authorization', 'req.headers["x-relay-device"]', 'req.headers.cookie', 'req.headers["x-sim-signature"]'], censor: '[redacted]' },
        }
      : false,
    genReqId: () => `req_${randomUUID()}`,
    bodyLimit: 262144,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: 'array', useDefaults: true } },
  });

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'NEVORA RELAY API', version: '1.0.0', description: 'Development build. All data is synthetic. Quantities are decimal strings, never floating point.' },
      servers: [{ url: config.apiBaseUrl }],
      components: { securitySchemes: { session: { type: 'http', scheme: 'bearer' }, device: { type: 'apiKey', in: 'header', name: 'X-Relay-Device' } } },
    },
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof RelayError) {
      if (err.code === 'RATE_LIMITED' && typeof err.extra.retryAfterSeconds === 'number') reply.header('retry-after', String(err.extra.retryAfterSeconds));
      return reply.status(err.status).send(refusal(req, err.code, err.message, err.retryable, err.extra));
    }
    if (
      err.validation ||
      err.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' ||
      err.code === 'FST_ERR_CTP_BODY_TOO_LARGE' ||
      err.code === 'FST_ERR_CTP_EMPTY_JSON_BODY' ||
      err.statusCode === 400
    ) {
      return (
        reply
          .status(err.statusCode && err.statusCode < 500 ? err.statusCode : 400)
          // The words of the schema check are for a developer, and only in English.
          .send(refusal(req, 'INVALID_REQUEST', languageOf(req) === 'es' ? 'Something in this request is not valid.' : err.message))
      );
    }
    // A character that no text may contain, such as NUL.
    if (err.code === '22021' || err.code === '22P05') return reply.status(400).send(refusal(req, 'INVALID_REQUEST', 'The text has a character that cannot be stored.'));
    if (err.code === 'RL001') return reply.status(409).send(refusal(req, 'IMMUTABLE_RECORD', 'That record cannot be changed.'));
    req.log.error({ err: { message: err.message, code: err.code, stack: err.stack } }, 'unhandled error');
    deps.onInternalError?.(err);
    return reply.status(500).send(refusal(req, 'INTERNAL', 'Something went wrong on the server. Nothing was changed.', true));
  });
  app.setNotFoundHandler((req, reply) => reply.status(404).send(refusal(req, 'NOT_FOUND', 'Not found.')));

  const session = (req: FastifyRequest, opts: { watching?: boolean } = {}) => auth.resolveSession(authDeps, bearer(req), opts);
  const scopeOf = async (req: FastifyRequest, need: Permission[] | null, opts: { watching?: boolean } = {}): Promise<Scope> => {
    const s = await session(req, opts);
    const scope = await auth.resolveScope(authDeps, s, (req.params as { locationId: string }).locationId, req.id);
    if (need && !need.some((p) => scope.permissions.has(p))) throw forbidden('PERMISSION_DENIED', 'Your access does not allow this at this location.', { required: need });
    return scope;
  };
  const read = <T>(scope: Scope, fn: (tx: Tx) => Promise<T>): Promise<T> =>
    withTx(deps.pool, { businessId: scope.businessId, locationId: scope.locationId }, fn, { readOnly: true, snapshot: true });
  const responses = (ok: any = Loose) => ({ 200: ok, '4xx': ErrorBody, '5xx': ErrorBody });

  await app.register(
    async (api) => {
      // ---- Health and metadata ----
      api.get('/health/live', { schema: { response: { 200: Loose } } }, async () => ({ status: 'ok' }));
      api.get('/health/ready', { schema: { response: { 200: Loose, 503: Loose } } }, async (_req, reply) => {
        try {
          if (config.env === 'acceptance' && !deps.checkAcceptance) return reply.status(503).send({ status: 'not_ready' });
          const migrations = deps.checkAcceptance ? await deps.checkAcceptance() : (await direct(deps.pool).one('SELECT count(*)::int AS n FROM schema_migrations')).n;
          return { status: 'ready', migrations, environment: config.environmentLabel, streams: hub.subscriberCount() };
        } catch {
          return reply.status(503).send({ status: 'not_ready' });
        }
      });
      api.get('/meta', { schema: { response: { 200: Loose } } }, async () => ({
        apiVersion: 1,
        environment: { name: config.env, label: config.environmentLabel, synthetic: true },
        // The only provider in this build is the labelled simulator; no real POS is contacted.
        provider: { name: 'simulated', label: 'Simulated POS', real: false },
        developmentControls: config.env === 'development' || config.env === 'test',
        minimumPasswordLength: 10,
        email: { available: authDeps.mail != null },
        trustedDeviceDays: config.trustedDeviceDays,
      }));
      if (config.env !== 'acceptance') api.get('/openapi.json', { schema: { hide: true } }, async () => app.swagger());
      api.get('/commands/catalog', { schema: { response: { 200: Loose } } }, async () => ({
        commands: commandSchemas().map((c) => ({ type: c.type, permissions: c.permissions, payload: c.schema })),
      }));

      // ---- Identity ----
      const strict = <T extends Record<string, any>>(p: T) => Type.Object(p, { additionalProperties: false });
      /** Wherever a sign-in is made: whether the person asked to stay signed in on a device of their own, and what it is. */
      const On = { remember: Type.Optional(Type.Boolean()), deviceLabel: Type.Optional(Type.String({ maxLength: 120 })) };
      const Email = Type.String({ maxLength: 254 });
      const Password = Type.String({ maxLength: 200 });
      const Name = Type.String({ minLength: 1, maxLength: 120 });
      const EmailCode = { challengeId: Type.String({ format: 'uuid' }), code: Type.String({ minLength: 1, maxLength: 20 }) };
      const Proof = Type.Union([strict({ password: Password }), strict(EmailCode)]);
      const Credentials = strict({ email: Email, password: Password, ...On });
      api.post(
        '/auth/signup',
        {
          schema: {
            body: Type.Composite([Credentials, Type.Object({ displayName: Name })], { additionalProperties: false }),
            response: responses(),
          },
        },
        async (req) => {
          if (config.env === 'acceptance') throw forbidden('TRIAL_INVITATION_REQUIRED', 'Use the test account provided for this trial.');
          return auth.signUp(authDeps, req.body as any);
        },
      );
      api.post('/auth/signin', { schema: { body: Credentials, response: responses() } }, async (req) => auth.signIn(authDeps, req.body as any));
      api.post('/auth/signout', { schema: { response: responses() } }, async (req) => {
        const s = await session(req, { watching: true });
        await auth.signOut(authDeps, s.sessionId);
        return { signedOut: true };
      });
      api.post('/auth/lock', { schema: { response: responses() } }, async (req) => {
        const s = await session(req, { watching: true });
        if (!s.device) throw forbidden('NOT_A_SHARED_DEVICE', 'Only a paired kitchen device can be locked. Sign out instead.');
        await auth.lockSession(authDeps, s);
        return { locked: true };
      });
      api.post(
        '/auth/invitations/redeem',
        {
          schema: {
            body: Type.Object(
              {
                code: Type.String({ minLength: 6, maxLength: 40 }),
                password: Type.String({ maxLength: 200 }),
                pin: Type.Optional(Type.String({ maxLength: 8 })),
                /** "I worked here before and forgot my password": `password` is a new one. */
                newPassword: Type.Optional(Type.Boolean()),
                ...On,
              },
              { additionalProperties: false },
            ),
            response: responses(),
          },
        },
        async (req) => auth.redeemInvitation(authDeps, req.body as any, req.ip),
      );
      api.post(
        '/auth/password',
        {
          schema: {
            body: Type.Object({ currentPassword: Type.String({ maxLength: 200 }), newPassword: Type.String({ maxLength: 200 }) }, { additionalProperties: false }),
            response: responses(),
          },
        },
        async (req) => auth.changePassword(authDeps, await session(req), req.body as any, languageOf(req)),
      );
      api.post(
        '/auth/password/reset',
        {
          schema: {
            body: strict({ code: Type.String({ minLength: 6, maxLength: 40 }), password: Password, ...On }),
            response: responses(),
          },
        },
        async (req) => auth.resetPassword(authDeps, req.body as any, req.ip),
      );
      api.post('/auth/recovery-code', { schema: { body: strict({ password: Type.Optional(Password), proof: Type.Optional(Proof) }), response: responses() } }, async (req) => {
        const b = req.body as { password?: string; proof?: accounts.Proof };
        return accounts.createRecoveryCode(authDeps, await session(req), b.proof ?? { password: b.password ?? '' });
      });
      api.post(
        '/auth/recovery-code/saved',
        { schema: { body: Type.Object({ code: Type.String({ minLength: 6, maxLength: 40 }) }, { additionalProperties: false }), response: responses() } },
        async (req) => auth.confirmRecoveryCode(authDeps, await session(req), req.body as any),
      );
      api.post(
        '/auth/recovery-code/use',
        {
          schema: {
            body: Type.Composite([Credentials, Type.Object({ code: Type.String({ minLength: 6, maxLength: 40 }) })], { additionalProperties: false }),
            response: responses(),
          },
        },
        async (req) => auth.recoverAccount(authDeps, req.body as any, req.ip),
      );

      // ---- Accounts: docs/architecture/accounts.md ----
      const account = (method: 'get' | 'post', path: string, body: any, fn: (req: FastifyRequest) => Promise<unknown>) =>
        api[method](`/auth/${path}`, { schema: { ...(body ? { body } : {}), response: responses() } }, fn);
      const Empty = strict({});
      const signup = (fn: (req: FastifyRequest) => Promise<unknown>) => async (req: FastifyRequest) => {
        if (config.env === 'acceptance') throw forbidden('TRIAL_INVITATION_REQUIRED', 'Use the test account provided for this trial.');
        return fn(req);
      };
      account(
        'post',
        'signup/code',
        strict({ email: Email, displayName: Name }),
        signup((req) => accounts.askSignUpCode(authDeps, req.body as any, languageOf(req), req.ip)),
      );
      account(
        'post',
        'signup/code/use',
        strict({ ...EmailCode, ...On }),
        signup((req) => accounts.signUpWithCode(authDeps, req.body as any)),
      );
      account('post', 'email-code', strict({ email: Email }), (req) => accounts.askSignInCode(authDeps, req.body as any, languageOf(req), req.ip));
      account('post', 'email-code/use', strict({ ...EmailCode, ...On }), (req) => accounts.signInWithCode(authDeps, req.body as any));
      account('post', 'password/email', strict({ email: Email }), (req) => accounts.askResetCode(authDeps, req.body as any, languageOf(req), req.ip));
      account('post', 'password/email/use', strict({ ...EmailCode, password: Password, ...On }), (req) => accounts.resetWithCode(authDeps, req.body as any, languageOf(req)));
      account('post', 'email/confirm', Empty, async (req) => accounts.askConfirmCode(authDeps, await session(req), languageOf(req), req.ip));
      account('post', 'email/change', strict({ email: Email, proof: Proof }), async (req) =>
        accounts.askChangeCode(authDeps, await session(req), req.body as any, languageOf(req), req.ip),
      );
      account('post', 'email/confirm/use', strict(EmailCode), async (req) => accounts.confirmEmail(authDeps, await session(req), req.body as any, languageOf(req)));
      account('post', 'proof-code', Empty, async (req) => accounts.askProofCode(authDeps, await session(req), languageOf(req)));
      account('post', 'password/create', strict({ newPassword: Password, proof: Proof }), async (req) => accounts.createPassword(authDeps, await session(req), req.body as any));
      account('get', 'sessions', null, async (req) => accounts.listSessions(authDeps, await session(req)));
      account('post', 'sessions/end', strict({ sessionId: Type.String({ format: 'uuid' }) }), async (req) => accounts.endSession(authDeps, await session(req), req.body as any));
      account('post', 'sessions/end-others', Empty, async (req) => accounts.endOtherSessions(authDeps, await session(req)));
      account('get', 'account/deletion', null, async (req) => accounts.deletionPreview(authDeps, await session(req)));
      const BusinessId = Type.String({ format: 'uuid' });
      const Choice = Type.Union([
        strict({ businessId: BusinessId, action: Type.Literal('close') }),
        strict({ businessId: BusinessId, action: Type.Literal('hand_over'), membershipId: Type.String({ format: 'uuid' }) }),
      ]);
      account('post', 'account/delete', strict({ proof: Proof, restaurants: Type.Array(Choice, { maxItems: 50 }) }), async (req) =>
        accounts.deleteAccount(authDeps, await session(req), req.body as any, languageOf(req)),
      );
      api.post('/auth/code/kind', { schema: { body: strict({ code: Type.String({ minLength: 6, maxLength: 40 }) }), response: responses() } }, async (req) =>
        auth.kindOfCode(authDeps, req.body as any, req.ip),
      );
      api.post(
        '/auth/devices/enroll',
        { schema: { body: Type.Object({ code: Type.String({ minLength: 6, maxLength: 40 }) }, { additionalProperties: false }), response: responses() } },
        async (req) => auth.enrollDevice(authDeps, req.body as any, req.ip),
      );
      api.get('/auth/device', { schema: { response: responses() } }, async (req) => auth.deviceContext(authDeps, deviceToken(req)));
      api.post(
        '/auth/device/unlock',
        {
          schema: {
            body: Type.Object({ membershipId: Type.String({ format: 'uuid' }), pin: Type.String({ minLength: 4, maxLength: 8 }) }, { additionalProperties: false }),
            response: responses(),
          },
        },
        async (req) => auth.unlockDevice(authDeps, deviceToken(req), req.body as any),
      );
      api.post(
        '/auth/device/unpair',
        {
          schema: {
            body: Type.Object({ membershipId: Type.String({ format: 'uuid' }), pin: Type.String({ minLength: 4, maxLength: 8 }) }, { additionalProperties: false }),
            response: responses(),
          },
        },
        async (req) => auth.unpairDevice(authDeps, deviceToken(req), req.body as any),
      );
      api.get('/session', { schema: { response: responses() } }, async (req) => auth.sessionOverview(authDeps, await session(req, { watching: true })));
      api.post(
        '/businesses',
        {
          schema: {
            body: Type.Object(
              {
                businessName: Type.String({ minLength: 1, maxLength: 120 }),
                locationName: Type.String({ minLength: 1, maxLength: 120 }),
                timezone: Type.String({ minLength: 1, maxLength: 64 }),
                serviceDayCutoff: Type.Optional(Type.String({ maxLength: 5 })),
              },
              { additionalProperties: false },
            ),
            response: responses(),
          },
        },
        async (req) => auth.createBusiness(authDeps, await session(req), req.body as any),
      );
      api.post(
        '/businesses/:businessId/locations',
        {
          schema: {
            params: Type.Object({ businessId: Type.String({ format: 'uuid' }) }),
            body: Type.Object(
              {
                locationName: Type.String({ minLength: 1, maxLength: 120 }),
                timezone: Type.String({ minLength: 1, maxLength: 64 }),
                serviceDayCutoff: Type.Optional(Type.String({ maxLength: 5 })),
              },
              { additionalProperties: false },
            ),
            response: responses(),
          },
        },
        async (req) => auth.createLocation(authDeps, await session(req), (req.params as { businessId: string }).businessId, req.body as any),
      );
      api.post(
        '/demo-restaurant',
        {
          schema: {
            body: Type.Object({ timezone: Type.String({ minLength: 1, maxLength: 64 }), startOver: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
            response: responses(),
          },
        },
        async (req) => openDemo(deps, authDeps, await session(req), req.body as any),
      );

      // ---- Commands ----
      const Envelope = Type.Object(
        {
          commandId: Type.String({ minLength: 8, maxLength: 80 }),
          type: Type.String({ minLength: 3, maxLength: 80 }),
          authorityEpoch: Type.Optional(Type.Union([Type.Integer({ minimum: 1 }), Type.Null()])),
          payload: Type.Object({}, { additionalProperties: true }),
        },
        { additionalProperties: false },
      );
      api.post('/locations/:locationId/commands', { schema: { params: LocationParams, body: Envelope, response: responses() } }, async (req) =>
        executeCommand(deps, await scopeOf(req, null), req.body as any),
      );
      api.get(
        '/locations/:locationId/commands/:commandId',
        { schema: { params: Type.Composite([LocationParams, Type.Object({ commandId: Type.String({ maxLength: 80 }) })]), response: responses() } },
        async (req) => {
          const scope = await scopeOf(req, null);
          // A lost response is recovered here: 404 means the command never committed and is safe to retry.
          const row = await read(scope, (tx) =>
            tx.maybeOne('SELECT * FROM command_receipts WHERE location_id = $1 AND command_id = $2 AND actor_user_id = $3', [
              scope.locationId,
              (req.params as any).commandId,
              scope.userId,
            ]),
          );
          if (!row) throw notFound('Command');
          return receiptFromRow(row, scope.locationId, true);
        },
      );

      // ---- Live kitchen ----
      api.get('/locations/:locationId/board', { schema: { params: LocationParams, response: responses() } }, async (req) => {
        const scope = await scopeOf(req, ['kitchen.work', 'kitchen.view', 'expedite.view'], { watching: true });
        return read(scope, (tx) => board(tx, scope));
      });
      api.get(
        '/locations/:locationId/events',
        { schema: { params: LocationParams, querystring: Type.Object({ cursor: Type.Optional(Type.String({ maxLength: 80 })) }), hide: true } },
        async (req, reply) => {
          const scope = await scopeOf(req, null, { watching: true });
          const lastId = req.headers['last-event-id'];
          const cursor = (typeof lastId === 'string' && lastId) || (req.query as { cursor?: string }).cursor || null;
          reply.hijack();
          await hub.subscribe(scope, cursor, reply.raw);
        },
      );

      // ---- Owner and manager read models ----
      const get = (path: string, need: Permission[] | null, fn: (tx: Tx, scope: Scope, req: FastifyRequest) => Promise<unknown>, querystring?: any) =>
        api.get(
          `/locations/:locationId${path}`,
          {
            schema: {
              params: Type.Object({ locationId: Type.String({ format: 'uuid' }), id: Type.Optional(Type.String({ maxLength: 60 })) }),
              ...(querystring ? { querystring } : {}),
              response: responses(),
            },
          },
          async (req) => {
            const scope = await scopeOf(req, need);
            const answer = await read(scope, (tx) => fn(tx, scope, req));
            return languageOf(req) === 'es' ? answerInSpanish(answer) : answer;
          },
        );
      const Paging = { limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })), before: Type.Optional(Type.String({ maxLength: 80 })) };
      get('/setup', ['config.manage', 'business.manage'], (tx, scope) => q.setupProgress(tx, scope));
      get('/overview', ['orders.view', 'kitchen.view'], (tx, scope) => q.overview(tx, scope));
      get('/today', ['orders.view', 'kitchen.view'], (tx, scope) => today(tx, scope));
      get(
        '/orders',
        ['orders.view'],
        (tx, scope, req) => q.ordersList(tx, scope, req.query as any),
        Type.Object({
          q: Type.Optional(Type.String({ maxLength: 80 })),
          state: Type.Optional(Type.String({ maxLength: 20 })),
          serviceDay: Type.Optional(Type.String({ maxLength: 10 })),
          ...Paging,
        }),
      );
      get('/orders/:id', ['orders.view'], (tx, scope, req) => q.orderDetail(tx, scope, (req.params as any).id));
      get('/inventory', ['inventory.view'], (tx, scope) => q.inventoryList(tx, scope));
      get(
        '/inventory/:id',
        ['inventory.view'],
        (tx, scope, req) => q.ingredientDetail(tx, scope, (req.params as any).id, req.query as any),
        Type.Object({ beforeSequence: Type.Optional(Type.Integer({ minimum: 1 })), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })) }),
      );
      get('/recipes', ['recipes.manage', 'config.manage', 'inventory.view'], (tx, scope) => q.recipes(tx, scope));
      get('/recipes/:id/versions', ['recipes.manage', 'config.manage', 'inventory.view'], (tx, scope, req) => q.recipeVersions(tx, scope, (req.params as any).id));
      get('/menu', ['recipes.manage', 'config.manage', 'pos.manage'], (tx, scope) => q.menu(tx, scope));
      get('/team', ['team.manage', 'team.kitchen'], (tx, scope) => q.team(tx, scope));
      get('/devices', ['devices.manage'], (tx, scope) => q.devices(tx, scope));
      get('/integration', ['pos.manage', 'diagnostics.view'], (tx, scope) => q.integration(tx, scope, deps.services.adapters));
      // Asks the provider, so it runs outside a database transaction.
      api.get(
        '/locations/:locationId/integration/provider-locations',
        { schema: { params: Type.Object({ locationId: Type.String({ format: 'uuid' }) }), response: responses() } },
        async (req) => providerLocations(deps, await scopeOf(req, ['pos.manage'])),
      );
      get(
        '/exceptions',
        ['exceptions.manage', 'expedite.view', 'diagnostics.view'],
        (tx, scope, req) => q.exceptions(tx, scope, req.query as any),
        Type.Object({ status: Type.Optional(Type.String({ maxLength: 10 })) }),
      );
      get('/audit', ['audit.view'], (tx, scope, req) => q.audit(tx, scope, req.query as any), Type.Object({ action: Type.Optional(Type.String({ maxLength: 60 })), ...Paging }));
      get(
        '/daily-review',
        ['orders.view'],
        (tx, scope, req) => q.dailyReview(tx, scope, (req.query as any).serviceDay),
        Type.Object({ serviceDay: Type.Optional(Type.String({ maxLength: 10 })) }),
      );
      get('/recovery', ['exceptions.manage', 'business.manage', 'diagnostics.view'], (tx, scope) => recoveryStatus(tx, scope.locationId));

      api.get(
        '/locations/:locationId/exports/:kind',
        {
          schema: {
            params: Type.Composite([LocationParams, Type.Object({ kind: Type.String({ maxLength: 30 }) })]),
            querystring: Type.Object({ serviceDay: Type.Optional(Type.String({ maxLength: 10 })) }),
            hide: true,
          },
        },
        async (req, reply) => {
          const scope = await scopeOf(req, ['export.run']);
          const kind = (req.params as any).kind as string;
          const file = await read(scope, (tx) => q.exportCsv(tx, scope, kind, (req.query as any).serviceDay));
          // Every export is recorded: who took what, and how much.
          await withTx(deps.pool, { businessId: scope.businessId, locationId: scope.locationId }, async (tx) => {
            await tx.query('INSERT INTO exports (business_id, location_id, kind, row_count, requested_by) VALUES ($1,$2,$3,$4,$5)', [
              scope.businessId,
              scope.locationId,
              kind,
              file.rows,
              scope.userId,
            ]);
            await tx.query(
              `INSERT INTO audit_events (business_id, location_id, actor_user_id, actor_device_id, actor_label, action, object_type, object_id, detail, request_id) VALUES ($1,$2,$3,$4,$5,'export.created','export',$6,$7,$8)`,
              [scope.businessId, scope.locationId, scope.userId, scope.deviceId, scope.userName, kind, JSON.stringify({ rows: file.rows, filename: file.filename }), req.id],
            );
          });
          return reply
            .header('content-type', 'text/csv; charset=utf-8')
            .header('content-disposition', `attachment; filename="${file.filename}"`)
            .header('cache-control', 'no-store')
            .send(file.csv);
        },
      );

      // ---- Simulated POS controls (development and verification environments only) ----
      if (deps.simulatorClient && (config.env === 'development' || config.env === 'test')) {
        const sim = deps.simulatorClient;
        const merchantOf = async (scope: Scope): Promise<{ merchantId: string; externalLocationId: string | null }> => {
          const c = await read(scope, (tx) =>
            tx.maybeOne(`SELECT external_merchant_id, external_location_id FROM pos_connections WHERE location_id = $1 AND provider = 'simulated' AND status <> 'disconnected'`, [
              scope.locationId,
            ]),
          );
          if (!c) throw new RelayError(409, 'SIMULATOR_NOT_CONNECTED', 'Connect the Simulated POS to this location first.');
          return { merchantId: c.external_merchant_id, externalLocationId: c.external_location_id };
        };
        const relay = async (reply: FastifyReply, r: { status: number; body: unknown }) => {
          if (r.status >= 400)
            throw new RelayError(
              r.status === 404 ? 404 : r.status >= 500 ? 503 : 422,
              'SIMULATOR_REJECTED',
              String((r.body as any)?.error ?? 'The Simulated POS rejected that.'),
              {},
              r.status >= 500,
            );
          return reply.send({ simulated: true, ...(r.body as object) });
        };
        const dev = (
          method: 'get' | 'post',
          path: string,
          fn: (m: { merchantId: string; externalLocationId: string | null }, req: FastifyRequest) => Promise<{ status: number; body: unknown }>,
        ) =>
          api[method](`/locations/:locationId/dev/simpos${path}`, { schema: { hide: true } }, async (req, reply) => {
            const scope = await scopeOf(req, ['pos.manage']);
            return relay(reply, await fn(await merchantOf(scope), req));
          });
        dev('get', '/state', (m) => sim.control('GET', `/control/merchants/${m.merchantId}/state`));
        dev('post', '/orders', (m, req) => {
          if (!m.externalLocationId) throw new RelayError(409, 'SIMULATOR_NOT_MAPPED', 'Choose the POS location before sending a ticket.');
          return sim.control('POST', `/control/merchants/${m.merchantId}/orders`, { ...(req.body as object), locationId: m.externalLocationId });
        });
        dev('post', '/orders/:orderId/actions', (m, req) =>
          sim.control('POST', `/control/merchants/${m.merchantId}/orders/${encodeURIComponent((req.params as any).orderId)}/actions`, req.body),
        );
        dev('post', '/settings', (m, req) => {
          const b = (req.body ?? {}) as Record<string, unknown>;
          return sim.control('POST', `/control/merchants/${m.merchantId}/settings`, { deliveryMode: b.deliveryMode, credentialsValid: b.credentialsValid });
        });
        dev('post', '/events/:eventId/:op', (m, req) =>
          sim.control('POST', `/control/merchants/${m.merchantId}/events/${encodeURIComponent((req.params as any).eventId)}/${encodeURIComponent((req.params as any).op)}`, {}),
        );
        dev('post', '/flush', (m, req) => sim.control('POST', `/control/merchants/${m.merchantId}/flush`, req.body ?? {}));
        dev('post', '/tick', () => sim.control('POST', '/control/tick', {}));
      }
    },
    { prefix: '/api/v1' },
  );

  // ---- Provider webhook ingress: authenticated on the untouched request bytes ----
  await app.register(
    async (ingress) => {
      ingress.removeAllContentTypeParsers();
      ingress.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 262144 }, (_req, body, done) => done(null, body));
      ingress.post('/:endpointId', { schema: { hide: true } }, async (req) => {
        const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        return acceptWebhook(
          { pool: deps.pool, config, adapters: deps.services.adapters, faultHook: deps.faultHook, onCommitted: deps.onCommitted },
          (req.params as any).endpointId,
          body,
          req.headers,
        );
      });
    },
    { prefix: '/api/v1/ingress' },
  );

  return {
    app,
    hub,
    async close() {
      await hub.stop();
      await app.close();
    },
  };
}
