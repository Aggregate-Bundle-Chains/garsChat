const { ClusterCoordinator } = require('./cluster');
const { ConnectionRegistry } = require('./registry');
const { createRedisBridgeStore } = require('./redisStore');
const { TicketStore, SharedTicketStore } = require('./tickets');
const { createUpgradeHandler, deploymentBasePath, WS_PATH } = require('./upgrade');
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
 * WebSocket upgrade hook and the two express routers. Without `store` everything
 * is per process; with a shared `store` (Redis mode) tickets and desktop ownership
 * are shared and calls are forwarded to the instance that holds the WebSocket.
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
 * @param {import('./redisStore').BridgeStore} [options.store] - Shared state; enables multi-instance mode
 * @param {string} [options.instanceId] - Multi-instance mode only; default a random UUID
 * @param {string} [options.basePath] - Deployment sub-path; default from DOMAIN_CLIENT / DOMAIN_SERVER
 */
function createDesktopBridge(options = {}) {
  const logger = options.logger ?? defaultLogger();
  const now = options.now ?? Date.now;
  const maxPayloadBytes =
    options.maxPayloadBytes ??
    positiveInt(process.env.GARS_DESKTOP_BRIDGE_MAX_PAYLOAD_BYTES, 16 * MiB);
  const callTimeoutMs =
    options.callTimeoutMs ?? positiveInt(process.env.GARS_DESKTOP_BRIDGE_CALL_TIMEOUT_MS, 300_000);

  const heartbeatMs = options.heartbeatMs ?? 30_000;
  const ticketTtlMs = options.ticketTtlMs ?? 60_000;
  const basePath = options.basePath ?? deploymentBasePath();
  const cluster = options.store
    ? new ClusterCoordinator({
        store: options.store,
        logger,
        callTimeoutMs,
        instanceId: options.instanceId,
        ownerTtlMs: Math.max(heartbeatMs * 3, 90_000),
      })
    : null;
  const tickets = options.store
    ? new SharedTicketStore({ store: options.store, ttlMs: ticketTtlMs, now })
    : new TicketStore({ ttlMs: ticketTtlMs, now });
  const registry = new ConnectionRegistry({
    logger,
    now,
    callTimeoutMs,
    maxPayloadBytes,
    heartbeatMs,
    maxPending: options.maxPending ?? 32,
    hooks: cluster?.hooks(),
  });
  cluster?.bind(registry);
  cluster?.start();
  /** Finds a user's desktop: the local registry, or the cluster in Redis mode. */
  const locator = cluster ?? {
    lookup: (userId) => registry.get(userId),
    status: (userId) => registry.status(userId),
  };
  const upgrade = createUpgradeHandler({
    tickets,
    registry,
    logger,
    maxPayloadBytes,
    allowedOrigins: options.allowedOrigins,
    basePath,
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
    logger.info(
      `[DesktopBridge] WebSocket endpoint ready at ${basePath ? `${basePath}${WS_PATH} and ` : ''}${WS_PATH}${cluster ? ` (multi-instance via Redis, instance ${cluster.instanceId})` : ''}`,
    );
  };

  const close = () => {
    registry.closeAll(CloseCodes.SHUTDOWN, 'server shutting down');
    cluster?.close();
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
      locator,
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
      locator,
      logger,
      basePath,
      requireJwtAuth,
      ticketLimiter,
    });

  /**
   * Ends a user's desktop session everywhere (logout, session revocation): closes
   * the desktop with 4003 and voids unredeemed tickets. The local part is
   * synchronous; in Redis mode the returned promise settles once the shared part
   * was attempted, and failures are logged, never thrown.
   * @param {string} userId
   * @returns {Promise<void>}
   */
  const disconnectUser = (userId) => {
    const results = [tickets.revokeUser(userId)];
    registry.disconnectUser(userId);
    if (cluster) {
      results.push(cluster.disconnectUser(userId));
    }
    return Promise.all(results).then(
      () => undefined,
      (error) => {
        logger.error(`[DesktopBridge] Could not revoke desktop tickets in Redis (user=${userId})`, {
          name: error?.name,
        });
      },
    );
  };

  return {
    tickets,
    registry,
    cluster,
    locator,
    upgrade,
    basePath,
    attach,
    close,
    disconnectUser,
    mcpRouter,
    apiRouter,
  };
}

/**
 * Redis-backed shared state when the deployment runs with `USE_REDIS`, reusing the
 * shared ioredis client plus a dedicated subscriber. `undefined` otherwise.
 */
function createRedisStoreFromEnv(logger) {
  const { cacheConfig, ioredisClient, createIoRedisSubscriber } = require('@librechat/api');
  if (!cacheConfig.USE_REDIS || !ioredisClient) {
    return undefined;
  }
  return createRedisBridgeStore({
    client: ioredisClient,
    subscriber: createIoRedisSubscriber(ioredisClient, '[DesktopBridge] Redis subscriber'),
    channelPrefix: `${cacheConfig.REDIS_KEY_PREFIX}${cacheConfig.GLOBAL_PREFIX_SEPARATOR}`,
    logger,
  });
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
  singleton ??= createDesktopBridge({ store: createRedisStoreFromEnv(defaultLogger()) });
  return singleton;
}

module.exports = {
  createDesktopBridge,
  getDesktopBridge,
  disconnectUser: (userId) => {
    if (!userId) {
      return;
    }
    /* In Redis mode the desktop may sit on another instance, so the bridge must exist here. */
    const bridge =
      singleton ?? (require('@librechat/api').cacheConfig.USE_REDIS ? getDesktopBridge() : null);
    void bridge?.disconnectUser(userId.toString().toLowerCase());
  },
  attach: (server) =>
    getDesktopBridge().attach(server, {
      registerShutdownTask: require('@librechat/api').registerShutdownTask,
    }),
  mcpRouter: () => getDesktopBridge().mcpRouter(),
  apiRouter: (deps) => getDesktopBridge().apiRouter(deps),
};
