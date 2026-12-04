const mongoose = require('mongoose');
const { deleteAllUserSessions } = require('~/models');
const { Session } = require('~/db/models');
const { startBridgeServer, USER_A, USER_B } = require('~/test/services/desktopBridgeHarness');
const { getDesktopBridge } = require('..');
const { BridgeErrorCodes } = require('../errors');

describe('DesktopBridge session revocation', () => {
  const bridge = getDesktopBridge();
  let harness;
  let deleteMany;

  beforeEach(async () => {
    deleteMany = jest.spyOn(Session, 'deleteMany');
    harness = await startBridgeServer({ instance: bridge });
  });

  afterEach(async () => {
    deleteMany.mockRestore();
    await harness.stop();
  });

  it('disconnects only the affected user and revokes outstanding tickets even with no stored sessions', async () => {
    const result = { acknowledged: true, deletedCount: 0 };
    deleteMany.mockResolvedValue(result);
    const desktop = await harness.connectDesktop(USER_A, { onRequest: () => undefined });
    await harness.connectDesktop(USER_B);
    const { ticket: revokedTicket } = await harness.issueTicket(USER_A);
    const { ticket: otherTicket } = await harness.issueTicket(USER_B);
    const pending = bridge.registry
      .get(USER_A)
      .request('tools/call', { name: 'read_text_file' })
      .catch((error) => error);
    await desktop.waitFor((frame) => frame.method === 'tools/call');

    const currentSessionId = new mongoose.Types.ObjectId().toString();
    await expect(
      deleteAllUserSessions({ userId: USER_A }, { excludeCurrentSession: true, currentSessionId }),
    ).resolves.toBe(result);

    expect(deleteMany).toHaveBeenCalledWith({ user: USER_A, _id: { $ne: currentSessionId } });
    expect(bridge.registry.status(USER_A).connected).toBe(false);
    expect(bridge.registry.status(USER_B).connected).toBe(true);
    expect(bridge.tickets.redeem(revokedTicket)).toBeNull();
    expect(bridge.tickets.redeem(otherTicket)).toMatchObject({ userId: USER_B });
    expect(await desktop.closed).toEqual({ code: 4003, reason: 'signed out' });
    await expect(pending).resolves.toMatchObject({ code: BridgeErrorCodes.DISCONNECTED });
  });

  it('preserves a live connection when deleting sessions fails', async () => {
    deleteMany.mockRejectedValue(new Error('database unavailable'));
    await harness.connectDesktop(USER_A);

    await expect(deleteAllUserSessions(USER_A)).rejects.toMatchObject({
      code: 'DELETE_ALL_SESSIONS_FAILED',
    });

    expect(bridge.registry.status(USER_A).connected).toBe(true);
  });
});
