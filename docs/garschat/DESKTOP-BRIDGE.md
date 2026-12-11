# 桌面文件桥（阶段 3 服务端）

本文是 gars bot 服务端与 gars bot 桌面客户端之间的**协议契约**。桌面端（RUN 6）按本文实现出站连接；服务端实现位于 `api/server/services/DesktopBridge/`。

目标：gars bot 服务器（可以是远程服务器）能使用用户电脑上、用户在桌面客户端中授权的文件夹。**服务器从不向用户电脑发起入站连接**：桌面客户端主动拨出 WebSocket，服务器只在这条连接上转发工具调用。LibreChat 自带的 MCP 客户端、工具列表和聊天内审批界面保持不变。

## 1. 架构

```text
浏览器 / 桌面聊天窗口 ── 聊天 ──> gars 后端 (LibreChat)
                                   │ Agent 调用 MCP 工具
                                   v
                     LibreChat MCP 客户端（每个用户一条连接）
                                   │ POST /api/desktop-bridge/mcp
                                   │ Authorization: Bearer ${GARS_DESKTOP_MCP_TOKEN}
                                   │ X-Gars-User-Id: {{LIBRECHAT_USER_ID}}
                                   v
                     DesktopBridge MCP 端点（无状态 Streamable HTTP）
                                   │ 按 X-Gars-User-Id 查找该用户的桌面连接
                                   v
                     ConnectionRegistry（每用户最多一台桌面；USE_REDIS 时跨实例路由，见第 7 节）
                                   ^
                                   │ WebSocket（桌面端主动拨出）
                                   │ GET /api/desktop-bridge/ws + 一次性票据
桌面客户端主进程 ── POST /api/desktop-bridge/ticket（用户会话 JWT）──┘
       │
       └─ ToolHost → 授权目录沙箱 → 原生写入确认框 → 本机文件
```

调用链：

```text
Agent 工具调用 write_file
└─ LibreChat MCPConnection (gars-local-fs，用户 U)
   └─ POST /api/desktop-bridge/mcp   [密钥 + X-Gars-User-Id=U]
      └─ registry.get(U)                    无连接 → 工具错误 DESKTOP_NOT_CONNECTED
         └─ conn.request('tools/call')      WebSocket 帧 {"id":"<代次>:<n>",...}
            └─ 桌面端：路径沙箱 → 原生确认框（最多 120 秒）→ 写入
            <─ {"id":"<代次>:<n>","result":{content,isError}}
```

文件：

```text
api/server/services/DesktopBridge/
├── index.js            装配：createDesktopBridge()、进程单例、attach(server)、disconnectUser
├── tickets.js          一次性票据（只保存 SHA-256 摘要）；SharedTicketStore 为 Redis 版
├── registry.js         连接注册表、待处理请求表、心跳（带多实例钩子）
├── cluster.js          多实例协调：归属记录、跨实例 RPC、替换和注销广播（USE_REDIS）
├── redisStore.js       BridgeStore 的 ioredis 实现（Lua 原子操作、频道前缀）
├── upgrade.js          WebSocket 升级校验（路径、Origin、票据、子协议）
├── mcp.js              /mcp 端点（MCP SDK Server + 转发）
├── routes.js           /ticket、/status、/ws(426)
├── errors.js           错误码、关闭码、用户可见消息
├── tools.schema.json   静态工具目录（7 个工具）
└── __tests__/          jest
scripts/desktop-bridge-fake-desktop.js   假桌面（测试与手工联调）
scripts/desktop-bridge-dump-tools.mjs    从桌面仓库刷新/校验 tools.schema.json
```

## 2. 线协议

协议名：`gars-desktop-bridge.v1`。以下 HTTP 路径都相对于 gars 的部署根地址：源加子路径，例如 `https://chat.example.com` 或 `https://example.com/gars`（子路径规则见 2.9）。票据响应中的 `wsPath` 已包含子路径，直接拼在源后面即可。

### 2.1 取得访问令牌

票据接口使用普通的 LibreChat 会话鉴权（`requireJwtAuth`，`Authorization: Bearer <访问令牌>`）。桌面端主进程在用户于聊天窗口登录后，用该窗口会话中的 cookie 调用：

```http
POST /api/auth/refresh
Cookie: refreshToken=...; token_provider=...
```

成功时返回 `200 {"token":"<访问令牌>","user":{...}}`；未登录时不返回 `token`。访问令牌只在主进程内存中使用，不写盘、不写日志、不交给任何渲染进程。

**刷新竞争。** 聊天页面和桌面端共用同一个 `refreshToken` cookie，而每次刷新都会轮换它。两个刷新同时带着同一个 cookie 到达时：

