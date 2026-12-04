const { TicketStore } = require('../tickets');

describe('DesktopBridge TicketStore', () => {
  let clock;
  let store;

  beforeEach(() => {
    clock = 1_000_000;
    store = new TicketStore({ ttlMs: 60_000, maxPerUser: 3, now: () => clock });
  });

  it('issues a random base64url ticket that expires in 60 s', () => {
    const a = store.issue({ userId: 'u1', tenantId: 't1' });
    const b = store.issue({ userId: 'u1' });
    expect(a.ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.ticket).not.toBe(b.ticket);
    expect(a.expiresIn).toBe(60);
  });

  it('redeems once with the bound user, tenant and issue time', () => {
    const { ticket } = store.issue({ userId: 'u1', tenantId: 't1' });
    expect(store.redeem(ticket)).toEqual({ userId: 'u1', tenantId: 't1', issuedAt: 1_000_000 });
    expect(store.redeem(ticket)).toBeNull();
  });

  it('rejects an expired ticket', () => {
    const { ticket } = store.issue({ userId: 'u1' });
    clock += 60_000;
    expect(store.redeem(ticket)).toBeNull();
  });

  it('accepts a ticket just before expiry', () => {
    const { ticket } = store.issue({ userId: 'u1' });
    clock += 59_999;
    expect(store.redeem(ticket)?.userId).toBe('u1');
  });

  it('rejects unknown, malformed and non-string tickets', () => {
    store.issue({ userId: 'u1' });
    expect(store.redeem('A'.repeat(43))).toBeNull();
    expect(store.redeem('short')).toBeNull();
    expect(store.redeem(`${'A'.repeat(42)}!`)).toBeNull();
    expect(store.redeem(undefined)).toBeNull();
    expect(store.redeem({ ticket: 'x' })).toBeNull();
  });

  it('does not keep plaintext tickets', () => {
    const { ticket } = store.issue({ userId: 'u1' });
    expect([...store.tickets.keys()]).not.toContain(ticket);
  });

  it('caps outstanding tickets per user, dropping the oldest', () => {
    const first = store.issue({ userId: 'u1' });
    clock += 1;
    store.issue({ userId: 'u1' });
    clock += 1;
    store.issue({ userId: 'u1' });
    clock += 1;
    const last = store.issue({ userId: 'u1' });
    const other = store.issue({ userId: 'u2' });
    expect(store.redeem(first.ticket)).toBeNull();
    expect(store.redeem(last.ticket)?.userId).toBe('u1');
    expect(store.redeem(other.ticket)?.userId).toBe('u2');
  });

  it('sweeps expired tickets when issuing', () => {
    store.issue({ userId: 'u1' });
    store.issue({ userId: 'u2' });
    clock += 60_000;
    store.issue({ userId: 'u3' });
    expect(store.size).toBe(1);
  });

  it('requires a user id', () => {
    expect(() => store.issue({ userId: '' })).toThrow(TypeError);
  });
});
