const WebSocket = require('ws');
const {
  startBridgeServer,
  FakeDesktop,
  USER_A,
  USER_B,
} = require('~/test/services/desktopBridgeHarness');
const { BridgeErrorCodes, DISCONNECTED_MESSAGE } = require('../errors');

const wsUrl = (h) => `ws://127.0.0.1:${h.port}/api/desktop-bridge/ws`;

/** Opens a raw socket and resolves with the HTTP status of a refused upgrade. */
const upgradeStatus = (url, { protocols, headers } = {}) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(url, protocols, { headers });
    ws.once('unexpected-response', (_req, res) => {
      resolve(res.statusCode);
      res.resume();
    });
    ws.once('open', () => {
      ws.terminate();
      reject(new Error('upgrade unexpectedly succeeded'));
    });
    ws.once('error', () => undefined);
  });

describe('DesktopBridge ticket and status routes', () => {
  let h;
  beforeEach(async () => {
    h = await startBridgeServer();
  });
  afterEach(() => h.stop());

  it('requires a session for /ticket and /status', async () => {
    const ticket = await fetch(`${h.baseUrl}/api/desktop-bridge/ticket`, { method: 'POST' });
    const status = await fetch(`${h.baseUrl}/api/desktop-bridge/status`);
    expect(ticket.status).toBe(401);
    expect(status.status).toBe(401);
  });

  it('issues a no-store ticket with the WebSocket path', async () => {
    const res = await fetch(`${h.baseUrl}/api/desktop-bridge/ticket`, {
      method: 'POST',
      headers: { 'X-Test-User': USER_A },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body).toEqual({
      ticket: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      wsPath: '/api/desktop-bridge/ws',
      expiresIn: 60,
    });
  });

  it('applies the ticket rate limiter', async () => {
    await h.stop();
    h = await startBridgeServer({
      ticketLimiter: (_req, res) => res.status(429).json({ error: 'slow down' }),
    });
    const res = await fetch(`${h.baseUrl}/api/desktop-bridge/ticket`, {
      method: 'POST',
      headers: { 'X-Test-User': USER_A },
    });
    expect(res.status).toBe(429);
  });

  it('reports only the caller’s own desktop', async () => {
    const desktop = await h.connectDesktop(USER_A, { version: '1.2.3' });
    await new Promise((r) => setTimeout(r, 50));
    const mine = await (
      await fetch(`${h.baseUrl}/api/desktop-bridge/status`, { headers: { 'X-Test-User': USER_A } })
    ).json();
    const theirs = await (
      await fetch(`${h.baseUrl}/api/desktop-bridge/status`, { headers: { 'X-Test-User': USER_B } })
    ).json();
    expect(mine).toEqual({
      connected: true,
      generation: desktop.welcome.generation,
      connectedAt: expect.any(String),
      app: 'gars bot desktop (fake)',
      version: '1.2.3',
    });
    expect(theirs).toEqual({
      connected: false,
      generation: null,
      connectedAt: null,
      app: null,
      version: null,
    });
  });

  it('answers a plain GET on the WebSocket path with 426', async () => {
    const res = await fetch(`${h.baseUrl}/api/desktop-bridge/ws`);
    expect(res.status).toBe(426);
  });
});

describe('DesktopBridge WebSocket handshake', () => {
  let h;
  beforeEach(async () => {
    h = await startBridgeServer();
  });
  afterEach(() => h.stop());

  it('accepts a ticket in the Authorization header and sends bridge/welcome', async () => {
    const desktop = await h.connectDesktop(USER_A);
    expect(desktop.welcome).toEqual({ protocol: 'gars-desktop-bridge.v1', generation: 1 });
    expect(desktop.ws.protocol).toBe('gars-desktop-bridge.v1');
    expect(h.bridge.registry.get(USER_A)?.generation).toBe(1);
  });

  it('accepts a ticket in the ticket.<ticket> subprotocol', async () => {
    const desktop = await h.connectDesktop(USER_A, { via: 'protocol' });
    expect(desktop.ws.protocol).toBe('gars-desktop-bridge.v1');
    expect(h.bridge.registry.get(USER_A)).toBeDefined();
  });

  it('binds the ticket to the user and tenant that requested it', async () => {
    const { ticket } = await h.issueTicket(USER_A, { 'X-Test-Tenant': 'tenant-1' });
    await FakeDesktop.connect({ url: wsUrl(h), ticket });
    const conn = h.bridge.registry.get(USER_A);
    expect(conn.tenantId).toBe('tenant-1');
    expect(h.bridge.registry.get(USER_B)).toBeUndefined();
  });

  it('rejects a missing ticket with 401', async () => {
    expect(await upgradeStatus(wsUrl(h), { protocols: ['gars-desktop-bridge.v1'] })).toBe(401);
  });

  it('rejects an unknown ticket with 401', async () => {
    const status = await upgradeStatus(wsUrl(h), {
      headers: { Authorization: `Bearer ${'Z'.repeat(43)}` },
    });
    expect(status).toBe(401);
  });

  it('rejects a reused ticket with 401', async () => {
    const { ticket } = await h.issueTicket(USER_A);
    const first = await FakeDesktop.connect({ url: wsUrl(h), ticket });
    const status = await upgradeStatus(wsUrl(h), {
      headers: { Authorization: `Bearer ${ticket}` },
    });
    expect(status).toBe(401);
    expect(first.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('rejects an expired ticket with 401', async () => {
    await h.stop();
    let clock = 0;
    h = await startBridgeServer({ bridge: { now: () => clock } });
    const { ticket } = await h.issueTicket(USER_A);
    clock += 60_001;
    const status = await upgradeStatus(wsUrl(h), {
      headers: { Authorization: `Bearer ${ticket}` },
    });
    expect(status).toBe(401);
  });

  it('rejects mismatched header and subprotocol tickets', async () => {
    const a = await h.issueTicket(USER_A);
    const b = await h.issueTicket(USER_B);
    const status = await upgradeStatus(wsUrl(h), {
      protocols: ['gars-desktop-bridge.v1', `ticket.${b.ticket}`],
      headers: { Authorization: `Bearer ${a.ticket}` },
    });
    expect(status).toBe(401);
  });

  it('rejects subprotocol offers without gars-desktop-bridge.v1', async () => {
    const { ticket } = await h.issueTicket(USER_A);
    const status = await upgradeStatus(wsUrl(h), {
      protocols: ['other.v1'],
      headers: { Authorization: `Bearer ${ticket}` },
    });
    expect(status).toBe(400);
  });

  it('rejects a foreign browser Origin before redeeming the ticket', async () => {
    const { ticket } = await h.issueTicket(USER_A);
    const status = await upgradeStatus(wsUrl(h), {
      headers: { Authorization: `Bearer ${ticket}`, Origin: 'https://evil.example' },
    });
    expect(status).toBe(403);
    expect(await upgradeStatus(wsUrl(h), { headers: { Origin: 'null' } })).toBe(403);
    const desktop = await FakeDesktop.connect({ url: wsUrl(h), ticket });
    expect(desktop.welcome.generation).toBe(1);
  });

  it('accepts the deployment’s own Origin', async () => {
    const { ticket } = await h.issueTicket(USER_A);
    const desktop = await FakeDesktop.connect({
      url: wsUrl(h),
      ticket,
      origin: 'https://chat.example.com',
    });
    expect(desktop.welcome).toBeTruthy();
  });

  it('never logs the ticket', async () => {
    const { ticket } = await h.issueTicket(USER_A);
    await upgradeStatus(wsUrl(h), {
      headers: { Authorization: `Bearer ${ticket}`, Origin: 'https://evil.example' },
    });
    await FakeDesktop.connect({ url: wsUrl(h), ticket });
    await upgradeStatus(wsUrl(h), { headers: { Authorization: `Bearer ${ticket}` } });
    const logged = JSON.stringify([
      h.logger.info.mock.calls,
      h.logger.warn.mock.calls,
      h.logger.error.mock.calls,
    ]);
    expect(logged).not.toContain(ticket);
  });

  it('destroys upgrades on other paths when it is the only upgrade listener', async () => {
    const status = await new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${h.port}/api/other`);
      ws.once('error', (err) => resolve(err.code ?? err.message));
      ws.once('open', () => resolve('open'));
    });
    expect(status).not.toBe('open');
  });
});

describe('DesktopBridge connection registry', () => {
  let h;
  beforeEach(async () => {
    h = await startBridgeServer({ bridge: { callTimeoutMs: 1_000 } });
  });
  afterEach(() => h.stop());

  it('replaces the previous desktop with close code 4001 and rejects its pending calls', async () => {
    const first = await h.connectDesktop(USER_A, { onRequest: () => undefined });
    const pending = h.bridge.registry
      .get(USER_A)
      .request('tools/call', { name: 'write_file', arguments: { path: 'x', content: 'y' } });
    await first.waitFor((f) => f.method === 'tools/call');

    const second = await h.connectDesktop(USER_A);
    await expect(pending).rejects.toMatchObject({
      code: BridgeErrorCodes.DISCONNECTED,
      message: DISCONNECTED_MESSAGE,
    });
    expect(await first.closed).toEqual({ code: 4001, reason: 'replaced' });
    expect(second.welcome.generation).toBe(first.welcome.generation + 1);
    expect(h.bridge.registry.get(USER_A).generation).toBe(second.welcome.generation);
  });

  it('keeps the new desktop routable when the replaced socket finishes closing', async () => {
    const first = await h.connectDesktop(USER_A);
    await h.connectDesktop(USER_A);
    await first.closed;
    const result = await h.bridge.registry.get(USER_A).request('tools/list', {});
    expect(result.tools).toHaveLength(require('../tools.schema.json').tools.length);
  });

  it('matches responses to requests by id, out of order', async () => {
    const held = [];
    const desktop = await h.connectDesktop(USER_A, {
      onRequest: (frame) => {
        held.push(frame);
        if (held.length === 2) {
          desktop.send({ jsonrpc: '2.0', id: held[1].id, result: { content: [], tag: 'second' } });
          desktop.send({ jsonrpc: '2.0', id: held[0].id, result: { content: [], tag: 'first' } });
        }
        return undefined;
      },
    });
    const conn = h.bridge.registry.get(USER_A);
    const [a, b] = await Promise.all([
      conn.request('tools/call', { name: 'list_allowed_directories', arguments: {} }),
      conn.request('tools/call', { name: 'list_allowed_directories', arguments: {} }),
    ]);
    expect(a.tag).toBe('first');
    expect(b.tag).toBe('second');
    expect(held.map((f) => f.id)).toEqual([
      `${desktop.welcome.generation}:1`,
      `${desktop.welcome.generation}:2`,
    ]);
    expect(conn.pendingCount).toBe(0);
  });

  it('drops unknown and duplicate response ids without affecting pending calls', async () => {
    let first;
    const desktop = await h.connectDesktop(USER_A, {
      onRequest: (frame) => {
        first = frame;
        return undefined;
      },
    });
    const conn = h.bridge.registry.get(USER_A);
    const pending = conn.request('tools/list', {});
    await desktop.waitFor((f) => f.method === 'tools/list');
    desktop.send({ jsonrpc: '2.0', id: '999:1', result: { tools: [] } });
    desktop.send({ jsonrpc: '2.0', id: first.id, result: { tools: [{ name: 'ok' }] } });
    desktop.send({ jsonrpc: '2.0', id: first.id, result: { tools: [{ name: 'dup' }] } });
    await expect(pending).resolves.toEqual({ tools: [{ name: 'ok' }] });
    await new Promise((r) => setTimeout(r, 50));
    expect(h.logger.warn).toHaveBeenCalledWith(expect.stringContaining('unknown or duplicate id'));
    expect(desktop.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('surfaces a JSON-RPC error from the desktop', async () => {
    await h.connectDesktop(USER_A, {
      onRequest: () => ({ error: { code: -32602, message: 'bad params' } }),
    });
    await expect(h.bridge.registry.get(USER_A).request('tools/list', {})).rejects.toMatchObject({
      code: BridgeErrorCodes.REMOTE_ERROR,
      message: 'bad params',
      rpcCode: -32602,
    });
  });

  it('times out, notifies the desktop with notifications/cancelled and ignores the late reply', async () => {
    const desktop = await h.connectDesktop(USER_A, { onRequest: () => undefined });
    const conn = h.bridge.registry.get(USER_A);
    const started = Date.now();
    await expect(
      conn.request('tools/call', { name: 'write_file', arguments: {} }, { timeoutMs: 100 }),
    ).rejects.toMatchObject({ code: BridgeErrorCodes.TIMEOUT });
    expect(Date.now() - started).toBeGreaterThanOrEqual(90);
    const request = desktop.requests[0];
    const cancel = await desktop.waitFor((f) => f.method === 'notifications/cancelled');
    expect(cancel.params).toEqual({ requestId: request.id, reason: 'timeout' });
    desktop.send({ jsonrpc: '2.0', id: request.id, result: { content: [] } });
    await new Promise((r) => setTimeout(r, 50));
    expect(conn.pendingCount).toBe(0);
  });

  it('cancels on abort and tells the desktop', async () => {
    const desktop = await h.connectDesktop(USER_A, { onRequest: () => undefined });
    const controller = new AbortController();
    const pending = h.bridge.registry
      .get(USER_A)
      .request('tools/call', { name: 'edit_file', arguments: {} }, { signal: controller.signal });
    await desktop.waitFor((f) => f.method === 'tools/call');
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: BridgeErrorCodes.CANCELLED });
    const cancel = await desktop.waitFor((f) => f.method === 'notifications/cancelled');
    expect(cancel.params.reason).toBe('cancelled');
  });

  it('rejects pending calls on disconnect and does not replay them on reconnect', async () => {
    const first = await h.connectDesktop(USER_A, { onRequest: () => undefined });
    const pending = h.bridge.registry
      .get(USER_A)
      .request('tools/call', { name: 'write_file', arguments: { path: 'a', content: 'b' } });
    await first.waitFor((f) => f.method === 'tools/call');
    first.ws.terminate();
    await expect(pending).rejects.toMatchObject({
      code: BridgeErrorCodes.DISCONNECTED,
      message: 'desktop disconnected; result unknown, check the file before retrying',
    });
    expect(h.bridge.registry.get(USER_A)).toBeUndefined();

    const second = await h.connectDesktop(USER_A);
    await new Promise((r) => setTimeout(r, 100));
    expect(second.requests).toHaveLength(0);
  });

  it('refuses requests once the per-connection pending limit is reached', async () => {
    await h.stop();
    h = await startBridgeServer({ bridge: { maxPending: 1 } });
    await h.connectDesktop(USER_A, { onRequest: () => undefined });
    const conn = h.bridge.registry.get(USER_A);
    const first = conn.request('tools/list', {});
    await expect(conn.request('tools/list', {})).rejects.toMatchObject({
      code: BridgeErrorCodes.BUSY,
    });
    conn.close(4003, 'test');
    await expect(first).rejects.toMatchObject({ code: BridgeErrorCodes.DISCONNECTED });
  });

  it('refuses outbound frames larger than maxPayload', async () => {
    await h.stop();
    h = await startBridgeServer({ bridge: { maxPayloadBytes: 1024 } });
    await h.connectDesktop(USER_A);
    await expect(
      h.bridge.registry
        .get(USER_A)
        .request('tools/call', { name: 'write_file', arguments: { content: 'x'.repeat(2048) } }),
    ).rejects.toMatchObject({ code: BridgeErrorCodes.TOO_LARGE });
  });

  it.each([
    ['invalid JSON', (d) => d.send('{not json')],
    ['a batch array', (d) => d.send('[]')],
    ['a binary frame', (d) => d.ws.send(Buffer.from('{}'), { binary: true })],
    [
      'a wrong hello protocol',
      (d) => d.send({ jsonrpc: '2.0', method: 'bridge/hello', params: { protocol: 'v0' } }),
    ],
    [
      'a response with both result and error',
      (d) => d.send({ jsonrpc: '2.0', id: '1:1', result: {}, error: {} }),
    ],
  ])('closes with 4008 on %s', async (_name, act) => {
    const desktop = await h.connectDesktop(USER_A);
    act(desktop);
    expect((await desktop.closed).code).toBe(4008);
    expect(h.bridge.registry.get(USER_A)).toBeUndefined();
  });

  it('answers desktop-originated requests with method-not-found', async () => {
    const desktop = await h.connectDesktop(USER_A);
    desktop.send({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: {} });
    const reply = await desktop.waitFor((f) => f.id === 7);
    expect(reply.error.code).toBe(-32601);
  });

  it('strips control characters from and truncates the hello labels', async () => {
    await h.connectDesktop(USER_A, { version: `1.0\r\nforged line${'x'.repeat(100)}` });
    await new Promise((r) => setTimeout(r, 50));
    const { version } = h.bridge.registry.status(USER_A);
    expect(version).not.toMatch(/[\r\n]/);
    expect(version.startsWith('1.0forged line')).toBe(true);
    expect(version).toHaveLength(64);
  });

  it('closes a user’s desktop with 4003 when the session ends', async () => {
    const desktop = await h.connectDesktop(USER_A);
    h.bridge.registry.disconnectUser(USER_A);
    expect((await desktop.closed).code).toBe(4003);
  });

  it('terminates a desktop that misses a heartbeat pong', async () => {
    const desktop = await h.connectDesktop(USER_A, { autoPong: false });
    /* Any inbound frame counts as liveness, so let the hello land first. */
    await new Promise((r) => setTimeout(r, 50));
    h.bridge.registry.beat();
    await new Promise((r) => setTimeout(r, 50));
    expect(h.bridge.registry.get(USER_A)).toBeDefined();
    h.bridge.registry.beat();
    expect((await desktop.closed).code).toBe(1006);
    expect(h.bridge.registry.get(USER_A)).toBeUndefined();
  });

  it('keeps a desktop that answers pings', async () => {
    await h.connectDesktop(USER_A);
    h.bridge.registry.beat();
    await new Promise((r) => setTimeout(r, 50));
    h.bridge.registry.beat();
    expect(h.bridge.registry.get(USER_A)).toBeDefined();
  });

  it('closes every desktop with 1001 on shutdown', async () => {
    const a = await h.connectDesktop(USER_A);
    const b = await h.connectDesktop(USER_B);
    h.bridge.close();
    expect((await a.closed).code).toBe(1001);
    expect((await b.closed).code).toBe(1001);
  });
});