- 服务端用比较并交换（CAS）轮换会话：只有一个请求成功轮换并下发新 cookie。
- 另一个请求（CAS 失败，或晚到且旧 cookie 刚被轮换）在宽限期内（上游的 `REFRESH_TOKEN_GRACE_MS`，默认 60 秒；2026-12-11 同步上游后取代本地的 `REFRESH_TOKEN_ROTATION_GRACE_MS`）仍得到 `200 {token, user}`，但**不轮换、不下发 refresh cookie**，因此两方最终都使用胜者写入共享 cookie 罐的那一个刷新令牌，不会产生互相失效的两个会话。
- 宽限期内被替换的令牌（会话保留最近 10 个被替换的哈希）都享有宽限；宽限期过后、会话被撤销（改密码、注销、封禁等）后，旧令牌照常返回 `401`。注销时出示刚被轮换的 cookie 也会删除该会话。
- 桌面端在刷新得到 `401`（signed-out）时等待约 1.5 秒后**只重试一次**（`session.fetch` 会重新读取共享 cookie 罐，页面可能已写入新 cookie）；第二次仍是 `401` 才视为未登录。

宽限的代价：在宽限期内，持有刚被替换的 cookie 的一方可以再取得一个访问令牌（有效期 `SESSION_EXPIRY`），但拿不到新的刷新令牌。

### 2.2 申请票据

```http
POST /api/desktop-bridge/ticket
Authorization: Bearer <访问令牌>
```

```json
{"ticket":"<43 个 base64url 字符>","wsPath":"/api/desktop-bridge/ws","expiresIn":60}
```

子路径部署时 `wsPath` 为 `"/gars/api/desktop-bridge/ws"` 这样的形式。

- 票据为 32 字节随机数的 base64url 编码，绑定 `{userId, tenantId, issuedAt}`，**60 秒内有效，只能兑换一次**。服务端只保存其 SHA-256 摘要。
- 每个用户最多同时保留 5 张未兑换票据，超出时最早的一张作废（单进程模式；Redis 模式下由限速约束，见第 7 节）。
- 限速：每个用户每分钟 10 次，超出返回 `429 {"error":"..."}`（部署启用 Redis 时限速计数在 Redis 中）。
- 未登录或令牌无效：`401`。Redis 模式下共享状态不可用：`503`。响应带 `Cache-Control: no-store`。

### 2.3 WebSocket 握手

```http
GET /api/desktop-bridge/ws HTTP/1.1
Upgrade: websocket
Authorization: Bearer <票据>
Sec-WebSocket-Protocol: gars-desktop-bridge.v1
```

- 使用 `wss://`（服务器为 `https://` 时）或 `ws://`。
- 票据优先放在 `Authorization` 头。无法设置请求头的客户端可改用子协议：`Sec-WebSocket-Protocol: gars-desktop-bridge.v1, ticket.<票据>`。两处同时出现且不一致时拒绝。
- 只要提供了子协议列表，就必须包含 `gars-desktop-bridge.v1`；服务端选中的子协议总是 `gars-desktop-bridge.v1`。
- 桌面端的 Node 客户端**不发送** `Origin`。带 `Origin` 时，它必须等于 `DOMAIN_CLIENT` 或 `DOMAIN_SERVER` 的源，否则拒绝（防止网页借用户浏览器建立连接）。
- 不支持 permessage-deflate 压缩。
- 握手阶段的拒绝都是普通 HTTP 响应，连接不会升级：

| 状态 | 原因 |
| --- | --- |
| `400` | 子协议列表不含 `gars-desktop-bridge.v1` |
| `401` | 缺少票据、票据格式错误、未知、已过期或已被使用；两处票据不一致；多个 `Authorization` 头 |
| `403` | `Origin` 不是本部署的源（含 `null`），或有多个 `Origin` 头 |
| `503` | Redis 模式下无法读取共享票据 |

Origin 检查在兑换票据之前进行，被 Origin 拒绝的票据仍可使用。其他所有失败都会消耗票据。桌面端每次重连都要先申请新票据。

### 2.4 帧

每个 WebSocket **文本**帧承载**一个** JSON-RPC 2.0 对象（UTF-8）。不允许二进制帧、批处理数组或非 JSON 文本，违反时服务端以 `4008` 关闭连接。

**服务端 → 桌面端**

1. 连接建立后服务端立即发送欢迎通知。`generation` 是接受该连接的进程内单调递增的连接代次（多实例时不同实例的代次可能相同，归属由“实例 + 代次”确定）：

   ```json
   {"jsonrpc":"2.0","method":"bridge/welcome","params":{"protocol":"gars-desktop-bridge.v1","generation":7}}
   ```

