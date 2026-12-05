const express = require('express');
const { WS_PATH } = require('./upgrade');

const authenticatedUserId = (user) => user?.id?.toString?.() ?? user?._id?.toString?.() ?? null;

/**
 * Session-authenticated routes:
 * - `POST /ticket` issues a 60 s single-use WebSocket ticket for the caller.
 * - `GET /status` reports the caller's own desktop connection.
 * - `GET /ws` without an upgrade answers 426.
 *
 * @param {object} params
 * @param {import('express').RequestHandler} params.requireJwtAuth
 * @param {import('express').RequestHandler} params.ticketLimiter
 * @param {import('./tickets').TicketStore} params.tickets
 * @param {import('./registry').ConnectionRegistry} params.registry
 */
function createApiRouter({ requireJwtAuth, ticketLimiter, tickets, registry }) {
  const router = express.Router();

  router.post('/ticket', requireJwtAuth, ticketLimiter, (req, res) => {
    const userId = authenticatedUserId(req.user);
    if (!userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const tenantId = req.user.tenantId != null ? String(req.user.tenantId) : null;
    const { ticket, expiresIn } = tickets.issue({ userId, tenantId });
    res.set('Cache-Control', 'no-store');
    res.json({ ticket, wsPath: WS_PATH, expiresIn });
  });

  router.get('/status', requireJwtAuth, (req, res) => {
    const userId = authenticatedUserId(req.user);
    if (!userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    res.set('Cache-Control', 'no-store');
    res.json(registry.status(userId));
  });

  router.get('/ws', (_req, res) => {
    res.status(426).set('Upgrade', 'websocket').json({ error: 'WebSocket upgrade required' });
  });

  return router;
}

module.exports = { createApiRouter };
