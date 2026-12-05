const crypto = require('crypto');
const {
  CloseCodes,
  BridgeErrorCodes,
  DesktopBridgeError,
  UNAVAILABLE_MESSAGE,
  DISCONNECTED_MESSAGE,
} = require('./errors');

const FORWARDED_METHODS = new Set(['tools/list', 'tools/call']);
const KNOWN_CODES = new Set(Object.values(BridgeErrorCodes));

const unavailable = () => new DesktopBridgeError(BridgeErrorCodes.UNAVAILABLE, UNAVAILABLE_MESSAGE);

const disconnectedStatus = () => ({
  connected: false,
  generation: null,
  connectedAt: null,
  app: null,
  version: null,
});

/**
 * Routes desktop bridge traffic between API instances that share a `BridgeStore`.
 *
 * The WebSocket stays on the instance that accepted it; the store records which
 * instance and generation own each user's desktop. Calls for a desktop owned by
 * another instance are published to that instance, which runs them on its local
 * connection and publishes the result back. Nothing is replayed: a lost owner
 * surfaces as the same disconnect or timeout errors as a single process.
 */
class ClusterCoordinator {
  /**
   * @param {object} params
   * @param {import('./redisStore').BridgeStore} params.store
   * @param {object} params.logger
   * @param {number} params.callTimeoutMs
   * @param {number} [params.ownerTtlMs=90000] - Refreshed by every heartbeat
   * @param {number} [params.rpcGraceMs=5000] - Extra wait beyond the owner's own timeout
   * @param {string} [params.instanceId]
   */
  constructor({
    store,
    logger,
    callTimeoutMs,
    ownerTtlMs = 90_000,
    rpcGraceMs = 5_000,
    instanceId = crypto.randomUUID(),
  }) {
    this.store = store;
    this.logger = logger;
    this.callTimeoutMs = callTimeoutMs;
    this.ownerTtlMs = ownerTtlMs;
    this.rpcGraceMs = rpcGraceMs;
    this.instanceId = instanceId;
    /** @type {import('./registry').ConnectionRegistry | null} */
    this.registry = null;
    /** Calls this instance forwarded and still waits on. */
    this.outbound = new Map();
    /** Calls other instances forwarded to a desktop on this instance. */
    this.inbound = new Map();
    this.ready = null;
    this.closed = false;
  }

  /** @param {import('./registry').ConnectionRegistry} registry */
  bind(registry) {
    this.registry = registry;
  }

  /** Registry hooks; each one only starts async work and never throws. */
  hooks() {
    return {
      accepted: (conn) => this.claim(conn),
      hello: (conn) => this.refresh(conn),
      closed: (conn) => this.release(conn),
      beat: (conns) => conns.forEach((conn) => this.refresh(conn, { repair: true })),
    };
  }

  start() {
    this.ready ??= this.store.subscribe(this.instanceId, (message) => this.onMessage(message));
    this.ready.catch((error) => {
      this.logger.error('[DesktopBridge] Could not subscribe to Redis bridge channels', {
        name: error?.name,
      });
    });
    return this.ready;
  }

  record(conn) {
    return {
      instanceId: this.instanceId,
      generation: conn.generation,
      connectedAt: conn.connectedAt.toISOString(),
      app: conn.app,
      version: conn.version,
    };
  }

  async claim(conn) {
    let previous;
    try {
      previous = await this.store.swapOwner(conn.userId, this.record(conn), this.ownerTtlMs);
    } catch (error) {
      this.logger.error(
        `[DesktopBridge] Could not record the desktop owner in Redis, closing (user=${conn.userId} gen=${conn.generation})`,
        { name: error?.name },
      );
      conn.close(CloseCodes.INTERNAL, 'bridge state unavailable');
      return;
    }
    if (conn.closed) {
      await this.release(conn);
      return;
    }
    if (previous && previous.instanceId !== this.instanceId) {
      this.logger.info(
        `[DesktopBridge] Desktop replaces one on another instance (user=${conn.userId} gen=${conn.generation})`,
      );
      await this.publish(previous.instanceId, {
        type: 'close',
        userId: conn.userId,
        generation: previous.generation,
        code: CloseCodes.REPLACED,
        reason: 'replaced',
      });
    }
  }