2. 请求。`id` 是字符串 `"<generation>:<n>"`，`n` 在该连接内从 1 递增。`method` 只有两种：

   ```json
   {"jsonrpc":"2.0","id":"7:1","method":"tools/list","params":{}}
   {"jsonrpc":"2.0","id":"7:2","method":"tools/call","params":{"name":"read_text_file","arguments":{"path":"C:\\work\\notes.txt"}}}
   ```

   `params` 与 MCP 的 `tools/list`、`tools/call` 相同。`arguments` 来自模型，**不可信**，桌面端必须照常做路径沙箱和写入确认。

3. 取消通知（与 MCP `notifications/cancelled` 同形）。服务端在超时，或 LibreChat 侧请求被中止时发送。桌面端收到后应中止该请求（关闭仍在显示的确认框并拒绝）；无论桌面端是否已经完成，服务端都不再等待它的响应：

   ```json
   {"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":"7:2","reason":"timeout"}}
   ```

   `reason` 为 `"timeout"` 或 `"cancelled"`。

**桌面端 → 服务端**

1. 可选的问候通知，建议连接后立即发送。`protocol` 必须是 `gars-desktop-bridge.v1`，否则以 `4008` 关闭。`app` 和 `version` 截断到 64 个字符，显示在 `/status` 中：

   ```json
   {"jsonrpc":"2.0","method":"bridge/hello","params":{"protocol":"gars-desktop-bridge.v1","app":"gars bot desktop","version":"0.2.0"}}
   ```

   服务端不回复 hello（欢迎通知已在连接建立时发送）。

2. 响应。对每个请求的 `id` 恰好回复一次，`result` 与 `error` 二选一：

   ```json
   {"jsonrpc":"2.0","id":"7:1","result":{"tools":[{"name":"list_allowed_directories","inputSchema":{"type":"object"}}]}}
   {"jsonrpc":"2.0","id":"7:2","result":{"content":[{"type":"text","text":"..."}],"isError":false}}
   {"jsonrpc":"2.0","id":"7:3","error":{"code":-32602,"message":"Invalid params"}}
   ```

   - 工具级失败（拒绝访问、用户拒绝写入、确认超时、编辑不匹配等）用 `result` 中的 `isError: true` 表达，与 MCP 相同。
   - 协议级失败（未知方法、参数结构错误）用 JSON-RPC `error`。服务端把 `error.message`（截断到 500 字符）作为工具错误文本返回给模型，因此**不要在其中放文件内容或令牌**。
   - `tools/list` 的结果必须是 `{tools: [...]}`，每项有字符串 `name` 和 `inputSchema.type === "object"`，否则服务端改用静态目录。
   - `tools/call` 的结果必须包含 `content` 数组，否则模型得到 “The desktop returned an invalid tool result.”。服务端只透传 `content`、`isError` 和对象类型的 `structuredContent`。

3. 未知或重复的响应 `id`（包括超时或取消之后迟到的响应、其他代次的 `id`）会被丢弃并记一条警告。同一连接上超过 16 次则以 `4008` 关闭。
4. 桌面端不应向服务端发送请求。带 `id` 的请求会收到 `{"error":{"code":-32601,"message":"Method not found"}}`，未知通知会被忽略。

### 2.5 单活连接、断线和重放

- 注册表以 `userId` 为键（见第 6 节关于租户的说明）。同一用户的新连接握手成功后，**立即**成为唯一可路由的连接；旧连接以 `4001 replaced` 关闭，它的待处理请求全部以断线失败。
- 待处理请求表属于单个连接（代次）。连接关闭（任何原因）时，所有待处理请求立即失败，返回给模型的文本为：

  `desktop disconnected; result unknown, check the file before retrying`

- **不自动重放**。服务端不会把已发出的请求转发到重连后的新连接。写请求可能已经落盘但响应没有送达，所以结果为“未知”，由用户检查文件后再发起新请求。
- 每个连接最多 32 个并发待处理请求，超出时工具错误 `DESKTOP_BUSY`。

### 2.6 关闭码

| 代码 | 原因文本 | 含义 | 桌面端行为 |
| --- | --- | --- | --- |
| `1000` | — | 正常关闭（任一方） | 桌面端主动关闭时不重连 |
| `1001` | `server shutting down` | 服务端进程退出 | 退避后重连 |
| `1006` | — | 无关闭帧：网络中断、心跳超时被服务端终止 | 退避后重连 |
| `1011` | `bridge state unavailable` | Redis 模式下无法写入归属记录 | 退避后重连 |
| `4001` | `replaced` | 同一账号的另一台桌面（或本机另一个实例）已接管 | **不要自动重连**，提示用户“已在其他设备上连接”；由用户手动重连，避免两台设备互相踢下线 |
| `4003` | `signed out` | 用户注销或服务端撤销用户会话 | 重新取得访问令牌；取不到时提示用户重新登录 |
| `4008` | 违规原因 | 协议违规（非 JSON、二进制帧、批处理、hello 协议不符、响应格式错误、过多未知 `id`） | 视为程序错误，记录本地日志；以较长退避重连 |

