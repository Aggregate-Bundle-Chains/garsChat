const WebSocket = require('ws');
const {
  CloseCodes,
  BridgeErrorCodes,
  DesktopBridgeError,
  DISCONNECTED_MESSAGE,
} = require('./errors');

const PROTOCOL = 'gars-desktop-bridge.v1';
const MAX_LABEL = 64;
const MAX_UNKNOWN_RESPONSES = 16;

/** Strips C0 controls and DEL so a desktop-supplied label cannot forge log lines. */
const label = (value) =>
  typeof value === 'string'
    ? [...value]
        .filter((ch) => ch.charCodeAt(0) > 0x1f && ch.charCodeAt(0) !== 0x7f)
        .join('')
        .slice(0, MAX_LABEL)
    : null;

const isPlainObject = (value) =>
  value != null && typeof value === 'object' && !Array.isArray(value);

/**
 * One authenticated desktop WebSocket. Owns the pending-request table for its
 * generation; nothing survives a disconnect and nothing is replayed.
 */
class DesktopConnection {
  /**
   * @param {object} params
   * @param {import('ws').WebSocket} params.ws
   * @param {string} params.userId
   * @param {string | null} params.tenantId
   * @param {number} params.generation
   * @param {object} params.options
   * @param {(conn: DesktopConnection, code: number) => void} params.onClosed
   */
  constructor({ ws, userId, tenantId, generation, options, onClosed }) {
    this.ws = ws;
    this.userId = userId;
    this.tenantId = tenantId;
    this.generation = generation;
    this.connectedAt = new Date(options.now());
    this.app = null;
    this.version = null;
    this.alive = true;
    this.closed = false;
    this.options = options;
    this.onClosed = onClosed;
    this.nextId = 0;
    this.unknownResponses = 0;
    /** @type {Map<string, { resolve: Function, reject: Function, timer: NodeJS.Timeout, cleanup: Function }>} */
    this.pending = new Map();

    ws.on('pong', () => {
      this.alive = true;
    });
    ws.on('message', (data, isBinary) => this.handleMessage(data, isBinary));
    ws.on('close', (code) => this.finish(code));
    ws.on('error', () => {
      /* `close` follows; nothing sensitive is logged here. */
    });
  }

  get pendingCount() {
    return this.pending.size;
  }

  status() {
    return {
      connected: !this.closed,
      generation: this.generation,
      connectedAt: this.connectedAt.toISOString(),
      app: this.app,
      version: this.version,
    };
  }

  send(message) {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(JSON.stringify(message));
    return true;
  }

  /**
   * Sends one JSON-RPC request to the desktop and resolves with its `result`.
   * @param {'tools/list' | 'tools/call'} method
   * @param {object} params
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [opts]
   * @returns {Promise<unknown>}
   */
  request(method, params, { timeoutMs = this.options.callTimeoutMs, signal } = {}) {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(
        new DesktopBridgeError(BridgeErrorCodes.DISCONNECTED, DISCONNECTED_MESSAGE),
      );
    }
    if (signal?.aborted) {
      return Promise.reject(
        new DesktopBridgeError(BridgeErrorCodes.CANCELLED, 'The tool call was cancelled.'),
      );
    }
    if (this.pending.size >= this.options.maxPending) {
      return Promise.reject(
        new DesktopBridgeError(
          BridgeErrorCodes.BUSY,
          'The desktop has too many tool calls in progress. Try again shortly.',
        ),
      );
    }

