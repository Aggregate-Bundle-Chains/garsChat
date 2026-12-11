import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels } from '@librechat/data-schemas';
import type { ISession, IUser } from '@librechat/data-schemas';
import type { Request, Response } from 'express';
import { createLocalRefreshHandler } from './localRefresh';
import { createLogoutUser } from './logout';

/**
 * gars: the chat page and the gars bot desktop app share one refresh cookie, so they can refresh at
 * the same moment. Upstream's `REFRESH_TOKEN_GRACE_MS` window answers the loser of that race; these
 * cases pin the desktop scenarios against it with a short window.
 */
type Methods = ReturnType<typeof createMethods>;
type Deps = Parameters<typeof createLocalRefreshHandler>[0];

const GRACE_MS = 400;
const ORIGINAL_NODE_ENV = process.env.NODE_ENV;
const ORIGINAL_GRACE = process.env.REFRESH_TOKEN_GRACE_MS;

let mongoServer: MongoMemoryServer;
let methods: Methods;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'access-secret';
  process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET ?? 'refresh-secret';
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  createModels(mongoose);
  methods = createMethods(mongoose);
  await methods.ensureSessionIndexes();
});

beforeEach(() => {
  process.env.REFRESH_TOKEN_GRACE_MS = String(GRACE_MS);
});

afterAll(async () => {
  process.env.NODE_ENV = ORIGINAL_NODE_ENV;
  if (ORIGINAL_GRACE === undefined) {
    delete process.env.REFRESH_TOKEN_GRACE_MS;
  } else {
    process.env.REFRESH_TOKEN_GRACE_MS = ORIGINAL_GRACE;
  }
  await mongoose.disconnect();
  await mongoServer?.stop();
});

afterEach(async () => {
  await mongoose.models.User.deleteMany({});
  await mongoose.models.Session.deleteMany({});
});

interface Recorded {
  status?: number;
  body?: unknown;
  cookies: Record<string, string | null>;
}

function createDeps(): Deps {
  return {
    userProjection: '-password -__v -totpSecret -backupCodes -federatedTokens',
    getUserById: (userId, projection) => methods.getUserById(userId, projection),
    findSession: (query, options) => methods.findSession(query, options),
    generateRefreshToken: (session) => methods.generateRefreshToken(session as ISession),
    generateToken: (user, expiresIn) => methods.generateToken(user as IUser, expiresIn),
    setAuthTokens: async () => 'unused',
    setCloudFrontAuthCookies: () => undefined,
    deleteSession: (query) => methods.deleteSession(query),
    deleteAllUserSessions: (query) => methods.deleteAllUserSessions(query),
    clearCloudFrontCookies: () => undefined,
    isTwoFactorEnrollmentRequired: () => false,
    warn: () => undefined,
    error: () => undefined,
  };
}

async function signIn(): Promise<{ userId: string; refreshToken: string }> {
  const user = (await methods.createUser(
    { email: `grace-${Date.now()}-${Math.random()}@example.com`, provider: 'local' },
    undefined,
    true,
    true,
  )) as Partial<IUser>;
  const userId = String(user._id);
  const { refreshToken } = await methods.createSession(userId);
  return { userId, refreshToken };
}

async function refresh(deps: Deps, refreshToken: string): Promise<Recorded> {
  const recorded: Recorded = { cookies: {} };
  const res = {
    status: (code: number) => ((recorded.status = code), res),
    send: (body: unknown) => ((recorded.body = body), res),
    redirect: () => res,
    cookie: (name: string, value: string) => ((recorded.cookies[name] = value), res),
    clearCookie: (name: string) => ((recorded.cookies[name] = null), res),
  };
  await createLocalRefreshHandler(deps)(
    { query: {} } as unknown as Request,
    res as unknown as Response,
    refreshToken,
  );
  return recorded;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('local refresh grace for the chat page and the desktop app', () => {
  it('answers two concurrent refreshes with the same cookie and keeps one session', async () => {
    const deps = createDeps();
    const { refreshToken } = await signIn();

    const [chat, desktop] = await Promise.all([
      refresh(deps, refreshToken),
      refresh(deps, refreshToken),
    ]);

    expect(chat.status).toBe(200);
    expect(desktop.status).toBe(200);
    expect(chat.body).toMatchObject({ token: expect.any(String) });
    expect(desktop.body).toMatchObject({ token: expect.any(String) });
    /* Exactly one response rotated the cookie; the other left the shared jar alone. */
    const rotated = [chat, desktop]
      .map((r) => r.cookies.refreshToken)
      .filter((cookie): cookie is string => typeof cookie === 'string');
    expect(rotated).toHaveLength(1);
    expect(await mongoose.models.Session.countDocuments()).toBe(1);

    const next = await refresh(deps, rotated[0]);
    expect(next.status).toBe(200);
    expect(next.cookies.refreshToken).toEqual(expect.any(String));
  });

  it('answers a refresh that arrives just after the rotation without rotating again', async () => {
    const deps = createDeps();
    const { refreshToken } = await signIn();
    const winner = await refresh(deps, refreshToken);
    const late = await refresh(deps, refreshToken);
    expect(late.status).toBe(200);
    expect(late.cookies.refreshToken).toBeUndefined();
    expect((await refresh(deps, String(winner.cookies.refreshToken))).status).toBe(200);
  });

  it('refuses the old cookie once the grace window has passed', async () => {
    const deps = createDeps();
    const { refreshToken } = await signIn();
    const winner = await refresh(deps, refreshToken);
    await sleep(GRACE_MS + 150);

    const stale = await refresh(deps, refreshToken);
    expect(stale.status).toBe(401);
    expect((await refresh(deps, String(winner.cookies.refreshToken))).status).toBe(200);
  });

  it('retires the old token immediately with a zero grace window', async () => {
    process.env.REFRESH_TOKEN_GRACE_MS = '0';
    const deps = createDeps();
    const { refreshToken } = await signIn();
    expect((await refresh(deps, refreshToken)).status).toBe(200);
    expect((await refresh(deps, refreshToken)).status).toBe(401);
  });

  it('ends the session when logout presents the just-rotated cookie', async () => {
    const deps = createDeps();
    const { userId, refreshToken } = await signIn();
    await refresh(deps, refreshToken);
    const logout = createLogoutUser({
      findSession: (query, options) => methods.findSession(query, options),
      deleteSession: (query) => methods.deleteSession(query),
    });
    const result = await logout({ user: { _id: userId } }, refreshToken);
    expect(result.status).toBe(200);
    expect(await mongoose.models.Session.countDocuments()).toBe(0);
  });

  it('gives no grace after the sessions were revoked', async () => {
    const deps = createDeps();
    const { userId, refreshToken } = await signIn();
    await refresh(deps, refreshToken);
    await methods.deleteAllUserSessions({ userId });
    expect((await refresh(deps, refreshToken)).status).not.toBe(200);
  });
});
