#!/usr/bin/env node
/**
 * Refreshes (or checks) api/server/services/DesktopBridge/tools.schema.json from a
 * built gars bot desktop checkout. Starts the desktop's loopback MCP transport on an
 * ephemeral 127.0.0.1 port with an empty in-memory grant store, lists its tools with
 * the desktop's own MCP SDK client, then stops it. Touches no user data.
 *
 *   node scripts/desktop-bridge-dump-tools.mjs <path-to-garsChat-desktop> [--check]
 *
 * The desktop checkout must be built first (`npm run build` there, producing out/).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [desktopDir, flag] = process.argv.slice(2);
if (!desktopDir) {
  console.error('usage: node scripts/desktop-bridge-dump-tools.mjs <desktop-repo> [--check]');
  process.exit(2);
}
const root = path.resolve(desktopDir);
const load = (rel) => import(pathToFileURL(path.join(root, rel)).href);
const target = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'api/server/services/DesktopBridge/tools.schema.json',
);

const bridgeLib = await load('out/bridge.js');
const { Client } = await load('node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js');
const { StreamableHTTPClientTransport } = await load(
  'node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js',
);
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const token = crypto.randomBytes(32).toString('base64url');
const transport = new bridgeLib.LoopbackMcpTransport({ token, port: 0 });
const bridge = bridgeLib.createBridge({
  grantStore: new bridgeLib.MemoryGrantStore(),
  transports: [transport],
});
await bridge.start();
let tools;
try {
  const client = new Client({ name: 'garschat-dump-tools', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(transport.url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  ({ tools } = await client.listTools());
  await client.close();
} finally {
  await bridge.stop();
}

const current = JSON.parse(fs.readFileSync(target, 'utf8'));
if (flag === '--check') {
  const same = JSON.stringify(current.tools) === JSON.stringify(tools);
  console.log(same ? 'tools.schema.json matches the desktop' : 'tools.schema.json is STALE');
  /* exitCode, not exit(): Windows libuv asserts when exiting with closing handles. */
  process.exitCode = same ? 0 : 1;
} else {
  const next = {
    ...current,
    source: {
      app: 'gars bot desktop',
      version: pkg.version,
      generatedAt: new Date().toISOString().slice(0, 10),
    },
    tools,
  };
  fs.writeFileSync(target, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`Wrote ${tools.length} tools to ${path.relative(process.cwd(), target)}`);
}