    const id = `${this.generation}:${++this.nextId}`;
    const frame = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    if (Buffer.byteLength(frame, 'utf8') > this.options.maxPayloadBytes) {
      return Promise.reject(
        new DesktopBridgeError(
          BridgeErrorCodes.TOO_LARGE,
          'The tool call is too large to send to the desktop.',
        ),
      );
    }

    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (!this.pending.has(id)) {
          return;
        }
        this.settle(id);
        this.send({
          jsonrpc: '2.0',
          method: 'notifications/cancelled',
          params: { requestId: id, reason: 'cancelled' },
        });
        reject(new DesktopBridgeError(BridgeErrorCodes.CANCELLED, 'The tool call was cancelled.'));
      };
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) {
          return;
        }
        this.settle(id);
        this.send({
          jsonrpc: '2.0',
          method: 'notifications/cancelled',
          params: { requestId: id, reason: 'timeout' },
        });
        reject(
          new DesktopBridgeError(
            BridgeErrorCodes.TIMEOUT,
            'The desktop did not answer in time; result unknown, check the file before retrying.',
          ),
        );
      }, timeoutMs);
      timer.unref?.();
      signal?.addEventListener('abort', onAbort, { once: true });
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      this.pending.set(id, { resolve, reject, cleanup });
      this.ws.send(frame, (err) => {
        if (err && this.pending.has(id)) {
          this.settle(id);
          reject(new DesktopBridgeError(BridgeErrorCodes.DISCONNECTED, DISCONNECTED_MESSAGE));
        }
      });
    });
  }

  /** Removes a pending entry and returns it (or undefined). */
  settle(id) {
    const entry = this.pending.get(id);
    if (!entry) {
      return undefined;
    }
    this.pending.delete(id);
    entry.cleanup();
    return entry;
  }

  policyClose(reason) {
    this.close(CloseCodes.POLICY, reason);
  }

  handleMessage(data, isBinary) {
    this.alive = true;
    if (isBinary) {
      this.policyClose('binary frames are not allowed');
      return;
    }
    let message;
    try {
      message = JSON.parse(data.toString('utf8'));
    } catch {
      this.policyClose('invalid JSON');
      return;
    }
    if (!isPlainObject(message) || message.jsonrpc !== '2.0') {
      this.policyClose('expected one JSON-RPC 2.0 object per frame');
      return;
    }

    if (typeof message.method === 'string') {
      this.handleDesktopMessage(message);
      return;
    }

    const { id } = message;
    const hasResult = Object.prototype.hasOwnProperty.call(message, 'result');
    const hasError = Object.prototype.hasOwnProperty.call(message, 'error');
    if (typeof id !== 'string' || hasResult === hasError) {
      this.policyClose('malformed JSON-RPC response');
      return;
    }
    const entry = this.settle(id);
    if (!entry) {
      this.unknownResponses += 1;
      this.options.logger.warn(
        `[DesktopBridge] Dropped a response with an unknown or duplicate id (user=${this.userId} gen=${this.generation})`,
      );
      if (this.unknownResponses > MAX_UNKNOWN_RESPONSES) {
        this.policyClose('too many unknown response ids');
      }
      return;
    }
    if (hasError) {
      const error = isPlainObject(message.error) ? message.error : {};
      const text =
        typeof error.message === 'string' && error.message.length > 0
          ? error.message.slice(0, 500)
          : 'The desktop rejected the request.';
      const err = new DesktopBridgeError(BridgeErrorCodes.REMOTE_ERROR, text);
      err.rpcCode = typeof error.code === 'number' ? error.code : undefined;
      entry.reject(err);
      return;
    }
    entry.resolve(message.result);
  }

  handleDesktopMessage(message) {
    const isRequest = Object.prototype.hasOwnProperty.call(message, 'id');
    if (message.method === 'bridge/hello' && !isRequest) {
      const params = isPlainObject(message.params) ? message.params : {};
      if (params.protocol !== PROTOCOL) {
        this.policyClose('unsupported protocol');
        return;
      }
      this.app = label(params.app);
      this.version = label(params.version);
      this.options.logger.info(
        `[DesktopBridge] Desktop hello (user=${this.userId} gen=${this.generation} app=${this.app ?? '-'} version=${this.version ?? '-'})`,
      );
      this.options.hooks?.hello?.(this);
      return;
    }
    if (isRequest) {
      const id =
        typeof message.id === 'string' || typeof message.id === 'number' ? message.id : null;
      this.send({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: 'Method not found' },
      });
    }
    /* Unknown notifications are ignored. */
  }

  /** Rejects every pending request; never replays. */
  rejectPending() {
    for (const id of [...this.pending.keys()]) {
      const entry = this.settle(id);
      entry?.reject(new DesktopBridgeError(BridgeErrorCodes.DISCONNECTED, DISCONNECTED_MESSAGE));
    }
  }

  close(code, reason) {
    if (!this.closed) {
      this.closed = true;
      this.rejectPending();
      try {
        this.ws.close(code, reason);
      } catch {
        this.ws.terminate();
      }
      this.onClosed(this, code);
    }
  }

  terminate() {
    if (!this.closed) {
      this.closed = true;
      this.rejectPending();
      this.ws.terminate();
      this.onClosed(this, 1006);
    }
  }

  finish(code) {
    if (!this.closed) {
      this.closed = true;
      this.rejectPending();
      this.onClosed(this, code);
    }
  }
}

