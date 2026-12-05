import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels } from '@librechat/data-schemas';
import type { Request, Response } from 'express';
import { createLocalRefreshHandler } from './localRefresh';

type Methods = ReturnType<typeof createMethods>;

const GRACE_MS = 400;

let mongoServer: MongoMemoryServer;
let methods: Methods;

beforeAll(async () => {
  process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET ?? 'refresh-secret';
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  createModels(mongoose);
  methods = createMethods(mongoose);
  await methods.ensureSessionIndexes();
});

afterAll(async () => {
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
  cookies: Record<string, string>;
}

function createRes(): { res: Response; recorded: Recorded } {
  const recorded: Recorded = { cookies: {} };
  const res = {} as Record<string, jest.Mock>;
  res.status = jest.fn((code: number) => {
    recorded.status = code;
    return res;
  });
  res.send = jest.fn((body: unknown) => {
    recorded.body = body;
    return res;
  });
  res.redirect = jest.fn(() => res);
  res.cookie = jest.fn((name: string, value: string) => {
    recorded.cookies[name] = value;
    return res;
  });
  res.clearCookie = jest.fn(() => res);
  return { res: res as unknown as Response, recorded };
}

/** The real data-schemas session methods behind the refresh handler, wired like AuthService. */
function createHandler(graceMs = GRACE_MS) {
  const mintAccess = (userId: string) =>
    jwt.sign({ id: userId }, 'access-secret', { expiresIn: 900 });
  return createLocalRefreshHandler({
    userProjection: '-password',
    getUserById: (userId) => methods.getUserById(userId, '-password') as never,
    findSession: (query, options) => methods.findSession(query, options) as never,
    findRotatedSession: (query) => methods.findRotatedSession(query) as never,
    setAuthTokens: async (userId, res, session) => {
      const refreshToken = await methods.generateRefreshToken(session as never, {
        rotationGraceMs: graceMs,
      });
      res.cookie('refreshToken', refreshToken);
      return mintAccess(userId);
    },
    issueAccessToken: async (userId) => mintAccess(userId),
    deleteSession: (query) => methods.deleteSession(query),
    deleteAllUserSessions: (query) => methods.deleteAllUserSessions(query),
    clearCloudFrontCookies: () => undefined,
    isTwoFactorEnrollmentRequired: () => false,
    warn: () => undefined,
    error: () => undefined,
  });
}

async function signIn(): Promise<{ userId: string; refreshToken: string }> {
  const user = await methods.createUser(
    { email: `grace-${Date.now()}-${Math.random()}@example.com`, provider: 'local' },
    undefined,
    true,
    true,
  );
  const userId = String((user as { _id: unknown })._id);
  const { refreshToken } = await methods.createSession(userId);
  return { userId, refreshToken };
}

const refresh = async (handler: ReturnType<typeof createHandler>, refreshToken: string) => {
  const { res, recorded } = createRes();
  await handler({ query: {} } as unknown as Request, res, refreshToken);
  return recorded;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('local refresh rotation grace', () => {
  it('answers two concurrent refreshes with the same cookie and keeps one refresh token', async () => {
    const handler = createHandler();
    const { refreshToken } = await signIn();

    const [first, second] = await Promise.all([
      refresh(handler, refreshToken),
      refresh(handler, refreshToken),
    ]);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body).toMatchObject({ token: expect.any(String) });
    expect(second.body).toMatchObject({ token: expect.any(String) });
    /* Exactly one response rotated the cookie; the other left the shared jar alone. */
    const rotated = [first, second].map((r) => r.cookies.refreshToken).filter(Boolean);
    expect(rotated).toHaveLength(1);
    expect(await mongoose.models.Session.countDocuments()).toBe(1);

    const next = await refresh(handler, rotated[0]);
    expect(next.status).toBe(200);
    expect(next.cookies.refreshToken).toEqual(expect.any(String));
  });

  it('answers a refresh that arrives just after the rotation without rotating again', async () => {
    const handler = createHandler();
    const { refreshToken } = await signIn();
    const winner = await refresh(handler, refreshToken);
    const late = await refresh(handler, refreshToken);
    expect(late.status).toBe(200);
    expect(late.cookies.refreshToken).toBeUndefined();
    const winnerCookie = winner.cookies.refreshToken;
    expect((await refresh(handler, winnerCookie)).status).toBe(200);
  });

  it('refuses the old cookie once the grace window has passed', async () => {
    const handler = createHandler();
    const { refreshToken } = await signIn();
    const winner = await refresh(handler, refreshToken);
    await sleep(GRACE_MS + 100);

    const stale = await refresh(handler, refreshToken);
    expect(stale.status).toBe(401);
    expect(stale.body).toBe('Refresh token expired or not found for this user');
    expect((await refresh(handler, winner.cookies.refreshToken)).status).toBe(200);
  });

  it('honours only the token rotated last, not older ones', async () => {
    const handler = createHandler();
    const { refreshToken: first } = await signIn();
    const second = (await refresh(handler, first)).cookies.refreshToken;
    const third = (await refresh(handler, second)).cookies.refreshToken;
    expect(third).toEqual(expect.any(String));
    expect((await refresh(handler, first)).status).toBe(401);
    expect((await refresh(handler, second)).status).toBe(200);
  });

  it('retires the old token immediately with a zero grace window', async () => {
    const handler = createHandler(0);
    const { refreshToken } = await signIn();
    expect((await refresh(handler, refreshToken)).status).toBe(200);
    expect((await refresh(handler, refreshToken)).status).toBe(401);
  });

  it('ends the session when logout presents the just-rotated cookie', async () => {
    const handler = createHandler();
    const { refreshToken } = await signIn();
    await refresh(handler, refreshToken);
    await methods.deleteSession({ refreshToken });
    expect(await mongoose.models.Session.countDocuments()).toBe(0);
  });

  it('gives no grace after the sessions were revoked', async () => {
    const handler = createHandler();
    const { userId, refreshToken } = await signIn();
    await refresh(handler, refreshToken);
    await methods.deleteAllUserSessions({ userId });
    expect((await refresh(handler, refreshToken)).status).toBe(401);
  });
});
