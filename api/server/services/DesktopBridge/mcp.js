const crypto = require('crypto');
const express = require('express');
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const {
  StreamableHTTPServerTransport,
} = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} = require('@modelcontextprotocol/sdk/types.js');
const { DesktopBridgeError, NOT_CONNECTED_MESSAGE } = require('./errors');
const staticCatalog = require('./tools.schema.json');

const SERVER_NAME = 'gars-local-fs';
const USER_HEADER = 'x-gars-user-id';
const USER_ID_PATTERN = /^[a-f0-9]{24}$/i;
const MIN_SECRET_LENGTH = 16;
const LIST_TIMEOUT_MS = 15_000;

const INSTRUCTIONS =
  "Files on the user's own computer, limited to folders granted in the gars bot desktop app. " +
  'Call list_allowed_directories first. Use read_document for Word, Excel, PowerPoint and PDF files, ' +
  'write_document to create .docx/.xlsx/.pptx files. Every write_file, edit_file, write_document, ' +
  'create_directory, move_file and move_to_trash call needs the user to approve it on the desktop; ' +
  'a denial or timeout is final, do not retry automatically.';

const digest = (value) => crypto.createHash('sha256').update(value, 'utf8').digest();

/** Constant-time comparison of two secrets of any length. */
const secretsEqual = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));

const toolError = (text) => ({ content: [{ type: 'text', text }], isError: true });

const isToolList = (value) =>
  value != null &&
  Array.isArray(value.tools) &&
  value.tools.every(
    (tool) =>
      tool != null &&
      typeof tool.name === 'string' &&
      tool.inputSchema != null &&
      tool.inputSchema.type === 'object',
  );

const isCallResult = (value) =>
  value != null && typeof value === 'object' && Array.isArray(value.content);

/**
 * Builds the MCP server for one HTTP request, bound to the user named by the
 * trusted `X-Gars-User-Id` header. Tool calls only ever reach that user's desktop.
 */
function buildServer({ locator, userId, logger, signal, serverVersion }) {
  const server = new Server(
    { name: SERVER_NAME, version: serverVersion },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    let conn;
    try {
      conn = await locator.lookup(userId);
    } catch (error) {
      logger.warn(
        `[DesktopBridge] tools/list lookup failed (${error?.code ?? 'error'}); serving the static catalogue (user=${userId})`,
      );
      return { tools: staticCatalog.tools };
    }
    if (!conn) {
      return { tools: staticCatalog.tools };
    }
    try {
      const result = await conn.request('tools/list', {}, { timeoutMs: LIST_TIMEOUT_MS, signal });
      if (isToolList(result)) {
        return { tools: result.tools };
      }
      logger.warn(
        `[DesktopBridge] Desktop returned an invalid tools/list result; serving the static catalogue (user=${userId})`,
      );
    } catch (error) {
      logger.warn(
        `[DesktopBridge] tools/list forwarding failed (${error?.code ?? 'error'}); serving the static catalogue (user=${userId})`,
      );
    }
    return { tools: staticCatalog.tools };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    let conn;
    try {
      conn = await locator.lookup(userId);
    } catch (error) {
      if (error instanceof DesktopBridgeError) {
        logger.warn(`[DesktopBridge] tools/call lookup failed with ${error.code} (user=${userId})`);
        return toolError(error.message);
      }
      throw error;
    }
    if (!conn) {
      return toolError(NOT_CONNECTED_MESSAGE);
    }
    const { name, arguments: args = {} } = request.params;
    try {
      const result = await conn.request(
        'tools/call',
        { name, arguments: args },
        { signal: AbortSignal.any([signal, extra.signal]) },
      );
      if (!isCallResult(result)) {
        return toolError('The desktop returned an invalid tool result.');
      }
      const reply = { content: result.content, isError: result.isError === true };
      if (result.structuredContent != null && typeof result.structuredContent === 'object') {
        reply.structuredContent = result.structuredContent;
      }
      return reply;
    } catch (error) {
      if (error instanceof DesktopBridgeError) {
        logger.info(
          `[DesktopBridge] tools/call ${name} failed with ${error.code} (user=${userId} gen=${conn.generation})`,
        );
        return toolError(error.message);
      }
      throw error;
    }
  });

  return server;
}