/**
 * @typedef {object} RegistryHooks
 * @property {(conn: DesktopConnection) => void} [accepted]
 * @property {(conn: DesktopConnection) => void} [hello]
 * @property {(conn: DesktopConnection, code: number) => void} [closed]
 * @property {(conns: DesktopConnection[]) => void} [beat] - Live connections after a heartbeat round
 */

/**
 * Per-process registry: at most one live desktop per user. A newer successful
 * connection replaces the older one, which is closed with 4001 "replaced".
 */
class ConnectionRegistry {
  /**
   * @param {object} options
   * @param {object} options.logger
   * @param {number} options.callTimeoutMs
   * @param {number} options.heartbeatMs
   * @param {number} options.maxPayloadBytes
   * @param {number} options.maxPending
   * @param {() => number} options.now
   * @param {RegistryHooks} [options.hooks] - Shared-state coordination (Redis mode only)
   */
  constructor(options) {
    this.options = options;
    this.generation = 0;
    /** @type {Map<string, DesktopConnection>} */
    this.connections = new Map();
    this.heartbeat = null;
  }

  startHeartbeat() {
    if (this.heartbeat || !this.options.heartbeatMs) {
      return;
    }
    this.heartbeat = setInterval(() => this.beat(), this.options.heartbeatMs);
    this.heartbeat.unref?.();
  }

  stopHeartbeat() {
    clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  /** One heartbeat round: terminate connections that missed the previous ping. */
  beat() {
    for (const conn of this.connections.values()) {
      if (!conn.alive) {
        this.options.logger.info(
          `[DesktopBridge] Desktop missed heartbeat, closing (user=${conn.userId} gen=${conn.generation})`,
        );
        conn.terminate();
        continue;
      }
      conn.alive = false;
      try {
        conn.ws.ping();
      } catch {
        conn.terminate();
      }
    }
    this.options.hooks?.beat?.([...this.connections.values()].filter((conn) => !conn.closed));
  }

  /**
   * Registers an authenticated socket as the user's only desktop.
   * @param {import('ws').WebSocket} ws
   * @param {{ userId: string, tenantId: string | null }} claims
   * @returns {DesktopConnection}
   */
  accept(ws, { userId, tenantId }) {
    const generation = ++this.generation;
    const conn = new DesktopConnection({
      ws,
      userId,
      tenantId,
      generation,
      options: this.options,
      onClosed: (closed, code) => this.onClosed(closed, code),
    });
    const previous = this.connections.get(userId);
    this.connections.set(userId, conn);
    if (previous) {
      previous.close(CloseCodes.REPLACED, 'replaced');
    }
    this.options.logger.info(
      `[DesktopBridge] Desktop connected (user=${userId} gen=${generation}${previous ? ` replaces gen=${previous.generation}` : ''})`,
    );
    conn.send({
      jsonrpc: '2.0',
      method: 'bridge/welcome',
      params: { protocol: PROTOCOL, generation },
    });
    this.options.hooks?.accepted?.(conn);
    return conn;
  }

  onClosed(conn, code) {
    if (this.connections.get(conn.userId) === conn) {
      this.connections.delete(conn.userId);
    }
    this.options.logger.info(
      `[DesktopBridge] Desktop disconnected (user=${conn.userId} gen=${conn.generation} code=${code})`,
    );
    this.options.hooks?.closed?.(conn, code);
  }

  /** @returns {DesktopConnection | undefined} */
  get(userId) {
    const conn = this.connections.get(userId);
    return conn && !conn.closed ? conn : undefined;
  }

  status(userId) {
    const conn = this.get(userId);
    if (!conn) {
      return { connected: false, generation: null, connectedAt: null, app: null, version: null };
    }
    return conn.status();
  }

  /** Closes a user's desktop, e.g. after logout or a revoked session. */
  disconnectUser(userId, code = CloseCodes.AUTH, reason = 'signed out') {
    const conn = this.connections.get(userId);
    if (conn) {
      conn.close(code, reason);
    }
  }

  closeAll(code = CloseCodes.SHUTDOWN, reason = 'server shutting down') {
    this.stopHeartbeat();
    for (const conn of [...this.connections.values()]) {
      conn.close(code, reason);
    }
  }
}

module.exports = { ConnectionRegistry, DesktopConnection, PROTOCOL };
