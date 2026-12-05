const { EventEmitter } = require('events');
const { createRedisBridgeStore, KEYS } = require('../redisStore');
const { silentLogger } = require('~/test/services/desktopBridgeHarness');

const USER = 'aaaaaaaaaaaaaaaaaaaaaaaa';

describe('createRedisBridgeStore command mapping', () => {
  const makeClient = () => ({
    set: jest.fn().mockResolvedValue('OK'),
    get: jest.fn().mockResolvedValue(null),
    eval: jest.fn().mockResolvedValue(null),
    incr: jest.fn().mockResolvedValue(1),
    pexpire: jest.fn().mockResolvedValue(1),
    publish: jest.fn().mockResolvedValue(1),
  });

  it('hash-tags per-user keys so Cluster scripts stay in one slot', () => {
    expect(KEYS.owner(USER)).toBe(`desktop-bridge:{${USER}}:owner`);
    expect(KEYS.epoch(USER)).toBe(`desktop-bridge:{${USER}}:ticket-epoch`);
  });

  it('stores tickets with a TTL and takes them atomically', async () => {
    const client = makeClient();
    const store = createRedisBridgeStore({
      client,
      subscriber: new EventEmitter(),
      channelPrefix: 'p::',
      logger: silentLogger(),
    });
    await store.putTicket('h', { userId: USER, epoch: 0 }, 60_000);
    expect(client.set).toHaveBeenCalledWith(
      'desktop-bridge:ticket:h',
      JSON.stringify({ userId: USER, epoch: 0 }),
      'PX',
      60_000,
    );
    client.eval.mockResolvedValueOnce(JSON.stringify({ userId: USER }));
    await expect(store.takeTicket('h')).resolves.toEqual({ userId: USER });
    expect(client.eval.mock.calls[0].slice(1)).toEqual([1, 'desktop-bridge:ticket:h']);
  });

  it('publishes on prefixed channels and ignores foreign channels', async () => {
    const client = makeClient();
    const subscriber = Object.assign(new EventEmitter(), {
      subscribe: jest.fn().mockResolvedValue(2),
      disconnect: jest.fn(),
    });
    const store = createRedisBridgeStore({
      client,
      subscriber,
      channelPrefix: 'p::',
      logger: silentLogger(),
    });
    const handler = jest.fn();
    await store.subscribe('me', handler);
    expect(subscriber.subscribe).toHaveBeenCalledWith(
      'p::desktop-bridge:instance:me',
      'p::desktop-bridge:broadcast',
    );
    await store.publish(null, { type: 'close' });
    await store.publish('other', { type: 'rpc' });
    expect(client.publish.mock.calls.map((c) => c[0])).toEqual([
      'p::desktop-bridge:broadcast',
      'p::desktop-bridge:instance:other',
    ]);
    subscriber.emit('message', 'p::desktop-bridge:instance:other', '{"type":"x"}');
    subscriber.emit('message', 'p::desktop-bridge:broadcast', 'not json');
    subscriber.emit('message', 'p::desktop-bridge:instance:me', '{"type":"rpc"}');
    expect(handler.mock.calls).toEqual([[{ type: 'rpc' }]]);
    store.close();
    expect(subscriber.disconnect).toHaveBeenCalled();
  });
});

function redisIsListening(uri) {
  try {
    require('child_process').execFileSync(
      process.execPath,
      [
        '-e',
        `const s=require('net').connect(${Number(uri.port || 6379)},${JSON.stringify(uri.hostname)},()=>{s.end();process.exit(0)});s.setTimeout(300,()=>process.exit(1));s.on('error',()=>process.exit(1));`,
      ],
      { timeout: 1000, stdio: 'ignore' },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs the Lua scripts against a real Redis only when one already listens on
 * DESKTOP_BRIDGE_TEST_REDIS_URI (default redis://127.0.0.1:6379); otherwise skipped.
 */
const redisUri = new URL(process.env.DESKTOP_BRIDGE_TEST_REDIS_URI ?? 'redis://127.0.0.1:6379');
const describeRealRedis = redisIsListening(redisUri) ? describe : describe.skip;

describeRealRedis('createRedisBridgeStore against a real Redis (skipped when absent)', () => {
  const uri = redisUri;
  let client;
  let subscriber;
  let store;

  beforeAll(async () => {
    const IoRedis = require('ioredis');
    const prefix = `desktop-bridge-test-${process.pid}::`;
    client = new IoRedis(uri.toString(), { keyPrefix: prefix, lazyConnect: false });
    subscriber = client.duplicate();
    store = createRedisBridgeStore({
      client,
      subscriber,
      channelPrefix: prefix,
      logger: silentLogger(),
    });
  });

  afterAll(async () => {
    store?.close();
    await client?.quit();
  });

  const record = (instanceId, generation) => ({
    instanceId,
    generation,
    connectedAt: new Date().toISOString(),
    app: null,
    version: null,
  });

  it('swaps, refreshes and releases the owner only for the matching generation', async () => {
    const user = `u${Date.now()}`;
    expect(await store.swapOwner(user, record('a', 1), 5_000)).toBeNull();
    expect(await store.swapOwner(user, record('b', 1), 5_000)).toMatchObject({ instanceId: 'a' });
    expect(await store.refreshOwner(user, record('a', 1), 5_000)).toBe(false);
    expect(await store.refreshOwner(user, { ...record('b', 1), version: '2' }, 5_000)).toBe(true);
    expect(await store.getOwner(user)).toMatchObject({ instanceId: 'b', version: '2' });
    expect(await store.claimOwner(user, record('c', 1), 5_000)).toBe(false);
    expect(await store.releaseOwner(user, 'a', 1)).toBe(false);
    expect(await store.releaseOwner(user, 'b', 1)).toBe(true);
    expect(await store.getOwner(user)).toBeNull();
  });

  it('takes a ticket once and bumps the epoch', async () => {
    const user = `u${Date.now()}`;
    await store.putTicket(`h-${user}`, { userId: user, epoch: 0 }, 5_000);
    expect(await store.takeTicket(`h-${user}`)).toMatchObject({ userId: user });
    expect(await store.takeTicket(`h-${user}`)).toBeNull();
    expect(await store.getTicketEpoch(user)).toBe(0);
    await store.bumpTicketEpoch(user, 5_000);
    expect(await store.getTicketEpoch(user)).toBe(1);
  });
});
