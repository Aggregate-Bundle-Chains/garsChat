const crypto = require('crypto');

const TICKET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const hashTicket = (ticket) => crypto.createHash('sha256').update(ticket).digest('hex');

/**
 * Short-lived, single-use tickets that let a desktop open the bridge WebSocket.
 * Only a SHA-256 digest of each ticket is kept, so a heap dump or log of the map
 * cannot be replayed. State is per process (see DESKTOP-BRIDGE.md, multi-instance).
 */
class TicketStore {
  /**
   * @param {object} [options]
   * @param {number} [options.ttlMs=60000]
   * @param {number} [options.maxPerUser=5] - Outstanding (unredeemed) tickets per user
   * @param {number} [options.maxOutstanding=10000] - Outstanding tickets per process
   * @param {() => number} [options.now]
   */
  constructor({ ttlMs = 60_000, maxPerUser = 5, maxOutstanding = 10_000, now = Date.now } = {}) {
    this.ttlMs = ttlMs;
    this.maxPerUser = maxPerUser;
    this.maxOutstanding = maxOutstanding;
    this.now = now;
    /** @type {Map<string, { userId: string, tenantId: string | null, issuedAt: number, expiresAt: number }>} */
    this.tickets = new Map();
  }

  sweep() {
    const now = this.now();
    for (const [key, entry] of this.tickets) {
      if (entry.expiresAt <= now) {
        this.tickets.delete(key);
      }
    }
  }

  /**
   * @param {{ userId: string, tenantId?: string | null }} claims
   * @returns {{ ticket: string, expiresIn: number }}
   */
  issue({ userId, tenantId = null }) {
    if (typeof userId !== 'string' || userId.length === 0) {
      throw new TypeError('TicketStore.issue requires a userId');
    }
    this.sweep();

    const own = [...this.tickets.entries()]
      .filter(([, entry]) => entry.userId === userId)
      .sort((a, b) => a[1].issuedAt - b[1].issuedAt);
    for (let i = 0; i <= own.length - this.maxPerUser; i++) {
      this.tickets.delete(own[i][0]);
    }
    if (this.tickets.size >= this.maxOutstanding) {
      const oldest = this.tickets.keys().next().value;
      this.tickets.delete(oldest);
    }

    const ticket = crypto.randomBytes(32).toString('base64url');
    const issuedAt = this.now();
    this.tickets.set(hashTicket(ticket), {
      userId,
      tenantId: tenantId ?? null,
      issuedAt,
      expiresAt: issuedAt + this.ttlMs,
    });
    return { ticket, expiresIn: Math.floor(this.ttlMs / 1000) };
  }

  /**
   * Consumes a ticket. Returns its claims once; `null` for unknown, malformed,
   * expired or already-redeemed tickets.
   * @param {unknown} ticket
   * @returns {{ userId: string, tenantId: string | null, issuedAt: number } | null}
   */
  redeem(ticket) {
    if (typeof ticket !== 'string' || !TICKET_PATTERN.test(ticket)) {
      return null;
    }
    const key = hashTicket(ticket);
    const entry = this.tickets.get(key);
    if (!entry) {
      return null;
    }
    this.tickets.delete(key);
    if (entry.expiresAt <= this.now()) {
      return null;
    }
    return { userId: entry.userId, tenantId: entry.tenantId, issuedAt: entry.issuedAt };
  }

  /** Invalidates the user's unredeemed tickets when their desktop session ends. */
  revokeUser(userId) {
    for (const [key, entry] of this.tickets) {
      if (entry.userId === userId) {
        this.tickets.delete(key);
      }
    }
  }

  get size() {
    return this.tickets.size;
  }
}

module.exports = { TicketStore, TICKET_PATTERN };
