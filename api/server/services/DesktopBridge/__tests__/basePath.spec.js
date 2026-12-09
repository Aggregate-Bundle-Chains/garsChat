const { startBridgeServer, FakeDesktop, USER_A } = require('~/test/services/desktopBridgeHarness');
const { deploymentBasePath, WS_PATH } = require('../upgrade');

describe('deploymentBasePath', () => {
  it.each([
    [{}, ''],
    [{ DOMAIN_CLIENT: 'https://chat.example.com' }, ''],
    [{ DOMAIN_CLIENT: 'https://chat.example.com/' }, ''],
    [{ DOMAIN_CLIENT: 'https://example.com/gars' }, '/gars'],
    [{ DOMAIN_CLIENT: 'https://example.com/gars/' }, '/gars'],
    [{ DOMAIN_CLIENT: 'https://example.com/a/b//' }, '/a/b'],
    [
      { DOMAIN_CLIENT: 'https://example.com', DOMAIN_SERVER: 'https://example.com/api-root' },
      '/api-root',
    ],
    [
      { DOMAIN_CLIENT: 'https://example.com/gars', DOMAIN_SERVER: 'https://example.com/other' },
      '/gars',
    ],
    [{ DOMAIN_CLIENT: 'not a url', DOMAIN_SERVER: 'http://127.0.0.1:3080/x' }, '/x'],
  ])('derives the sub-path from %j', (env, expected) => {
    expect(deploymentBasePath(env)).toBe(expected);
  });
});

describe('DesktopBridge under a sub-path deployment', () => {
  let h;
  const desktops = [];
  beforeEach(async () => {
    h = await startBridgeServer({ bridge: { basePath: '/gars' } });
  });
  afterEach(async () => {
    await Promise.all(desktops.splice(0).map((d) => d.close().catch(() => undefined)));
    await h.stop();
  });

  const connectAt = async (path) => {
    const { ticket } = await h.issueTicket(USER_A);
    const desktop = await FakeDesktop.connect({ url: `ws://127.0.0.1:${h.port}${path}`, ticket });
    desktops.push(desktop);
    return desktop;
  };

  it('returns a wsPath that already carries the sub-path', async () => {
    const { wsPath } = await h.issueTicket(USER_A);
    expect(wsPath).toBe('/gars/api/desktop-bridge/ws');
  });

  it('accepts the WebSocket with the sub-path (proxy passes it through)', async () => {
    const desktop = await connectAt(`/gars${WS_PATH}`);
    expect(desktop.welcome.generation).toBe(1);
  });

  it('accepts the WebSocket without the sub-path (proxy strips it)', async () => {
    const desktop = await connectAt(WS_PATH);
    expect(desktop.welcome.generation).toBe(1);
  });

  it('leaves other paths alone and keeps the ticket unspent', async () => {
    const { ticket } = await h.issueTicket(USER_A);
    await expect(
      FakeDesktop.connect({ url: `ws://127.0.0.1:${h.port}/other${WS_PATH}`, ticket }),
    ).rejects.toBeDefined();
    const desktop = await FakeDesktop.connect({
      url: `ws://127.0.0.1:${h.port}/gars${WS_PATH}`,
      ticket,
    });
    desktops.push(desktop);
    expect(desktop.welcome).toBeDefined();
  });
});
