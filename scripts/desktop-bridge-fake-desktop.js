#!/usr/bin/env node
/**
 * Fake gars bot desktop for the desktop bridge (docs/garschat/DESKTOP-BRIDGE.md).
 *
 * Library: `FakeDesktop.connect(...)` is used by the jest tests.
 *
 * Manual use (never pass the access token on the command line):
 *   GARS_ACCESS_TOKEN=<JWT from the web session> node scripts/desktop-bridge-fake-desktop.js \
 *     [--server http://127.0.0.1:3080] [--via header|protocol] [--allow-writes]
 *
 * It requests a ticket, dials the WebSocket, answers tools/list with the bundled
 * static catalogue and tools/call with canned results. It never touches the disk.
 */
const path = require('path');
const WebSocket = require('ws');

const PROTOCOL = 'gars-desktop-bridge.v1';
const DEFAULT_CATALOG = path.join(
  __dirname,
  '..',
  'api',
  'server',
  'services',
  'DesktopBridge',
  'tools.schema.json',
);

const MUTATING = new Set(['write_file', 'edit_file', 'create_directory']);

/** Canned answers that stand in for the real desktop's file tools. */
function cannedToolResult({ name, arguments: args }, { allowWrites = false } = {}) {
  const text = (value) => ({ content: [{ type: 'text', text: value }], isError: false });
  if (name === 'list_allowed_directories') {
    return text('Allowed directories:\n[readwrite] /fake/desktop/work');
  }
  if (MUTATING.has(name) && !allowWrites) {
    return {
      content: [{ type: 'text', text: 'DENIED: the user denied this change on the desktop.' }],
      isError: true,
    };
  }
  return text(`fake desktop handled ${name} for ${String(args?.path ?? '-')}`);
}

class FakeDesktop {
  /**
   * @param {object} options
   * @param {string} options.url - ws:// or wss:// URL of /api/desktop-bridge/ws
   * @param {string} options.ticket
   * @param {'header' | 'protocol'} [options.via='header']
   * @param {string} [options.origin]
   * @param {object} [options.tools] - tools/list result; default: bundled catalogue
   * @param {(frame: object) => unknown} [options.onRequest] - returns a result, `{ error }`,
   *   or `undefined` to send nothing
   * @param {boolean} [options.hello=true]
   * @param {boolean} [options.autoPong=true]
   * @returns {Promise<FakeDesktop>} resolves once `bridge/welcome` arrives
   */
  static connect(options) {
    const desktop = new FakeDesktop(options);
    return desktop.opened;
  }

  constructor({
    url,
    ticket,
    via = 'header',
    origin,
    tools,
    onRequest,
    hello = true,
    autoPong = true,
    version = '0.0.0-fake',
  }) {
    this.frames = [];
    this.requests = [];
    this.closeEvent = null;
    this.welcome = null;
    this.tools = tools ?? { tools: require(DEFAULT_CATALOG).tools };
    this.onRequest = onRequest ?? ((frame) => this.defaultReply(frame));
    this.listeners = new Set();

    const headers = {};
    const protocols = [PROTOCOL];
    if (via === 'protocol') {
      protocols.push(`ticket.${ticket}`);
    } else if (ticket != null) {
      headers.Authorization = `Bearer ${ticket}`;
    }
    if (origin) {
      headers.Origin = origin;
    }
    this.ws = new WebSocket(url, protocols, { headers, autoPong, perMessageDeflate: false });
    this.closed = new Promise((resolve) => {
      this.ws.on('close', (code, reason) => {
        this.closeEvent = { code, reason: reason.toString() };
        resolve(this.closeEvent);
      });
    });
    this.opened = new Promise((resolve, reject) => {
      this.ws.once('unexpected-response', (_req, res) => {
        const err = new Error(`HTTP ${res.statusCode}`);
        err.status = res.statusCode;
        reject(err);
      });
      this.ws.once('error', reject);
      this.ws.on('open', () => {
        if (hello) {
          this.send({
            jsonrpc: '2.0',
            method: 'bridge/hello',
            params: { protocol: PROTOCOL, app: 'gars bot desktop (fake)', version },
          });
        }
      });
      this.ws.on('message', (data) => {
        const frame = JSON.parse(data.toString('utf8'));
        this.frames.push(frame);
        if (frame.method === 'bridge/welcome') {
          this.welcome = frame.params;
          resolve(this);
        } else if (frame.id != null && typeof frame.method === 'string') {
          this.requests.push(frame);
          this.answer(frame);
        }
        for (const listener of this.listeners) {
          listener(frame);
        }
      });
    });
  }

  defaultReply(frame) {
    if (frame.method === 'tools/list') {
      return this.tools;
    }
    if (frame.method === 'tools/call') {
      return cannedToolResult(frame.params);
    }
    return { error: { code: -32601, message: 'Method not found' } };
  }

  async answer(frame) {
    const reply = await this.onRequest(frame);
    if (reply === undefined) {
      return;
    }
    if (reply && Object.prototype.hasOwnProperty.call(reply, 'error')) {
      this.send({ jsonrpc: '2.0', id: frame.id, error: reply.error });
      return;
    }
    this.send({ jsonrpc: '2.0', id: frame.id, result: reply });
  }

  send(message) {
    this.ws.send(typeof message === 'string' ? message : JSON.stringify(message));
  }

  /** Resolves with the first (past or future) frame matching `predicate`. */
  waitFor(predicate, timeoutMs = 5000) {
    const seen = this.frames.find(predicate);
    if (seen) {
      return Promise.resolve(seen);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.listeners.delete(listener);
        reject(new Error('timed out waiting for frame'));
      }, timeoutMs);
      const listener = (frame) => {
        if (predicate(frame)) {
          clearTimeout(timer);
          this.listeners.delete(listener);
          resolve(frame);
        }
      };
      this.listeners.add(listener);
    });
  }

  close() {
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.close(1000, 'bye');
    }
    return this.closed;
  }
}

function parseArgs(argv) {
  const args = { server: 'http://127.0.0.1:3080', via: 'header', allowWrites: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--server') {
      args.server = argv[++i];
    } else if (argv[i] === '--via') {
      args.via = argv[++i];
    } else if (argv[i] === '--allow-writes') {
      args.allowWrites = true;
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const accessToken = process.env.GARS_ACCESS_TOKEN;
  if (!accessToken) {
    console.error('Set GARS_ACCESS_TOKEN to a gars bot access token (JWT) first.');
    process.exit(2);
  }
  const base = new URL(args.server);
  const res = await fetch(new URL('/api/desktop-bridge/ticket', base), {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    console.error(`Ticket request failed: HTTP ${res.status}`);
    process.exit(1);
  }
  const { ticket, wsPath } = await res.json();
  const wsUrl = new URL(wsPath, base);
  wsUrl.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';

  const desktop = await FakeDesktop.connect({
    url: wsUrl.toString(),
    ticket,
    via: args.via,
    onRequest: (frame) => {
      console.log(`<- ${frame.method} ${frame.params?.name ?? ''} (id ${frame.id})`);
      if (frame.method === 'tools/call') {
        return cannedToolResult(frame.params, { allowWrites: args.allowWrites });
      }
      if (frame.method === 'tools/list') {
        return { tools: require(DEFAULT_CATALOG).tools };
      }
      return { error: { code: -32601, message: 'Method not found' } };
    },
  });
  console.log(`Connected as generation ${desktop.welcome.generation}. Ctrl+C to quit.`);
  const { code, reason } = await desktop.closed;
  console.log(`Closed: ${code} ${reason}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { FakeDesktop, cannedToolResult, PROTOCOL };
