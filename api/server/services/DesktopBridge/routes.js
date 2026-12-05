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
 * @param {import('./tickets').TicketStore | import('./tickets').SharedTicketStore} params.tickets
 * @param {{ status: (userId: string) => object | Promise<object> }} params.locator - Local registry or cluster coordinator
 * @param {object} params.logger
 * @param {string} [params.basePath] - Deployment sub-path, prepended to the ticket's `wsPath`
 */
function createApiRouter({
  requireJwtAuth,
  ticketLimiter,
  tickets,
  locator,
  logger,
  basePath = '',
}) {
  const router = express.Router();
  const wsPath = `${basePath}${WS_PATH}`;
  const unavailable = (res, what, error) => {
    logger.warn(`[DesktopBridge] ${what} failed: shared bridge state unavailable`, {
      name: error?.name,
    });
    res.status(503).json({ error: 'Desktop bridge temporarily unavailable' });
  };

  router.post('/ticket', requireJwtAuth, ticketLimiter, async (req, res) => {
    const userId = authenticatedUserId(req.user);
    if (!userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const tenantId = req.user.tenantId != null ? String(req.user.tenantId) : null;
    let issued;
    try {
      issued = await tickets.issue({ userId, tenantId });
    } catch (error) {
      unavailable(res, 'Ticket issue', error);
      return;
    }
    res.set('Cache-Control', 'no-store');
    res.json({ ticket: issued.ticket, wsPath, expiresIn: issued.expiresIn });
  });

  router.get('/status', requireJwtAuth, async (req, res) => {
    const userId = authenticatedUserId(req.user);
    if (!userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    let status;
    try {
      status = await locator.status(userId);
    } catch (error) {
      unavailable(res, 'Status', error);
      return;
    }
    res.set('Cache-Control', 'no-store');
    res.json(status);
  });

  router.get('/ws', (_req, res) => {
    res.status(426).set('Upgrade', 'websocket').json({ error: 'WebSocket upgrade required' });
  });

  return router;
}

module.exports = { createApiRouter };
