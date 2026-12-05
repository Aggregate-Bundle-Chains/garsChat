const { spawnSync } = require('child_process');
const Redis = require('ioredis');
const { createRedisBridgeStore, KEYS } = require('~/server/services/DesktopBridge/redisStore');
const { silentLogger } = require('./desktopBridgeHarness');

const uri = process.env.DESKTOP_BRIDGE_TEST_REDIS_URI;
const prefix =
  process.env.DESKTOP_BRIDGE_TEST_REDIS_PREFIX || `desktop-bridge-test-${process.pid}::`;

// Jest must choose describe.skip at collection time. Probe only an explicitly configured host.
function isReachable() {
  if (!uri) {
    return false;
  }
  const url = URL.canParse(uri) ? new URL(uri) : null;
  if (!url?.hostname || !['redis:', 'rediss:'].includes(url.protocol)) {
    throw new Error('DESKTOP_BRIDGE_TEST_REDIS_URI must be a redis:// or rediss:// URL');
  }
  const { hostname, port } = url;
  const probe = `
    const socket = require('net').connect(+process.argv[2], process.argv[1], () => process.exit(0));
    socket.setTimeout(1500, () => process.exit(1));
    socket.on('error', () => process.exit(1));
  `;
  return (
    spawnSync(process.execPath, ['-e', probe, hostname.replace(/^\[|\]$/g, ''), port || '6379'], {
      timeout: 2500,
      stdio: 'ignore',
    }).status === 0
  );
}

const describeRealRedis = isReachable() ? describe : describe.skip;

function redisClient(keyPrefix) {
  return new Redis(uri, {
    lazyConnect: true,
    connectTimeout: 3000,
    commandTimeout: 4000,
    retryStrategy: () => null,
    keyPrefix,
  });
}

async function openRedisBridgeStore() {
  const client = redisClient(prefix);
  const subscriber = client.duplicate();
  const store = createRedisBridgeStore({
    client,
    subscriber,
    channelPrefix: prefix,
    logger: silentLogger(),
  });
  const close = () => {
    store.close();
    client.disconnect();
  };
  try {
    await Promise.all([client.connect(), subscriber.connect()]);
    return { store, close, removeOwner: (userId) => client.del(KEYS.owner(userId)) };
  } catch (error) {
    close();
    throw error;
  }
}

async function cleanupRedisKeys() {
  // Use full key names for SCAN and UNLINK. Escape Redis glob characters in the literal prefix.
  const client = redisClient('');
  const pattern = `${prefix.replace(/[\\*?[\]]/g, '\\$&')}*`;
  try {
    await client.connect();
    let cursor = '0';
    do {
      const [next, keys] = await client.scan(cursor, 'MATCH', pattern, 'COUNT', 20);
      cursor = next;
      const matches = keys.filter((key) => key.startsWith(prefix));
      if (matches.length > 0) {
        await client.unlink(...matches);
      }
    } while (cursor !== '0');
  } finally {
    client.disconnect();
  }
}

module.exports = { describeRealRedis, openRedisBridgeStore, cleanupRedisKeys };