握手失败（第 2.3 节的 HTTP 400/401/403）不会产生关闭码。对 `401`，桌面端重新取访问令牌和票据后再试；对 `403`，不要设置 `Origin`。

重连建议：指数退避，从 1 秒开始，最长 60 秒，加随机抖动；每次重连都重新申请票据。

### 2.7 心跳

服务端每 30 秒发送一次 WebSocket ping。若上一轮 ping 之后既没有收到 pong 也没有收到任何帧，服务端直接终止连接（桌面端看到 `1006`）。标准 WebSocket 库会自动回复 pong，桌面端无需处理。若想更快发现断线，桌面端也可以自行 ping 服务端。

### 2.8 连接状态

```http
GET /api/desktop-bridge/status
Authorization: Bearer <访问令牌>
```

```json
{"connected":true,"generation":7,"connectedAt":"2026-12-05T08:00:00.000Z","app":"gars bot desktop","version":"0.2.0"}
{"connected":false,"generation":null,"connectedAt":null,"app":null,"version":null}
```

只返回调用者本人的连接。Redis 模式下任何实例都按共享归属记录报告（桌面连在其他实例上也显示 `connected: true`）；共享状态不可用时返回 `503`，不会误报“未连接”。

### 2.9 子路径部署

gars bot 可以部署在子路径下（`DOMAIN_CLIENT` 或 `DOMAIN_SERVER` 带路径，例如 `https://example.com/gars`）。

- 服务端子路径 = `DOMAIN_CLIENT` 的路径（去掉末尾 `/`），为空时取 `DOMAIN_SERVER` 的路径。与 `api/server/index.js` 改写 HTML `base href` 的规则一致。
- 票据响应的 `wsPath` 为 `{子路径}/api/desktop-bridge/ws`。
- 升级处理同时接受 `/api/desktop-bridge/ws`（代理剥离前缀）和 `{子路径}/api/desktop-bridge/ws`（代理保留前缀）。
- 桌面端：服务器地址中的子路径保留（`https://example.com/gars/c/new` 中 `/c/...` 等客户端路由段被去掉，得到 `/gars`）。刷新和票据请求发往 `{源}{子路径}/api/...`。WebSocket 地址 = 源 + 票据 `wsPath`；若 `wsPath` 不含子路径（旧服务端）则补上，已含则不重复；不是合法桥接路径的 `wsPath` 被忽略。非环回地址仍要求 `https`/`wss`。

## 3. 服务端 MCP 端点

`POST /api/desktop-bridge/mcp` 是无状态 Streamable HTTP MCP 服务器（`@modelcontextprotocol/sdk` 的 `Server` + `StreamableHTTPServerTransport`，JSON 响应，无会话 ID），名称 `gars-local-fs`。它只供 gars 后端自己的 MCP 客户端调用，**不是**给浏览器或桌面端用的。

请求检查顺序：

| 状态 | 条件 |
| --- | --- |
| `503` | 后端未设置 `GARS_DESKTOP_MCP_TOKEN`，或其长度不足 16 个字符。端点关闭，首次请求时记录一条警告 |
| `403` | 请求带 `Origin`（浏览器请求） |
| `401` | 缺少或错误的 `Authorization: Bearer <GARS_DESKTOP_MCP_TOKEN>`（先 SHA-256 再常量时间比较），带 `WWW-Authenticate: Bearer` |
| `400` | `X-Gars-User-Id` 缺失、重复，或不是 24 位十六进制 ObjectId（包括未被替换的 `{{LIBRECHAT_USER_ID}}`） |
| `405` | 非 POST（无状态服务器不提供 GET 事件流和 DELETE） |
| `413` / `400` | 请求体超过上限 / 不是 JSON |

只有通过鉴权的请求才会解析请求体。这个端点挂在应用全局 3 MB JSON 解析器之前，使用自己的上限（默认 16 MiB），因此 5 MB 的 `write_file` 内容可以通过。

`X-Gars-User-Id` 只有和后端独有的密钥一起出现时才被信任：LibreChat 在为每个用户建立 MCP 连接时用 `{{LIBRECHAT_USER_ID}}` 填入当前登录用户的 ID。工具参数无法选择其他用户或其他桌面。

行为：

- `initialize`：返回服务器名 `gars-local-fs` 和简短的服务器说明。
- `tools/list`：该用户的桌面在线时转发给桌面（15 秒超时）；桌面离线、超时或结果格式不对时返回 `tools.schema.json` 中的静态目录，保证 Agent 配置界面始终能看到 7 个工具。
- `tools/call`：只转发给 `X-Gars-User-Id` 对应用户当前的桌面连接。**从不回退到服务器磁盘或其他用户的桌面。** 失败时返回 MCP 工具错误（`isError: true`），HTTP 仍是 200：

