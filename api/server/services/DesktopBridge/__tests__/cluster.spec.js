const { randomBytes } = require('crypto');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const {
  StreamableHTTPClientTransport,
} = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const {
  createSharedState,
  createMemoryBridgeStore,
} = require('~/test/services/desktopBridgeMemoryStore');
const {
  startBridgeServer,
  FakeDesktop,
  silentLogger,
  SECRET,
  USER_A,
} = require('~/test/services/desktopBridgeHarness');
const {
  describeRealRedis,
  openRedisBridgeStore,
  cleanupRedisKeys,
} = require('~/test/services/desktopBridgeRedis');
const { createDesktopBridge } = require('..');
const {
  BridgeErrorCodes,
  DISCONNECTED_MESSAGE,
  NOT_CONNECTED_MESSAGE,
  UNAVAILABLE_MESSAGE,
} = require('../errors');

/** Polls until `check` returns a truthy value. */
async function waitUntil(check, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error('condition not met in time');
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const bridgeFor = (store, instanceId) =>
  createDesktopBridge({
    logger: silentLogger(),
    heartbeatMs: 0,
    getSecret: () => SECRET,
    allowedOrigins: () => [],
    store,
    instanceId,
  });

async function connectMcp(h, userId) {
  const client = new Client({ name: 'librechat-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(
    new URL(`${h.baseUrl}/api/desktop-bridge/mcp`),
    { requestInit: { headers: { Authorization: `Bearer ${SECRET}`, 'X-Gars-User-Id': userId } } },
  );
  await client.connect(transport);
  return client;
}

const status = async (h, userId) => {
  const res = await fetch(`${h.baseUrl}/api/desktop-bridge/status`, {
    headers: { 'X-Test-User': userId },
  });
  return { status: res.status, body: await res.json() };
};

function clusterCases(useRedis) {
  let shared;
  let a;
  let b;
  let userA;
  let userB;
  const extraDesktops = [];
  const redisFixtures = [];

  const openStore = async () => {
    if (!useRedis) {
      return createMemoryBridgeStore(shared);
    }
    const fixture = await openRedisBridgeStore();
    redisFixtures.push(fixture);
    return fixture.store;
  };

  /** Ticket from `issuer`, WebSocket to `acceptor`. */
  const connectAcross = async (issuer, acceptor, userId, options = {}) => {
    const { ticket, wsPath } = await issuer.issueTicket(userId);
    const desktop = await FakeDesktop.connect({
      url: `ws://127.0.0.1:${acceptor.port}${wsPath}`,
      ticket,
      ...options,
    });
    extraDesktops.push(desktop);
    return desktop;
  };

  /** Waits until the shared owner record names `bridge`'s instance for the user. */
  const ownedBy = (h, userId) =>
    waitUntil(async () => {
      const owner = await h.bridge.cluster.store.getOwner(userId);
      return owner?.instanceId === h.bridge.cluster.instanceId ? owner : null;
    });

  beforeEach(async () => {
    shared = useRedis ? undefined : createSharedState();
    // Earlier tests may still have expiring owner or ticket-epoch records under the same prefix.
    userA = randomBytes(12).toString('hex');
    userB = randomBytes(12).toString('hex');
    a = await startBridgeServer({ instance: bridgeFor(await openStore(), 'instance-a') });
    b = await startBridgeServer({ instance: bridgeFor(await openStore(), 'instance-b') });
    await Promise.all([a.bridge.cluster.ready, b.bridge.cluster.ready]);
  });

  afterEach(async () => {
    await Promise.all(extraDesktops.splice(0).map((d) => d.close().catch(() => undefined)));
    try {
      await Promise.all([a?.stop(), b?.stop()]);
    } finally {
      a = b = undefined;
      for (const fixture of redisFixtures.splice(0)) {
        fixture.close();
      }
    }
  });

  if (useRedis) {
    afterAll(cleanupRedisKeys);
  }

  it('accepts on B a ticket issued on A, exactly once', async () => {
    const { ticket, wsPath } = await a.issueTicket(userA);
    const desktop = await FakeDesktop.connect({
      url: `ws://127.0.0.1:${b.port}${wsPath}`,
      ticket,
    });
    extraDesktops.push(desktop);
    expect(desktop.welcome.generation).toBe(1);
    expect(b.bridge.registry.get(userA)).toBeDefined();
    expect(a.bridge.registry.get(userA)).toBeUndefined();
    await expect(
      FakeDesktop.connect({ url: `ws://127.0.0.1:${a.port}${wsPath}`, ticket }),
    ).rejects.toMatchObject({ status: 401 });
  });

  it('routes MCP tools/list and tools/call on A to the desktop connected to B', async () => {
    const desktop = await connectAcross(a, b, userA);
    await ownedBy(b, userA);
    const client = await connectMcp(a, userA);
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(require('../tools.schema.json').tools.length);
      const result = await client.callTool({
        name: 'read_text_file',
        arguments: { path: '/fake/desktop/work/a.txt' },
      });
      expect(result.isError).toBe(false);
      expect(result.content[0].text).toBe(
        'fake desktop handled read_text_file for /fake/desktop/work/a.txt',
      );
      expect(desktop.requests.map((r) => r.method)).toEqual(['tools/list', 'tools/call']);
    } finally {
      await client.close();
    }
  });

  it('forwards request() from A and relays desktop JSON-RPC errors with their codes', async () => {
    await connectAcross(a, b, userA, {
      onRequest: (frame) =>
        frame.method === 'tools/list'
          ? { tools: [] }
          : { error: { code: -32602, message: 'Invalid params' } },
    });
    await ownedBy(b, userA);
    const handle = await a.bridge.locator.lookup(userA);
    expect(handle).toMatchObject({ remote: true, generation: 1 });
    await expect(handle.request('tools/list', {})).resolves.toEqual({ tools: [] });
    await expect(handle.request('tools/call', { name: 'x', arguments: {} })).rejects.toMatchObject({
      code: BridgeErrorCodes.REMOTE_ERROR,
      message: 'Invalid params',
      rpcCode: -32602,
    });
  });

  it('closes the desktop on A with 4001 when a second desktop connects on B', async () => {
    const first = await connectAcross(a, a, userA);
    await ownedBy(a, userA);
    const second = await connectAcross(b, b, userA);
    const closed = await waitUntil(() => first.closeEvent);
    expect(closed).toEqual({ code: 4001, reason: 'replaced' });
    expect(second.closeEvent).toBeNull();
    await ownedBy(b, userA);
    await waitUntil(() => a.bridge.registry.get(userA) === undefined);
  });

  it('closes the desktop on B with 4003 and voids its tickets when A disconnects the user', async () => {
    const desktop = await connectAcross(b, b, userA, { onRequest: () => undefined });
    const other = await connectAcross(b, b, userB);
    await ownedBy(b, userA);
    const { ticket, wsPath } = await b.issueTicket(userA);
    const handle = await a.bridge.locator.lookup(userA);
    const pending = handle.request('tools/call', { name: 'write_file', arguments: {} });

    await Promise.all([
      expect(pending).rejects.toMatchObject({
        code: BridgeErrorCodes.DISCONNECTED,
        message: DISCONNECTED_MESSAGE,
      }),
      (async () => {
        await desktop.waitFor((frame) => frame.method === 'tools/call');
        await a.bridge.disconnectUser(userA);
      })(),
    ]);
    expect(await waitUntil(() => desktop.closeEvent)).toEqual({ code: 4003, reason: 'signed out' });
    await expect(
      FakeDesktop.connect({ url: `ws://127.0.0.1:${b.port}${wsPath}`, ticket }),
    ).rejects.toMatchObject({ status: 401 });
    expect(other.closeEvent).toBeNull();
    await waitUntil(async () => (await a.bridge.cluster.store.getOwner(userA)) === null);
  });

  it('reports on A the desktop connected to B', async () => {
    const desktop = await connectAcross(b, b, userA, { version: '9.9.9' });
    await waitUntil(async () => (await status(a, userA)).body.version === '9.9.9');
    const mine = await status(a, userA);
    expect(mine).toEqual({
      status: 200,
      body: {
        connected: true,
        generation: desktop.welcome.generation,
        connectedAt: expect.any(String),
        app: 'gars bot desktop (fake)',
        version: '9.9.9',
      },
    });
    expect((await status(a, userB)).body.connected).toBe(false);
    await desktop.close();
    await waitUntil(async () => (await status(a, userA)).body.connected === false);
  });

  it('fails a forwarded call with the disconnect error when the desktop drops mid-call', async () => {
    const desktop = await connectAcross(b, b, userA, { onRequest: () => undefined });
    await ownedBy(b, userA);
    const handle = await a.bridge.locator.lookup(userA);
    const pending = handle.request('tools/call', { name: 'write_file', arguments: {} });
    await desktop.waitFor((frame) => frame.method === 'tools/call');
    desktop.ws.terminate();
    await expect(pending).rejects.toMatchObject({ code: BridgeErrorCodes.DISCONNECTED });
  });

  it('cancels a forwarded call on the owning instance when the caller aborts', async () => {
    const desktop = await connectAcross(b, b, userA, { onRequest: () => undefined });
    await ownedBy(b, userA);
    const handle = await a.bridge.locator.lookup(userA);
    const abort = new AbortController();
    const pending = handle.request(
      'tools/call',
      { name: 'write_file', arguments: {} },
      {
        signal: abort.signal,
      },
    );
    const call = await desktop.waitFor((frame) => frame.method === 'tools/call');
    abort.abort();
    await expect(pending).rejects.toMatchObject({ code: BridgeErrorCodes.CANCELLED });
    const cancel = await desktop.waitFor((frame) => frame.method === 'notifications/cancelled');
    expect(cancel.params.requestId).toBe(call.id);
  });

  it('times out a forwarded call with the same error as a local one', async () => {
    await connectAcross(b, b, userA, { onRequest: () => undefined });
    await ownedBy(b, userA);
    const handle = await a.bridge.locator.lookup(userA);
    await expect(
      handle.request(
        'tools/call',
        { name: 'write_file', arguments: {} },
        { timeoutMs: useRedis ? 750 : 50 },
      ),
    ).rejects.toMatchObject({ code: BridgeErrorCodes.TIMEOUT });
  });

  if (!useRedis) {
    it('answers MCP and status clearly instead of “no desktop” while Redis is down', async () => {
      await connectAcross(b, b, userA);
      await ownedBy(b, userA);
      const client = await connectMcp(a, userA);
      try {
        shared.failing = true;
        const result = await client.callTool({ name: 'list_allowed_directories', arguments: {} });
        expect(result).toMatchObject({ isError: true, content: [{ text: UNAVAILABLE_MESSAGE }] });
        expect(result.content[0].text).not.toBe(NOT_CONNECTED_MESSAGE);
        expect((await status(a, userA)).status).toBe(503);
        const ticket = await fetch(`${a.baseUrl}/api/desktop-bridge/ticket`, {
          method: 'POST',
          headers: { 'X-Test-User': userA },
        });
        expect(ticket.status).toBe(503);
      } finally {
        shared.failing = false;
        await client.close();
      }
    });
  }

  it('heals a lost owner record on the next heartbeat and yields to a newer owner', async () => {
    const desktop = await connectAcross(a, a, userA);
    await ownedBy(a, userA);
    if (useRedis) {
      await redisFixtures[0].removeOwner(userA);
    } else {
      shared.kv.clear();
    }
    a.bridge.registry.beat();
    await ownedBy(a, userA);

    await b.bridge.cluster.store.swapOwner(
      userA,
      { instanceId: 'instance-b', generation: 99, connectedAt: new Date().toISOString() },
      60_000,
    );
    a.bridge.registry.get(userA).alive = true;
    a.bridge.registry.beat();
    expect(await waitUntil(() => desktop.closeEvent)).toEqual({ code: 4001, reason: 'replaced' });
  });
}

describe('DesktopBridge across two instances sharing an in-memory store', () => {
  clusterCases(false);
});
describeRealRedis('DesktopBridge across two instances sharing a real Redis', () => {
  clusterCases(true);
});

describe('DesktopBridge without Redis', () => {
  it('keeps everything in process', async () => {
    const h = await startBridgeServer();
    try {
      expect(h.bridge.cluster).toBeNull();
      const desktop = await h.connectDesktop(USER_A);
      expect(h.bridge.locator.lookup(USER_A)).toBe(h.bridge.registry.get(USER_A));
      expect(h.bridge.locator.status(USER_A)).toMatchObject({
        connected: true,
        generation: desktop.welcome.generation,
      });
    } finally {
      await h.stop();
    }
  });
});
