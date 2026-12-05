const http = require('http');
const { WebSocketServer } = require('ws');
const { PROTOCOL } = require('./registry');

const WS_PATH = '/api/desktop-bridge/ws';
const TICKET_PROTOCOL_PREFIX = 'ticket.';

const originOf = (value) => {
  if (!value) {
    return null;
  }
  try {
    return new URL(value).origin.toLowerCase();
  } catch {
    return null;
  }
};

/** Origins a browser may present: the deployment's own client and server URLs. */
const defaultAllowedOrigins = () =>
  [process.env.DOMAIN_CLIENT, process.env.DOMAIN_SERVER].map(originOf).filter(Boolean);

const rejectUpgrade = (socket, status, message) => {
  if (socket.destroyed) {
    return;
  }
  const body = JSON.stringify({ error: message });
  const headers = [
    `HTTP/1.1 ${status} ${http.STATUS_CODES[status]}`,
    'Connection: close',
    'Content-Type: application/json',
    `Content-Length: ${Buffer.byteLength(body)}`,
  ];
  if (status === 401) {
    headers.push('WWW-Authenticate: Bearer realm="gars-desktop-bridge"');
  }
  socket.end(`${headers.join('\r\n')}\r\n\r\n${body}`);
};

const parseProtocols = (header) =>
  typeof header === 'string'
    ? header
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean)
    : [];

/**
 * Reads the ticket from `Authorization: Bearer <ticket>` or from the
 * `ticket.<ticket>` subprotocol. Returns `{ error }` when the request is malformed.
 */
const extractTicket = (req) => {
  const protocols = parseProtocols(req.headers['sec-websocket-protocol']);
  if (protocols.length > 0 && !protocols.includes(PROTOCOL)) {
    return { error: [400, `Sec-WebSocket-Protocol must include ${PROTOCOL}`] };
  }
  const fromProtocol = protocols
    .filter((p) => p.startsWith(TICKET_PROTOCOL_PREFIX))
    .map((p) => p.slice(TICKET_PROTOCOL_PREFIX.length));

  const auth = req.headersDistinct?.authorization ?? [];
  if (auth.length > 1 || fromProtocol.length > 1) {
    return { error: [401, 'Unauthorized'] };
  }
  const match = auth.length === 1 ? /^Bearer\s+(\S+)\s*$/i.exec(auth[0]) : null;
  if (auth.length === 1 && !match) {
    return { error: [401, 'Unauthorized'] };
  }
  const fromHeader = match?.[1];
  if (fromHeader && fromProtocol[0] && fromHeader !== fromProtocol[0]) {
    return { error: [401, 'Unauthorized'] };
  }
  const ticket = fromHeader ?? fromProtocol[0];
  return ticket ? { ticket } : { error: [401, 'Unauthorized'] };
};

/**
 * Builds the HTTP `upgrade` listener for `GET /api/desktop-bridge/ws`.
 * Checks, in order: path → Origin (403) → subprotocol/ticket shape (400/401) →
 * single-use ticket redemption (401). Tickets are never logged.
 *
 * @param {object} params
 * @param {import('./tickets').TicketStore} params.tickets
 * @param {import('./registry').ConnectionRegistry} params.registry
 * @param {object} params.logger
 * @param {number} params.maxPayloadBytes
 * @param {() => string[]} [params.allowedOrigins]
 */
function createUpgradeHandler({
  tickets,
  registry,
  logger,
  maxPayloadBytes,
  allowedOrigins = defaultAllowedOrigins,
}) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: maxPayloadBytes,
    perMessageDeflate: false,
    handleProtocols: (protocols) => (protocols.has(PROTOCOL) ? PROTOCOL : false),
  });

  /**
   * @param {import('http').IncomingMessage} req
   * @param {import('stream').Duplex} socket
   * @param {Buffer} head
   * @returns {boolean} whether this handler owned the request
   */
  const handleUpgrade = (req, socket, head) => {
    const pathname = (req.url ?? '').split('?')[0];
    if (pathname !== WS_PATH) {
      return false;
    }
    socket.on('error', () => {
      /* Peer resets during the handshake are not actionable. */
    });

    const origins = req.headersDistinct?.origin ?? [];
    if (origins.length > 1) {
      rejectUpgrade(socket, 403, 'Forbidden: invalid Origin');
      return true;
    }
    if (origins.length === 1) {
      const origin = originOf(origins[0]);
      if (!origin || !allowedOrigins().includes(origin)) {
        logger.warn('[DesktopBridge] Rejected WebSocket upgrade from a foreign Origin');
        rejectUpgrade(socket, 403, 'Forbidden: invalid Origin');
        return true;
      }
    }

    const { ticket, error } = extractTicket(req);
    if (error) {
      rejectUpgrade(socket, error[0], error[1]);
      return true;
    }
    const claims = tickets.redeem(ticket);
    if (!claims) {
      logger.warn('[DesktopBridge] Rejected WebSocket upgrade: invalid, expired or reused ticket');
      rejectUpgrade(socket, 401, 'Unauthorized');
      return true;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      registry.accept(ws, claims);
    });
    return true;
  };

  return { wss, handleUpgrade };
}

module.exports = { createUpgradeHandler, extractTicket, WS_PATH, TICKET_PROTOCOL_PREFIX };