| 内部代码 | 返回给模型的文本 |
| --- | --- |
| `DESKTOP_NOT_CONNECTED` | `No gars bot desktop is connected for this account. Open the desktop app and sign in.` |
| `DESKTOP_DISCONNECTED` | `desktop disconnected; result unknown, check the file before retrying` |
| `DESKTOP_TIMEOUT` | `The desktop did not answer in time; result unknown, check the file before retrying.` |
| `DESKTOP_CALL_CANCELLED` | `The tool call was cancelled.` |
| `DESKTOP_BUSY` | `The desktop has too many tool calls in progress. Try again shortly.` |
| `DESKTOP_REQUEST_TOO_LARGE` | `The tool call is too large to send to the desktop.` |
| `DESKTOP_REMOTE_ERROR` | 桌面端 JSON-RPC `error.message`（截断到 500 字符） |
| `DESKTOP_BAD_RESPONSE` | `The desktop returned an invalid tool result.` |
| `DESKTOP_BRIDGE_UNAVAILABLE` | `The desktop bridge is temporarily unavailable on the server. Try again shortly.`（仅 Redis 模式，共享状态不可用） |

LibreChat 侧请求被中止（HTTP 连接关闭）时，服务端向桌面发送 `notifications/cancelled`（`reason: "cancelled"`）。

## 4. 配置

### 4.1 librechat.yaml

`docs/garschat/librechat.yaml` 已包含：

```yaml
mcpServers:
  gars-local-fs:
    type: streamable-http
    url: http://127.0.0.1:3080/api/desktop-bridge/mcp # 后端访问自己的地址；PORT/HOST 不同则修改
    headers:
      Authorization: "Bearer ${GARS_DESKTOP_MCP_TOKEN}"
      X-Gars-User-Id: "{{LIBRECHAT_USER_ID}}"
    timeout: 300000
    requiresOAuth: false
    title: "Local files - desktop"
    serverInstructions: "..."

mcpSettings:
  allowedAddresses:
    - '127.0.0.1:3080'
```

已核对 LibreChat v0.8.9 的代码和配置校验：

- 整个文件通过 `librechat-data-provider` 的 `configSchema` 校验。`title` 符合 `MCP_SERVER_TITLE_PATTERN`（字母或数字开头，后续允许空格和连字符），`headers` 是任意字符串键值，`allowedAddresses` 是要求的 `host:port` 形式。
- `{{LIBRECHAT_USER_ID}}` 匹配 `packages/api/src/mcp/utils.ts` 中的运行时占位符（`RUNTIME_CONTEXT_PLACEHOLDER_PATTERN`）。因此 `requiresUserScopedConnection()` 为真，`canUseAppConnection()` 为假：该服务器**不建立全应用共享连接**，每个用户使用自己的连接。启动时的服务器检查（`MCPServerInspector`）也会跳过它，所以后端启动时不会带着未替换的占位符访问端点。实际连接时 `processMCPEnv` 用 `createSafeUser(user).id` 替换占位符。
- `${GARS_DESKTOP_MCP_TOKEN}` 在加载配置时从后端进程环境变量替换。未设置时请求头保留字面量，而同一进程中的端点因变量未设置返回 `503`，两边一致地处于关闭状态。
- `requiresOAuth: false` 跳过 OAuth 自动探测（端点对缺少凭据的请求返回 `401 WWW-Authenticate: Bearer`，自动探测会误判为需要 OAuth）。
- `mcpSettings.allowedAddresses` 放行后端访问自身环回地址（SSRF 防护默认阻止）。改端口时，`url` 和这里要一起改。
- `timeout: 300000` 与服务端每次调用的默认超时相同，大于桌面端 120 秒的确认等待。
- 子路径部署时，`url` 仍可保持环回地址 `http://127.0.0.1:3080/api/desktop-bridge/mcp`：后端直接访问自己，不经过加前缀的反向代理。只有把 `url` 改成公网子路径地址（例如 `https://example.com/gars/api/desktop-bridge/mcp`）时才需要带前缀，此时 `mcpSettings.allowedAddresses` 要改为该主机和端口（例如 `example.com:443`），且公网代理必须放行这个路径（第 4.3 节建议默认拒绝它，只在确有需要时放行）。

LibreChat 的 `endpoints.agents.toolApproval` 仍可作为聊天内的额外审批；桌面端的原生确认框始终独立执行。

### 4.2 环境变量

