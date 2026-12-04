const { TicketStore } = require('./tickets');
const { ConnectionRegistry } = require('./registry');
const { createUpgradeHandler, WS_PATH } = require('./upgrade');
const { createMcpRouter } = require('./mcp');
const { createApiRouter } = require('./routes');
const { CloseCodes } = require('./errors');

const MiB = 1024 * 1024;
const CLOSE_GRACE_MS = 2_000;

const positiveInt = (value, fallback) => {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const defaultLogger = () => require('@librechat/data-schemas').logger;

/**
 * Builds a desktop bridge: ticket store, per-user connection registry, the
 * WebSocket upgrade hook and the two express routers. Everything is per process.
 *
 * @param {object} [options]
 * @param {object} [options.logger]
 * @param {number} [options.ticketTtlMs=60000]
 * @param {number} [options.callTimeoutMs] - default env GARS_DESKTOP_BRIDGE_CALL_TIMEOUT_MS or 300000
 * @param {number} [options.heartbeatMs=30000]
 * @param {number} [options.maxPayloadBytes] - default env GARS_DESKTOP_BRIDGE_MAX_PAYLOAD_BYTES or 16 MiB
 * @param {number} [options.maxPending=32]
 * @param {() => string | undefined} [options.getSecret]
 * @param {() => string[]} [options.allowedOrigins]
 * @param {() => number} [options.now]
 */
function createDesktopBridge(options = {}) {
  const logger = options.logger ?? defaultLogger();
  const now = options.now ?? Date.now;
  const maxPayloadBytes =
    options.maxPayloadBytes ??
    positiveInt(process.env.GARS_DESKTOP_BRIDGE_MAX_PAYLOAD_BYTES, 16 * MiB);
  const callTimeoutMs =
    options.callTimeoutMs ?? positiveInt(process.env.GARS_DESKTOP_BRIDGE_CALL_TIMEOUT_MS, 300_000);

  const tickets = new TicketStore({ ttlMs: options.ticketTtlMs ?? 60_000, now });
  const registry = new ConnectionRegistry({
    logger,
    now,
    callTimeoutMs,
    maxPayloadBytes,
    heartbeatMs: options.heartbeatMs ?? 30_000,
    maxPending: options.maxPending ?? 32,
  });
  const upgrade = createUpgradeHandler({
    tickets,
    registry,
    logger,
    maxPayloadBytes,
    allowedOrigins: options.allowedOrigins,
  });

  const attachedServers = new Set();

  /**
   * Hooks the bridge into an HTTP server's `upgrade` event. Other upgrade paths
   * are left to other listeners, or refused when this is the only one.
   * @param {import('http').Server} server
   * @param {{ registerShutdownTask?: Function }} [hooks]
   */
  const attach = (server, { registerShutdownTask } = {}) => {
    if (attachedServers.has(server)) {
      return;
    }
    attachedServers.add(server);
    /* Upgraded sockets keep `server.close()` from finishing, so close them before the drain. */
    registerShutdownTask?.('desktop-bridge', close, { phase: 'pre-drain' });
    server.on('upgrade', (req, socket, head) => {
      if (upgrade.handleUpgrade(req, socket, head)) {
        return;
      }
      if (server.listenerCount('upgrade') === 1) {
        socket.destroy();
      }
    });
    server.once('close', () => close());
    registry.startHeartbeat();
    logger.info(`[DesktopBridge] WebSocket endpoint ready at ${WS_PATH}`);
  };

  const close = () => {
    registry.closeAll(CloseCodes.SHUTDOWN, 'server shutting down');
    /* Give close frames a moment, then drop sockets whose peer never answered. */
    const timer = setTimeout(() => {
      for (const client of upgrade.wss.clients) {
        client.terminate();
      }
    }, CLOSE_GRACE_MS);
    timer.unref?.();
  };

  const mcpRouter = () =>
    createMcpRouter({
      registry,
      logger,
      getSecret: options.getSecret,
      maxBodyBytes: maxPayloadBytes,
    });

  /**
   * @param {object} deps
   * @param {import('express').RequestHandler} deps.requireJwtAuth
   * @param {import('express').RequestHandler} [deps.ticketLimiter]
   */
  const apiRouter = ({ requireJwtAuth, ticketLimiter = createTicketLimiter() }) =>
    createApiRouter({
      tickets,
      registry,
      requireJwtAuth,
      ticketLimiter,
    });

  return { tickets, registry, upgrade, attach, close, mcpRouter, apiRouter };
}

/** Ten tickets per user per minute; Redis-backed when the deployment uses Redis. */
function createTicketLimiter() {
  const rateLimit = require('express-rate-limit');
  const { limiterCache, removePorts } = require('@librechat/api');
  return rateLimit({
    windowMs: 60_000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.user?.id ?? removePorts(req),
    store: limiterCache('desktop_bridge_ticket_limiter'),
    handler: (_req, res) =>
      res.status(429).json({ error: 'Too many desktop bridge tickets, try again in a minute' }),
  });
}

let singleton;

/** The process-wide bridge used by `api/server/index.js`. */
function getDesktopBridge() {
  singleton ??= createDesktopBridge();
  return singleton;
}

module.exports = {
  createDesktopBridge,
  getDesktopBridge,
  disconnectUser: (userId) => {
    if (!singleton || !userId) {
      return;
    }
    const id = userId.toString().toLowerCase();
    singleton.tickets.revokeUser(id);
    singleton.registry.disconnectUser(id);
  },
  attach: (server) =>
    getDesktopBridge().attach(server, {
      registerShutdownTask: require('@librechat/api').registerShutdownTask,
    }),
  mcpRouter: () => getDesktopBridge().mcpRouter(),
  apiRouter: (deps) => getDesktopBridge().apiRouter(deps),
};
