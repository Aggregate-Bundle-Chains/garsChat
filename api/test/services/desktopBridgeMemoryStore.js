const { EventEmitter } = require('events');

/**
 * In-process stand-in for the Redis `BridgeStore` (see DesktopBridge/redisStore.js).
 * Every bridge built from the same `shared` state sees the same keys and pub/sub bus,
 * so two `createDesktopBridge()` instances in one jest process behave like two API
 * replicas. Operations resolve asynchronously and pub/sub delivery is deferred, like
 * a network round trip. Set `shared.failing = true` to make every call reject.
 */
function createSharedState({ now = Date.now } = {}) {
  return { kv: new Map(), bus: new EventEmitter().setMaxListeners(0), failing: false, now };
}

function createMemoryBridgeStore(shared) {
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const op = async (fn) => {
    await tick();
    if (shared.failing) {
      throw Object.assign(new Error('redis down'), { name: 'ReplyError' });
    }
    return fn();
  };
  const read = (key) => {
    const entry = shared.kv.get(key);
    if (!entry) {
      return null;
    }
    if (entry.expiresAt <= shared.now()) {
      shared.kv.delete(key);
      return null;
    }
    return entry.value;
  };
  const write = (key, value, ttlMs) =>
    shared.kv.set(key, {
      value: JSON.parse(JSON.stringify(value)),
      expiresAt: shared.now() + ttlMs,
    });
  const owns = (key, instanceId, generation) => {
    const current = read(key);
    return (
      current != null && current.instanceId === instanceId && current.generation === generation
    );
  };
  const listeners = [];

  return {
    putTicket: (hash, claims, ttlMs) => op(() => void write(`ticket:${hash}`, claims, ttlMs)),
    takeTicket: (hash) =>
      op(() => {
        const value = read(`ticket:${hash}`);
        shared.kv.delete(`ticket:${hash}`);
        return value;
      }),
    getTicketEpoch: (userId) => op(() => read(`epoch:${userId}`) ?? 0),
    bumpTicketEpoch: (userId, ttlMs) =>
      op(() => void write(`epoch:${userId}`, (read(`epoch:${userId}`) ?? 0) + 1, ttlMs)),
    getOwner: (userId) => op(() => read(`owner:${userId}`)),
    swapOwner: (userId, record, ttlMs) =>
      op(() => {
        const previous = read(`owner:${userId}`);
        write(`owner:${userId}`, record, ttlMs);
        return previous;
      }),
    claimOwner: (userId, record, ttlMs) =>
      op(() => {
        if (read(`owner:${userId}`)) {
          return false;
        }
        write(`owner:${userId}`, record, ttlMs);
        return true;
      }),
    refreshOwner: (userId, record, ttlMs) =>
      op(() => {
        if (!owns(`owner:${userId}`, record.instanceId, record.generation)) {
          return false;
        }
        write(`owner:${userId}`, record, ttlMs);
        return true;
      }),
    releaseOwner: (userId, instanceId, generation) =>
      op(() => {
        if (!owns(`owner:${userId}`, instanceId, generation)) {
          return false;
        }
        shared.kv.delete(`owner:${userId}`);
        return true;
      }),
    publish: (instanceId, message) =>
      op(() => {
        const raw = JSON.stringify(message);
        setImmediate(() => shared.bus.emit(instanceId ?? 'broadcast', JSON.parse(raw)));
      }),
    subscribe: (instanceId, handler) =>
      op(() => {
        for (const channel of [instanceId, 'broadcast']) {
          shared.bus.on(channel, handler);
          listeners.push([channel, handler]);
        }
      }),
    close: () => {
      for (const [channel, handler] of listeners.splice(0)) {
        shared.bus.off(channel, handler);
      }
    },
  };
}

module.exports = { createSharedState, createMemoryBridgeStore };
