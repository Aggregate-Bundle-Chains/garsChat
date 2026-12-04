const http = require('http');
const express = require('express');
const { createDesktopBridge } = require('~/server/services/DesktopBridge');
const { FakeDesktop } = require('../../../scripts/desktop-bridge-fake-desktop');

const SECRET = 'test-secret-0123456789abcdef';
const USER_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const USER_B = 'bbbbbbbbbbbbbbbbbbbbbbbb';

const silentLogger = () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
});

/** Test auth: `X-Test-User: <id>` stands in for a valid LibreChat session. */
const fakeJwtAuth = (req, res, next) => {
  const id = req.headers['x-test-user'];
  if (!id) {
    res.status(401).json({ message: 'Unauthorized' });
    return;
  }
  req.user = { id, tenantId: req.headers['x-test-tenant'] };
  next();
};

/**
 * Starts an ephemeral in-process server on 127.0.0.1:<random> wired like
 * api/server/index.js: MCP router before the 3mb JSON parser, session routes
 * after it, and the upgrade hook on the HTTP server.
 */
async function startBridgeServer(options = {}) {
  const logger = silentLogger();
  const secret = Object.prototype.hasOwnProperty.call(options, 'secret') ? options.secret : SECRET;
  const bridge =
    options.instance ??
    createDesktopBridge({
      logger,
      heartbeatMs: 0,
      getSecret: () => secret,
      allowedOrigins: () => ['https://chat.example.com'],
      ...options.bridge,
    });
  const app = express();
  app.use('/api/desktop-bridge/mcp', bridge.mcpRouter());
  app.use(express.json({ limit: '3mb' }));
  app.use(
    '/api/desktop-bridge',
    bridge.apiRouter({
      requireJwtAuth: fakeJwtAuth,
      ticketLimiter: options.ticketLimiter ?? ((_req, _res, next) => next()),
    }),
  );
  const server = http.createServer(app);
  bridge.attach(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const issueTicket = async (userId, extraHeaders = {}) => {
    const res = await fetch(`${baseUrl}/api/desktop-bridge/ticket`, {
      method: 'POST',
      headers: { 'X-Test-User': userId, ...extraHeaders },
    });
    if (!res.ok) {
      throw new Error(`ticket HTTP ${res.status}`);
    }
    return res.json();
  };

  const desktops = [];
  const connectDesktop = async (userId, desktopOptions = {}) => {
    const { ticket, wsPath } = await issueTicket(userId);
    const desktop = await FakeDesktop.connect({
      url: `ws://127.0.0.1:${port}${wsPath}`,
      ticket,
      ...desktopOptions,
    });
    desktops.push(desktop);
    return desktop;
  };

  const stop = async () => {
    bridge.close();
    await Promise.all(desktops.map((d) => d.close().catch(() => undefined)));
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  };

  return { bridge, server, port, baseUrl, logger, issueTicket, connectDesktop, stop };
}

module.exports = { startBridgeServer, FakeDesktop, SECRET, USER_A, USER_B, silentLogger };