  async refresh(conn, { repair = false } = {}) {
    if (conn.closed) {
      return;
    }
    try {
      const record = this.record(conn);
      if (await this.store.refreshOwner(conn.userId, record, this.ownerTtlMs)) {
        return;
      }
      if (!repair || conn.closed) {
        return;
      }
      /* The record expired or was released by a race: re-create it, unless a newer desktop owns it. */
      if (await this.store.claimOwner(conn.userId, record, this.ownerTtlMs)) {
        return;
      }
      const owner = await this.store.getOwner(conn.userId);
      if (
        owner &&
        !(owner.instanceId === this.instanceId && owner.generation === conn.generation)
      ) {
        conn.close(CloseCodes.REPLACED, 'replaced');
      }
    } catch (error) {
      this.logger.warn(
        `[DesktopBridge] Could not refresh the desktop owner in Redis (user=${conn.userId} gen=${conn.generation})`,
        { name: error?.name },
      );
    }
  }

  async release(conn) {
    try {
      await this.store.releaseOwner(conn.userId, this.instanceId, conn.generation);
    } catch (error) {
      this.logger.warn(
        `[DesktopBridge] Could not release the desktop owner in Redis (user=${conn.userId} gen=${conn.generation})`,
        { name: error?.name },
      );
    }
  }

  async publish(instanceId, message) {
    try {
      await this.store.publish(instanceId, { ...message, from: this.instanceId });
      return true;
    } catch (error) {
      this.logger.warn(`[DesktopBridge] Redis publish failed (${message.type})`, {
        name: error?.name,
      });
      return false;
    }
  }

  async owner(userId) {
    try {
      return await this.store.getOwner(userId);
    } catch (error) {
      this.logger.warn('[DesktopBridge] Could not read the desktop owner from Redis', {
        name: error?.name,
      });
      throw unavailable();
    }
  }

  /**
   * The user's desktop wherever it is connected: the local connection or a handle
   * that forwards to the owning instance. `undefined` when no desktop is connected.
   * @throws {DesktopBridgeError} `DESKTOP_BRIDGE_UNAVAILABLE` when Redis cannot be read
   */
  async lookup(userId) {
    const local = this.registry.get(userId);
    const owner = await this.owner(userId);
    if (!owner || owner.instanceId === this.instanceId) {
      return local;
    }
    return {
      generation: owner.generation,
      remote: true,
      request: (method, params, opts) => this.forward(owner, userId, method, params, opts),
    };
  }

  /** @throws {DesktopBridgeError} `DESKTOP_BRIDGE_UNAVAILABLE` when Redis cannot be read */
  async status(userId) {
    const local = this.registry.get(userId);
    const owner = await this.owner(userId);
    if (!owner || owner.instanceId === this.instanceId) {
      return local ? local.status() : disconnectedStatus();
    }
    return {
      connected: true,
      generation: owner.generation,
      connectedAt: owner.connectedAt ?? null,
      app: owner.app ?? null,
      version: owner.version ?? null,
    };
  }