/**
 * `POST /api/desktop-bridge/mcp`: stateless streamable-HTTP MCP server consumed
 * by LibreChat's own MCP client. Authenticated by the backend-only shared secret
 * plus the `X-Gars-User-Id` header that LibreChat fills per user.
 *
 * Mounted before the app-wide JSON parser so the body limit here applies and
 * unauthenticated bodies are never parsed.
 *
 * @param {object} params
 * @param {{ lookup: (userId: string) => unknown }} params.locator - Local registry or cluster
 *   coordinator; resolves the user's desktop connection (or a forwarding handle)
 * @param {object} params.logger
 * @param {() => string | undefined} [params.getSecret]
 * @param {number} params.maxBodyBytes
 * @param {string} [params.serverVersion]
 */
function createMcpRouter({
  locator,
  logger,
  maxBodyBytes,
  getSecret = () => process.env.GARS_DESKTOP_MCP_TOKEN,
  serverVersion = '1.0.0',
}) {
  const router = express.Router();
  let warnedDisabled = false;

  const authenticate = (req, res, next) => {
    const secret = getSecret();
    if (typeof secret !== 'string' || secret.trim().length < MIN_SECRET_LENGTH) {
      if (!warnedDisabled) {
        warnedDisabled = true;
        logger.warn(
          `[DesktopBridge] /api/desktop-bridge/mcp is disabled: set GARS_DESKTOP_MCP_TOKEN (at least ${MIN_SECRET_LENGTH} characters) to enable it`,
        );
      }
      res.status(503).json({ error: 'Desktop bridge MCP endpoint is not configured' });
      return;
    }
    if (req.headers.origin !== undefined) {
      res.status(403).json({ error: 'Forbidden: browser requests are not accepted' });
      return;
    }
    const auth = req.headersDistinct?.authorization ?? [];
    const match = auth.length === 1 ? /^Bearer\s+(.+)$/i.exec(auth[0]) : null;
    if (!match || !secretsEqual(match[1].trim(), secret.trim())) {
      res
        .status(401)
        .set('WWW-Authenticate', 'Bearer realm="gars-desktop-bridge"')
        .json({ error: 'Unauthorized' });
      return;
    }
    const users = req.headersDistinct?.[USER_HEADER] ?? [];
    if (users.length !== 1 || !USER_ID_PATTERN.test(users[0].trim())) {
      res.status(400).json({ error: 'Missing or invalid X-Gars-User-Id header' });
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).set('Allow', 'POST').json({ error: 'Method not allowed' });
      return;
    }
    req.desktopBridgeUserId = users[0].trim().toLowerCase();
    next();
  };

  const handle = async (req, res) => {
    const userId = req.desktopBridgeUserId;
    const abort = new AbortController();
    const server = buildServer({ locator, userId, logger, signal: abort.signal, serverVersion });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      abort.abort();
      void transport.close().catch(() => undefined);
      void server.close().catch(() => undefined);
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  };

  router.all(
    '/',
    authenticate,
    express.json({ limit: maxBodyBytes, type: () => true }),
    (req, res, next) => {
      handle(req, res).catch(next);
    },
  );

  router.use((err, req, res, _next) => {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (err?.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request body too large' });
      return;
    }
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON' });
      return;
    }
    logger.error('[DesktopBridge] MCP endpoint failed', { name: err?.name, code: err?.code });
    res.status(500).json({ error: 'Internal error' });
  });

  return router;
}

module.exports = { createMcpRouter, USER_HEADER, SERVER_NAME, INSTRUCTIONS };