| 名称 | 作用 |
| --- | --- |
| `GARS_DESKTOP_MCP_TOKEN` | **仅后端使用**的共享密钥，至少 16 个字符。LibreChat MCP 客户端用它调用 `/api/desktop-bridge/mcp`。未设置时端点返回 `503`。桌面端（阶段 3）不需要它。生成方法见 `.env.example`。 |
| `GARS_DESKTOP_BRIDGE_CALL_TIMEOUT_MS` | 可选。每次转发调用的超时，默认 `300000`。 |
| `GARS_DESKTOP_BRIDGE_MAX_PAYLOAD_BYTES` | 可选。WebSocket 单帧上限和 `/mcp` 请求体上限，默认 `16777216`（16 MiB）。 |
| `USE_REDIS`、`REDIS_URI`、`REDIS_KEY_PREFIX`、`USE_REDIS_CLUSTER`、`REDIS_CA` 等 | LibreChat 现有的 Redis 设置。`USE_REDIS=true` 时启用多实例模式（第 7 节），无需新增变量。 |
| `REFRESH_TOKEN_GRACE_MS` | 可选（上游变量）。刷新令牌轮换后旧令牌的宽限期，默认 `60000`，`0` 关闭（第 2.1 节）。旧的 `REFRESH_TOKEN_ROTATION_GRACE_MS` 已不再读取。 |

阶段 1（同机环回）中桌面端也读取同名的 `GARS_DESKTOP_MCP_TOKEN` 作为环回端口的令牌。两种模式不要同时配置同一个 `gars-local-fs` 名称；阶段 3 的配置不连接桌面端口。

这两个可选变量只用环境变量配置，以免修改 `packages/data-provider` 的配置模式，保持分叉最小。

### 4.3 反向代理

- 代理必须转发 WebSocket 升级（nginx：`proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`），读超时应大于 30 秒的心跳间隔。
- `/api/desktop-bridge/mcp` 只需要后端自己访问。建议在公网代理上拒绝这个路径（它有密钥保护，这是额外一层）。

## 5. 安全模型

- **入站方向**：服务器从不连接用户电脑。桌面端没有监听端口（阶段 3 模式下）。
- **身份**：WebSocket 连接的用户身份只来自票据，票据只能由已登录会话申请，60 秒有效且一次性。MCP 端点的用户身份来自后端密钥保护下的 `X-Gars-User-Id`。工具调用按该身份路由，参数中的任何字段都不能选择其他用户或设备。
- **浏览器**：网页无法使用票据以外的方式建立桥接连接；带外来 `Origin` 的升级被拒绝；`/mcp` 拒绝任何带 `Origin` 的请求。聊天窗口本身从不接触票据。
- **授权和写入确认**：由桌面端 `src/core` 强制执行（授权目录、路径沙箱、忽略规则、每次写入的原生确认框、只读授权直接拒绝）。服务端不做文件访问判断，也没有任何服务器本地文件回退。
- **日志**：记录连接、断开、替换、心跳超时和失败的错误码（含 userId 和代次）。**不记录**票据、访问令牌、`GARS_DESKTOP_MCP_TOKEN`、工具参数或文件内容。
- **会话结束**：注销流程清理浏览器会话时，以及 `deleteAllUserSessions` 成功完成时（包括密码重置、删除账号、封禁和双因素认证触发的会话撤销），服务端以 `4003 signed out` 关闭该账号的桌面连接，同时使该账号未兑换的票据失效。Redis 模式下通过广播在所有实例上生效，票据通过递增用户的票据纪元作废。

## 6. 限制

| 项目 | 值 |
| --- | --- |
| 票据有效期 | 60 秒，一次性 |
| 每用户未兑换票据 | 5 张 |
| 每进程未兑换票据 | 10,000 张 |
| 票据申请限速 | 每用户每分钟 10 次 |
| WebSocket 单帧上限（双向） | 16 MiB（`GARS_DESKTOP_BRIDGE_MAX_PAYLOAD_BYTES`）；服务端不会发出更大的帧，桌面端应接受至少 16 MiB |
| `/mcp` 请求体上限 | 同上 |
| 每次调用超时 | 300 秒（`GARS_DESKTOP_BRIDGE_CALL_TIMEOUT_MS`） |
| 转发 `tools/list` 超时 | 15 秒，超时后使用静态目录 |
| 每连接并发请求 | 32 |
| 心跳 | 每 30 秒 ping，漏一轮即终止 |
| 每用户活动桌面 | 1（新连接替换旧连接） |

关于租户：票据记录 `tenantId`，连接对象保存它；注册表只以 `userId` 为键，因为 LibreChat 用户 ID 是全局唯一的 ObjectId，而 LibreChat 的 MCP 占位符不提供租户字段，`/mcp` 只能按用户 ID 查找。

## 7. 多实例部署

不启用 Redis（默认）时，票据、连接注册表和待处理请求表都只存在于**单个进程内**，行为与之前完全相同；请以单个 API 进程运行。