  /** Same contract as `DesktopConnection.request`, executed by the owning instance. */
  forward(owner, userId, method, params, { timeoutMs = this.callTimeoutMs, signal } = {}) {
    if (signal?.aborted) {
      return Promise.reject(
        new DesktopBridgeError(BridgeErrorCodes.CANCELLED, 'The tool call was cancelled.'),
      );
    }
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const cancel = (reason) =>
        void this.publish(owner.instanceId, { type: 'cancel', id, reason });
      const onAbort = () => {
        if (this.settle(id)) {
          cancel('cancelled');
          reject(
            new DesktopBridgeError(BridgeErrorCodes.CANCELLED, 'The tool call was cancelled.'),
          );
        }
      };
      const timer = setTimeout(() => {
        if (this.settle(id)) {
          cancel('timeout');
          reject(
            new DesktopBridgeError(
              BridgeErrorCodes.TIMEOUT,
              'The desktop did not answer in time; result unknown, check the file before retrying.',
            ),
          );
        }
      }, timeoutMs + this.rpcGraceMs);
      timer.unref?.();
      signal?.addEventListener('abort', onAbort, { once: true });
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      this.outbound.set(id, { resolve, reject, cleanup });
      void this.publish(owner.instanceId, {
        type: 'rpc',
        id,
        userId,
        generation: owner.generation,
        method,
        params,
        timeoutMs,
      }).then((sent) => {
        if (!sent && this.settle(id)) {
          reject(unavailable());
        }
      });
    });
  }

  /** Removes an outbound entry; returns it when it was still pending. */
  settle(id) {
    const entry = this.outbound.get(id);
    if (!entry) {
      return undefined;
    }
    this.outbound.delete(id);
    entry.cleanup();
    return entry;
  }

  onMessage(message) {
    if (this.closed || message.from === this.instanceId) {
      return;
    }
    switch (message.type) {
      case 'rpc':
        this.serve(message);
        return;
      case 'cancel':
        this.inbound.get(`${message.from}:${message.id}`)?.abort();
        return;
      case 'result':
        this.settle(message.id)?.resolve(message.result);
        return;
      case 'error': {
        const entry = this.settle(message.id);
        if (entry) {
          const code = KNOWN_CODES.has(message.code) ? message.code : BridgeErrorCodes.REMOTE_ERROR;
          const err = new DesktopBridgeError(code, String(message.message ?? '').slice(0, 500));
          err.rpcCode = typeof message.rpcCode === 'number' ? message.rpcCode : undefined;
          entry.reject(err);
        }
        return;
      }
      case 'close':
        this.closeLocal(message);
        return;
      default:
    }
  }

  closeLocal({ userId, generation, code, reason }) {
    const conn = typeof userId === 'string' ? this.registry.get(userId) : undefined;
    if (!conn || (generation != null && conn.generation !== generation)) {
      return;
    }
    conn.close(code, typeof reason === 'string' ? reason : undefined);
  }

  /** Runs a call forwarded by another instance on the local connection. */
  serve({ id, from, userId, generation, method, params, timeoutMs }) {
    const reply = (body) => void this.publish(from, { id, ...body });
    const conn = typeof userId === 'string' ? this.registry.get(userId) : undefined;
    if (!conn || conn.generation !== generation) {
      reply({
        type: 'error',
        code: BridgeErrorCodes.DISCONNECTED,
        message: DISCONNECTED_MESSAGE,
      });
      return;
    }
    if (!FORWARDED_METHODS.has(method)) {
      reply({ type: 'error', code: BridgeErrorCodes.BAD_RESPONSE, message: 'Unsupported method' });
      return;
    }
    const key = `${from}:${id}`;
    const abort = new AbortController();
    this.inbound.set(key, abort);
    const budget =
      Number.isSafeInteger(timeoutMs) && timeoutMs > 0
        ? Math.min(timeoutMs, this.callTimeoutMs)
        : this.callTimeoutMs;
    conn
      .request(method, params ?? {}, { timeoutMs: budget, signal: abort.signal })
      .then(
        (result) => reply({ type: 'result', result }),
        (error) =>
          reply({
            type: 'error',
            code: error instanceof DesktopBridgeError ? error.code : BridgeErrorCodes.REMOTE_ERROR,
            message:
              error instanceof DesktopBridgeError
                ? error.message
                : 'The desktop rejected the request.',
            rpcCode: error?.rpcCode,
          }),
      )
      .finally(() => this.inbound.delete(key));
  }

  /**
   * Closes the user's desktop on every instance and voids their tickets.
   * @returns {Promise<boolean>} whether the broadcast reached Redis
   */
  disconnectUser(userId, code = CloseCodes.AUTH, reason = 'signed out') {
    return this.publish(null, { type: 'close', userId, code, reason });
  }

  close() {
    this.closed = true;
    for (const abort of this.inbound.values()) {
      abort.abort();
    }
    for (const id of [...this.outbound.keys()]) {
      this.settle(id)?.reject(
        new DesktopBridgeError(BridgeErrorCodes.DISCONNECTED, DISCONNECTED_MESSAGE),
      );
    }
    this.store.close?.();
  }
}

module.exports = { ClusterCoordinator };
