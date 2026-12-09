const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const {
  StreamableHTTPClientTransport,
} = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const {
  startBridgeServer,
  SECRET,
  USER_A,
  USER_B,
} = require('~/test/services/desktopBridgeHarness');
const { NOT_CONNECTED_MESSAGE } = require('../errors');
const catalog = require('../tools.schema.json');

const mcpUrl = (h) => `${h.baseUrl}/api/desktop-bridge/mcp`;

const initializeBody = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  },
};

const post = (h, headers, body = initializeBody) =>
  fetch(mcpUrl(h), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

/** LibreChat's MCP client, as configured by docs/garschat/librechat.yaml. */
async function connectClient(h, userId, secret = SECRET) {
  const client = new Client({ name: 'librechat-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl(h)), {
    requestInit: {
      headers: { Authorization: `Bearer ${secret}`, 'X-Gars-User-Id': userId },
    },
  });
  await client.connect(transport);
  return client;
}

describe('DesktopBridge MCP endpoint auth', () => {
  let h;
  afterEach(() => h?.stop());

  it('is disabled with 503 when GARS_DESKTOP_MCP_TOKEN is unset', async () => {
    h = await startBridgeServer({ secret: undefined });
    const res = await post(h, { Authorization: 'Bearer anything', 'X-Gars-User-Id': USER_A });
    expect(res.status).toBe(503);
    expect(h.logger.warn).toHaveBeenCalledWith(expect.stringContaining('GARS_DESKTOP_MCP_TOKEN'));
  });

  it('is disabled with 503 when the secret is too short', async () => {
    h = await startBridgeServer({ secret: 'short' });
    const res = await post(h, { Authorization: 'Bearer short', 'X-Gars-User-Id': USER_A });
    expect(res.status).toBe(503);
  });

  it('returns 401 without a secret', async () => {
    h = await startBridgeServer();
    const res = await post(h, { 'X-Gars-User-Id': USER_A });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(/^Bearer /);
  });

  it('returns 401 for a wrong secret', async () => {
    h = await startBridgeServer();
    const res = await post(h, { Authorization: `Bearer ${SECRET}x`, 'X-Gars-User-Id': USER_A });
    expect(res.status).toBe(401);
  });

  it.each([
    ['missing', {}],
    ['unresolved placeholder', { 'X-Gars-User-Id': '{{LIBRECHAT_USER_ID}}' }],
    ['non-ObjectId', { 'X-Gars-User-Id': 'alice' }],
  ])('returns 400 for a %s X-Gars-User-Id header', async (_name, headers) => {
    h = await startBridgeServer();
    const res = await post(h, { Authorization: `Bearer ${SECRET}`, ...headers });
    expect(res.status).toBe(400);
  });

  it('rejects browser requests carrying an Origin with 403', async () => {
    h = await startBridgeServer();
    const res = await post(h, {
      Authorization: `Bearer ${SECRET}`,
      'X-Gars-User-Id': USER_A,
      Origin: 'https://chat.example.com',
    });
    expect(res.status).toBe(403);
  });

  it('allows POST only', async () => {
    h = await startBridgeServer();
    const res = await fetch(mcpUrl(h), {
      headers: { Authorization: `Bearer ${SECRET}`, 'X-Gars-User-Id': USER_A },
    });
    expect(res.status).toBe(405);
  });

  it('returns 400 for invalid JSON and 413 above the body limit', async () => {
    h = await startBridgeServer({ bridge: { maxPayloadBytes: 1024 } });
    const headers = { Authorization: `Bearer ${SECRET}`, 'X-Gars-User-Id': USER_A };
    expect((await post(h, headers, '{oops')).status).toBe(400);
    expect((await post(h, headers, JSON.stringify({ pad: 'x'.repeat(2048) }))).status).toBe(413);
  });

  it('accepts bodies above the app-wide 3mb parser limit', async () => {
    h = await startBridgeServer();
    const desktop = await h.connectDesktop(USER_A);
    const client = await connectClient(h, USER_A);
    const content = 'a'.repeat(4 * 1024 * 1024);
    const result = await client.callTool({
      name: 'write_file',
      arguments: { path: '/fake/desktop/work/big.txt', content },
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/^DENIED/);
    expect(desktop.requests[0].params.arguments.content).toHaveLength(content.length);
    await client.close();
  });
});

describe('DesktopBridge MCP tools', () => {
  let h;
  beforeEach(async () => {
    h = await startBridgeServer({ bridge: { callTimeoutMs: 2_000 } });
  });
  afterEach(() => h.stop());

  it('initializes as gars-local-fs with instructions', async () => {
    const client = await connectClient(h, USER_A);
    expect(client.getServerVersion()?.name).toBe('gars-local-fs');
    expect(client.getInstructions()).toContain('list_allowed_directories');
    await client.close();
  });

  it('serves the static catalogue when no desktop is connected', async () => {
    const client = await connectClient(h, USER_A);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(catalog.tools.map((t) => t.name));
    await client.close();
  });

  it('forwards tools/list to the connected desktop', async () => {
    const custom = {
      tools: [
        ...catalog.tools,
        { name: 'future_tool', inputSchema: { type: 'object', properties: {} } },
      ],
    };
    const desktop = await h.connectDesktop(USER_A, { tools: custom });
    const client = await connectClient(h, USER_A);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain('future_tool');
    expect(desktop.requests.map((r) => r.method)).toEqual(['tools/list']);
    await client.close();
  });

  it('matches the catalogue a connected desktop reports', async () => {
    await h.connectDesktop(USER_A);
    const client = await connectClient(h, USER_A);
    const forwarded = await client.listTools();
    await h.bridge.registry.get(USER_A).close(4003, 'test');
    const fallback = await client.listTools();
    expect(fallback.tools).toEqual(forwarded.tools);
    await client.close();
  });

  it('falls back to the static catalogue when the desktop answers tools/list badly', async () => {
    await h.connectDesktop(USER_A, {
      onRequest: (frame) => (frame.method === 'tools/list' ? { tools: 'nope' } : undefined),
    });
    const client = await connectClient(h, USER_A);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(catalog.tools.length);
    await client.close();
  });

  it('returns a tool error when the user has no desktop, without touching any other desktop', async () => {
    const other = await h.connectDesktop(USER_B);
    const client = await connectClient(h, USER_A);
    const result = await client.callTool({ name: 'list_allowed_directories', arguments: {} });
    expect(result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: NOT_CONNECTED_MESSAGE }],
    });
    expect(other.requests).toHaveLength(0);
    await client.close();
  });

  it('forwards tools/call to the calling user’s desktop only', async () => {
    const a = await h.connectDesktop(USER_A);
    const b = await h.connectDesktop(USER_B);
    const clientA = await connectClient(h, USER_A);
    const clientB = await connectClient(h, USER_B);

    const resultA = await clientA.callTool({
      name: 'read_text_file',
      arguments: { path: '/fake/desktop/work/a.txt' },
    });
    const resultB = await clientB.callTool({
      name: 'read_text_file',
      arguments: { path: '/fake/desktop/work/b.txt' },
    });

    expect(resultA.content[0].text).toContain('a.txt');
    expect(resultB.content[0].text).toContain('b.txt');
    expect(a.requests.map((r) => r.params.arguments.path)).toEqual(['/fake/desktop/work/a.txt']);
    expect(b.requests.map((r) => r.params.arguments.path)).toEqual(['/fake/desktop/work/b.txt']);
    expect(a.requests[0]).toMatchObject({
      jsonrpc: '2.0',
      id: `${a.welcome.generation}:1`,
      method: 'tools/call',
      params: { name: 'read_text_file', arguments: { path: '/fake/desktop/work/a.txt' } },
    });
    await clientA.close();
    await clientB.close();
  });

  it('ignores user ids smuggled in tool arguments', async () => {
    const b = await h.connectDesktop(USER_B);
    const clientA = await connectClient(h, USER_A);
    const result = await clientA.callTool({
      name: 'list_directory',
      arguments: { path: '/x', userId: USER_B, 'X-Gars-User-Id': USER_B },
    });
    expect(result.content[0].text).toBe(NOT_CONNECTED_MESSAGE);
    expect(b.requests).toHaveLength(0);
    await clientA.close();
  });

  it('routes to the replacement desktop after a reconnect', async () => {
    const first = await h.connectDesktop(USER_A);
    const second = await h.connectDesktop(USER_A);
    await first.closed;
    const client = await connectClient(h, USER_A);
    await client.callTool({ name: 'list_allowed_directories', arguments: {} });
    expect(first.requests).toHaveLength(0);
    expect(second.requests).toHaveLength(1);
    await client.close();
  });

  it('passes through desktop tool errors and structured content', async () => {
    await h.connectDesktop(USER_A, {
      onRequest: () => ({
        content: [{ type: 'text', text: 'ACCESS_DENIED: outside granted folders' }],
        isError: true,
        structuredContent: { code: 'ACCESS_DENIED' },
      }),
    });
    const client = await connectClient(h, USER_A);
    const result = await client.callTool({ name: 'read_text_file', arguments: { path: 'C:\\x' } });
    expect(result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: 'ACCESS_DENIED: outside granted folders' }],
      structuredContent: { code: 'ACCESS_DENIED' },
    });
    await client.close();
  });

  it('reports a disconnect during a write as an unknown result', async () => {
    const desktop = await h.connectDesktop(USER_A, {
      onRequest: (frame) => {
        if (frame.method === 'tools/call') {
          desktop.ws.terminate();
        }
        return undefined;
      },
    });
    const client = await connectClient(h, USER_A);
    const result = await client.callTool({
      name: 'write_file',
      arguments: { path: '/fake/desktop/work/a.txt', content: 'x' },
    });
    expect(result).toMatchObject({
      isError: true,
      content: [
        {
          type: 'text',
          text: 'desktop disconnected; result unknown, check the file before retrying',
        },
      ],
    });
    await client.close();
  });

  it('reports a desktop timeout as a tool error', async () => {
    await h.connectDesktop(USER_A, { onRequest: () => undefined });
    const client = await connectClient(h, USER_A);
    const result = await client.callTool({ name: 'create_directory', arguments: { path: '/d' } });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/did not answer in time/);
    await client.close();
  });

  it('rejects an invalid desktop result shape', async () => {
    await h.connectDesktop(USER_A, { onRequest: () => ({ nope: true }) });
    const client = await connectClient(h, USER_A);
    const result = await client.callTool({ name: 'list_allowed_directories', arguments: {} });
    expect(result).toMatchObject({ isError: true });
    expect(result.content[0].text).toMatch(/invalid tool result/);
    await client.close();
  });
});