`USE_REDIS=true`（并按 LibreChat 的方式配置 `REDIS_URI`、`REDIS_KEY_PREFIX`、集群和 TLS）时，桥接自动进入多实例模式，复用 `@librechat/api` 导出的共享 `ioredisClient`，另外用 `createIoRedisSubscriber` 复制一个专用订阅连接（不在命令连接上订阅）。

```text
实例 A（收到 /mcp）                Redis                        实例 B（持有桌面 WebSocket）
lookup(U) ── GET owner ─────────> {B, gen 3}
publish instance:B {rpc, id} ───> 频道 ───────────────────────> conn.request('tools/call')
                                                                 └─ 桌面端确认/执行
<── 频道 instance:A {result, id} <─────────────────────────────── publish
```

- **实例 ID**：每个进程启动时生成 UUID。
- **票据**：`desktop-bridge:ticket:<sha256>` 存 JSON 声明，`PX` 60 秒；兑换用 Lua（GET + DEL）原子取出，所以在 A 签发的票据可以在 B 兑换且只能兑换一次。撤销：递增 `desktop-bridge:{<userId>}:ticket-epoch`（TTL 为票据有效期的两倍），签发时记录纪元，兑换时纪元不同即拒绝。每用户 5 张的上限不在 Redis 中执行，由每用户每分钟 10 次的 Redis 限速约束。
- **归属**：`desktop-bridge:{<userId>}:owner` 存 `{instanceId, generation, connectedAt, app, version}`，TTL `max(3 × 心跳间隔, 90 秒)`。接受连接时用 Lua 交换写入并取回旧记录；hello 和每次心跳只在“实例 + 代次”仍匹配时刷新（Lua 比较后写入）；连接关闭时只在仍匹配时删除。心跳发现记录丢失会重新写入（`SET NX`）；发现记录已属于其他连接则以 `4001` 关闭本地连接（补偿丢失的广播）。
- **路由**：`/mcp` 和 `/status` 先读归属记录。属于本实例时走本地连接；属于其他实例时把 JSON-RPC 请求发布到 `<前缀>desktop-bridge:instance:<id>`，持有者在本地 `request()` 后把结果或错误码发布回请求方的频道。超时、取消（转发 `cancel`，持有者向桌面发送 `notifications/cancelled`）和断线返回与单进程相同的错误码。请求方另加 5 秒等待余量；持有实例崩溃时请求方在超时后得到 `DESKTOP_TIMEOUT`。
- **替换**：新连接写入归属后向旧持有实例发布 `close`（`4001 replaced`，带旧代次，避免误关更新的连接）。
- **注销和会话撤销**：在广播频道 `<前缀>desktop-bridge:broadcast` 发布 `close`（`4003 signed out`），每个实例关闭本地连接；同时递增票据纪元。
- **关闭进程**：本实例的连接以 `1001` 关闭并释放归属，订阅连接断开。
- **Redis 故障**：不会假装“桌面未连接”。`/status`、`/ticket` 返回 `503`；`tools/call` 返回工具错误 `DESKTOP_BRIDGE_UNAVAILABLE`（“The desktop bridge is temporarily unavailable on the server. Try again shortly.”）；`tools/list` 改用静态目录；握手兑换票据失败返回 `503`；接受连接时无法写入归属则以 `1011` 关闭。
- **前缀和集群**：键由 ioredis 的 `keyPrefix`（`REDIS_KEY_PREFIX::`）自动加前缀，每用户键带 `{userId}` 哈希标签以便 Lua 脚本落在同一槽位。ioredis 不给频道加前缀，所以频道名自行加上同样的前缀。`PUBLISH` 在集群中广播到所有节点。
- **负载**：转发的请求和结果经 Redis pub/sub 传递，最大可到 16 MiB。Redis 默认的 pub/sub 客户端输出缓冲软限制是 8 MB/60 秒，大量大文件读写时可能断开订阅连接，必要时调高 `client-output-buffer-limit pubsub`。

测试用进程内的假 `BridgeStore`（`api/test/services/desktopBridgeMemoryStore.js`）把两个 `createDesktopBridge()` 连成两个实例；`redisStore.spec.js` 在本机 `127.0.0.1:6379`（或 `DESKTOP_BRIDGE_TEST_REDIS_URI`）有 Redis 时对 Lua 脚本做真实验证，没有时跳过。

## 8. 静态工具目录

`tools.schema.json` 是桌面端 `tools/list` 结果的副本（11 个工具：`list_allowed_directories`、`list_directory`、`read_text_file`、`write_file`、`edit_file`、`create_directory`、`search_files`，以及 0.2 新增的 `read_document`、`write_document`、`move_file`、`move_to_trash`；名称、输入模式和注解与桌面端一致）。仅在用户桌面离线时使用。

