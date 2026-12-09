/**
 * Shared state for running the desktop bridge on several API instances (USE_REDIS).
 *
 * Keys go through the shared ioredis client, which already applies
 * `REDIS_KEY_PREFIX::`. Per-user keys carry a `{userId}` hash tag so multi-key
 * scripts stay in one Cluster slot. ioredis never prefixes pub/sub channels, so the
 * channel names below add the deployment prefix themselves.
 *
 * @typedef {object} OwnerRecord
 * @property {string} instanceId
 * @property {number} generation
 * @property {string} connectedAt
 * @property {string | null} app
 * @property {string | null} version
 *
 * @typedef {object} BridgeStore
 * @property {(hash: string, claims: object, ttlMs: number) => Promise<void>} putTicket
 * @property {(hash: string) => Promise<object | null>} takeTicket - Atomic read-and-delete
 * @property {(userId: string) => Promise<number>} getTicketEpoch
 * @property {(userId: string, ttlMs: number) => Promise<void>} bumpTicketEpoch
 * @property {(userId: string) => Promise<OwnerRecord | null>} getOwner
 * @property {(userId: string, record: OwnerRecord, ttlMs: number) => Promise<OwnerRecord | null>} swapOwner
 *   - Writes the record and returns the one it replaced
 * @property {(userId: string, record: OwnerRecord, ttlMs: number) => Promise<boolean>} claimOwner
 *   - Writes the record only when there is none
 * @property {(userId: string, record: OwnerRecord, ttlMs: number) => Promise<boolean>} refreshOwner
 *   - Rewrites the record and its TTL only while the same instance and generation own it
 * @property {(userId: string, instanceId: string, generation: number) => Promise<boolean>} releaseOwner
 *   - Deletes the record only while the same instance and generation own it
 * @property {(instanceId: string | null, message: object) => Promise<void>} publish
 *   - `null` broadcasts to every instance
 * @property {(instanceId: string, handler: (message: object) => void) => Promise<void>} subscribe
 * @property {() => void} close
 */

const KEYS = {
  ticket: (hash) => `desktop-bridge:ticket:${hash}`,
  epoch: (userId) => `desktop-bridge:{${userId}}:ticket-epoch`,
  owner: (userId) => `desktop-bridge:{${userId}}:owner`,
};

const TAKE_LUA =
  "local v = redis.call('GET', KEYS[1]) if v then redis.call('DEL', KEYS[1]) end return v";

const SWAP_LUA =
  "local v = redis.call('GET', KEYS[1]) redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2]) return v";

/** Shared guard: the stored record still names ARGV[1] (instance) and ARGV[2] (generation). */
const OWNED_BY =
  "local cur = redis.call('GET', KEYS[1]) if not cur then return 0 end " +
  'local ok, rec = pcall(cjson.decode, cur) ' +
  "if not ok or type(rec) ~= 'table' or rec.instanceId ~= ARGV[1] " +
  'or tostring(rec.generation) ~= ARGV[2] then return 0 end ';

const REFRESH_LUA = `${OWNED_BY}redis.call('SET', KEYS[1], ARGV[3], 'PX', ARGV[4]) return 1`;
const RELEASE_LUA = `${OWNED_BY}redis.call('DEL', KEYS[1]) return 1`;

const parse = (value) => {
  if (typeof value !== 'string') {
    return null;
  }
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

/**
 * @param {object} params
 * @param {import('ioredis').Redis | import('ioredis').Cluster} params.client - Shared command client
 * @param {import('ioredis').Redis | import('ioredis').Cluster} params.subscriber - Dedicated subscriber
 * @param {string} params.channelPrefix - Deployment prefix for channel names, e.g. `prod::`
 * @param {object} params.logger
 * @returns {BridgeStore}
 */
function createRedisBridgeStore({ client, subscriber, channelPrefix, logger }) {
  const channel = (instanceId) =>
    `${channelPrefix}desktop-bridge:${instanceId ? `instance:${instanceId}` : 'broadcast'}`;

  return {
    async putTicket(hash, claims, ttlMs) {
      await client.set(KEYS.ticket(hash), JSON.stringify(claims), 'PX', ttlMs);
    },
    async takeTicket(hash) {
      return parse(await client.eval(TAKE_LUA, 1, KEYS.ticket(hash)));
    },
    async getTicketEpoch(userId) {
      const value = Number.parseInt((await client.get(KEYS.epoch(userId))) ?? '0', 10);
      return Number.isSafeInteger(value) ? value : 0;
    },
    async bumpTicketEpoch(userId, ttlMs) {
      const key = KEYS.epoch(userId);
      await client.incr(key);
      await client.pexpire(key, ttlMs);
    },
    async getOwner(userId) {
      return parse(await client.get(KEYS.owner(userId)));
    },
    async swapOwner(userId, record, ttlMs) {
      return parse(
        await client.eval(SWAP_LUA, 1, KEYS.owner(userId), JSON.stringify(record), ttlMs),
      );
    },
    async claimOwner(userId, record, ttlMs) {
      return (
        (await client.set(KEYS.owner(userId), JSON.stringify(record), 'PX', ttlMs, 'NX')) === 'OK'
      );
    },
    async refreshOwner(userId, record, ttlMs) {
      const args = [record.instanceId, String(record.generation), JSON.stringify(record), ttlMs];
      return (await client.eval(REFRESH_LUA, 1, KEYS.owner(userId), ...args)) === 1;
    },
    async releaseOwner(userId, instanceId, generation) {
      const args = [instanceId, String(generation)];
      return (await client.eval(RELEASE_LUA, 1, KEYS.owner(userId), ...args)) === 1;
    },
    async publish(instanceId, message) {
      await client.publish(channel(instanceId), JSON.stringify(message));
    },
    async subscribe(instanceId, handler) {
      const own = channel(instanceId);
      const broadcast = channel(null);
      subscriber.on('message', (name, raw) => {
        if (name !== own && name !== broadcast) {
          return;
        }
        const message = parse(raw);
        if (message && typeof message === 'object') {
          handler(message);
        }
      });
      await subscriber.subscribe(own, broadcast);
    },
    close() {
      try {
        subscriber.disconnect();
      } catch (error) {
        logger.warn('[DesktopBridge] Redis subscriber did not close cleanly', {
          name: error?.name,
        });
      }
    },
  };
}

module.exports = { createRedisBridgeStore, KEYS };