describe('DesktopBridge static tool catalogue', () => {
  const byName = Object.fromEntries(catalog.tools.map((t) => [t.name, t]));

  it('lists the eleven desktop tools', () => {
    expect(Object.keys(byName).sort()).toEqual(
      [
        'create_directory',
        'edit_file',
        'list_allowed_directories',
        'list_directory',
        'move_file',
        'move_to_trash',
        'read_document',
        'read_text_file',
        'search_files',
        'write_document',
        'write_file',
      ].sort(),
    );
  });

  it('marks read and write tools with the desktop annotations', () => {
    for (const name of [
      'list_allowed_directories',
      'list_directory',
      'read_text_file',
      'read_document',
      'search_files',
    ]) {
      expect(byName[name].annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
      });
    }
    expect(byName.move_file.annotations).toMatchObject({ readOnlyHint: false });
    for (const name of ['write_file', 'edit_file', 'write_document', 'move_to_trash']) {
      expect(byName[name].annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
      });
    }
    expect(byName.create_directory.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
    });
  });

  it('keeps the server-filesystem argument shapes', () => {
    expect(byName.read_text_file.inputSchema.required).toEqual(['path']);
    expect(Object.keys(byName.read_text_file.inputSchema.properties)).toEqual(
      expect.arrayContaining(['path', 'head', 'tail']),
    );
    expect(byName.write_file.inputSchema.required).toEqual(['path', 'content']);
    expect(byName.edit_file.inputSchema.required).toEqual(
      expect.arrayContaining(['path', 'edits']),
    );
    expect(byName.read_document.inputSchema.required).toEqual(['path']);
    expect(Object.keys(byName.write_document.inputSchema.properties)).toEqual(
      expect.arrayContaining(['path', 'markdown', 'sheets', 'slides']),
    );
    expect(byName.move_file.inputSchema.required).toEqual(['source', 'destination']);
    for (const tool of catalog.tools) {
      expect(tool.inputSchema.type).toBe('object');
    }
  });
});