桌面端工具变化后刷新（需要先在桌面仓库执行 `npm run build`）：

```powershell
node scripts/desktop-bridge-dump-tools.mjs ..\garsChat-desktop --check   # 校验，过期时退出码 1
node scripts/desktop-bridge-dump-tools.mjs ..\garsChat-desktop           # 重写 tools.schema.json
```

脚本在临时环回端口上启动桌面仓库的 MCP 传输（空授权、随机令牌），用 MCP SDK 客户端读取工具列表后停止，不接触用户数据。2026-12-05 已用桌面端 0.1.0 校验一致。jest 测试另外检查目录中 11 个工具的名称、注解和参数形状。

## 9. 测试

只运行本功能的定向测试（不要运行全量测试）：

```powershell
cd api
npx jest server/services/DesktopBridge server/controllers/auth/LogoutController.spec.js server/controllers/AuthController.spec.js
cd ..\packages\api
npx jest src/auth/localRefresh.grace.spec.ts   # 需要先 npm run build:data-schemas
```

测试在 `127.0.0.1` 随机端口启动进程内 express 服务器，使用假的会话中间件，用 `scripts/desktop-bridge-fake-desktop.js` 作为桌面端，用真实的 MCP SDK 客户端调用 `/mcp`。不连接数据库，不启动或停止任何 gars bot 服务。覆盖：

- 票据：签发、兑换、过期、一次性、每用户上限、格式校验、不保存明文。
- 握手：缺少票据、未知票据、重复使用、过期、两处票据不一致、子协议缺失、外来 Origin 和 `null`、本部署 Origin、日志中不出现票据。
- 注册表：替换（`4001`）及待处理请求失败、乱序响应匹配、未知和重复 `id`、桌面端 JSON-RPC 错误、超时和 `notifications/cancelled`、中止、断线后不重放、并发上限、帧大小上限、各种 `4008`、`4003`、心跳、关闭时 `1001`。
- 会话结束：本地及 OpenID 注销接入、会话撤销后以 `4003 signed out` 关闭连接、正在执行的请求失败、未兑换票据作废、其他用户连接和票据保留。
- MCP 端点：`503`、`401`、`400`、`403`、`405`、`413`；超过 3 MB 的写入；静态和转发的 `tools/list`；`tools/call` 只到达调用者本人的桌面；无桌面错误；跨用户隔离；断线、超时和非法结果。
- 多实例（`cluster.spec.js`，两个实例共享假 Redis）：A 签发、B 兑换且只能一次；A 上的 MCP 和 `request()` 到达 B 上的桌面（含桌面 JSON-RPC 错误码）；B 上新连接以 `4001` 关闭 A 上的旧连接；A 上注销以 `4003` 关闭 B 上的桌面并作废票据；A 报告 B 上的连接状态；转发调用的断线、取消、超时错误码；Redis 故障时 `503` 和 `DESKTOP_BRIDGE_UNAVAILABLE`；心跳修复丢失的归属并让位于更新的连接；无 Redis 时保持进程内行为。
- 子路径（`basePath.spec.js`）：子路径推导规则；`wsPath` 带子路径；带和不带子路径的升级都被接受；其他路径不处理且不消耗票据。
- 刷新宽限（`packages/api/src/auth/localRefresh.grace.spec.ts`，真实 MongoDB 内存实例）：同一 cookie 的两个并发刷新都成功且只轮换一次；新 cookie 可继续刷新；宽限期过后旧 cookie 失败；宽限为 0 时立即失效；注销出示刚轮换的 cookie 也删除会话；撤销后没有宽限。

手工联调（使用已运行的后端；脚本只打印请求的方法和工具名，写入默认被拒绝）：

```powershell
$env:GARS_ACCESS_TOKEN = '<从已登录会话取得的访问令牌>'
node scripts/desktop-bridge-fake-desktop.js --server http://127.0.0.1:3080
```

然后在 gars bot 中选择支持 MCP 的 Agent，启用 “Local files - desktop”，请它列出授权目录。`GET /api/desktop-bridge/status` 应显示 `connected: true`。

## 10. 已知缺口

- 已建立的连接可以持续到访问令牌过期之后。新票据的签发继续使用 LibreChat 的 `requireJwtAuth`，访问令牌是否仍被接受取决于现有鉴权规则。
- 多实例模式还没有在真实 Redis 和多副本部署上联调（测试使用假存储；真实 Redis 的 Lua 测试在本机无 Redis 时跳过）。持有实例崩溃时，转发中的调用要等到超时才失败。
- 桌面端的出站传输由 RUN 6 实现，本次只用假桌面验证。真实桌面与真实 LibreChat Agent 的端到端联调尚未进行。
- 刷新宽限只覆盖本地（LibreChat 自管）登录；OpenID 刷新路径不变。
