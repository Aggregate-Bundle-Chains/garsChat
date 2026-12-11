# Configuration

Values live in `.env` (from `.env.example`) and in `docs/garschat/librechat.yaml` (`CONFIG_PATH`). Names only. Do not put real keys in git. An empty assignment means the variable is present and blank.

## Product

| Name | Role |
| --- | --- |
| `APP_TITLE` | Document title, startup config `appTitle`, and the login logo alt text. The value is `gars bot` in every language. |
| `CUSTOM_FOOTER` | Footer under the welcome screen and in a conversation. Set to the translation key `com_ui_gars_footer` so English, 简体中文, and Tiếng Việt each supply a string. Any other value is shown as written. |
| `HELP_AND_FAQ_URL` | Account-menu help link. `/` hides it. Empty falls back to the upstream LibreChat help site. Set the company URL when one exists. |
| `CONFIG_PATH` | Path to `docs/garschat/librechat.yaml`. |

`com_ui_gars_welcome` is the welcome heading. It is referenced from the yaml file, not from an environment variable. Edit it in `client/src/locales/en/translation.json`, `zh-Hans`, and `vi`.

## Login

| Name | Role |
| --- | --- |
| `ALLOW_EMAIL_LOGIN` | Email and password sign-in. On. |
| `ALLOW_REGISTRATION` | Open self-signup. On for the demo. Set `false` and use `npm run create-user` when an admin should create every account. |
| `ALLOW_UNVERIFIED_EMAIL_LOGIN` | Sign-in without a confirmation email. On, because no mail server is configured. Turn off after SMTP is set. |
| `ALLOW_SOCIAL_LOGIN` | GitHub, Google, Discord, Facebook, Apple, OpenID, and SAML buttons. Off. |
| `ALLOW_SOCIAL_REGISTRATION` | Creating an account from a social login. Off. |
| `registration.socialLogins` | In the yaml file. Empty list, so provider buttons stay off even if a client id is filled in later. |
| `registration.allowedDomains` | Commented in the yaml file. Uncomment and list domains (for example the company domain) to reject other addresses at signup. This does not disable registration; pair it with a review of `ALLOW_REGISTRATION`. |

JWT and credential fields (`JWT_SECRET`, `JWT_REFRESH_SECRET`, `CREDS_KEY`, `CREDS_IV`) may stay blank in local development. The server writes temporary values to a gitignored temp env file. Set unique persistent values before any shared deployment.

## Violation bans

`NON_BROWSER_VIOLATION_SCORE` defaults to `20` points for an unrecognized User-Agent. With `BAN_VIOLATIONS` enabled, crossing a `BAN_INTERVAL` threshold bans only the identified account, and requests without a user ID create no ban.

## Endpoints

Built-in providers read their keys from the environment. `user_provided` is not a key. It lists the endpoint and prompts each signed-in person. A blank value hides the endpoint.

| Name | Role |
| --- | --- |
| `OPENAI_API_KEY` | OpenAI. `user_provided` in the example. |
| `ANTHROPIC_API_KEY` | Anthropic. `user_provided` in the example. |
| `GOOGLE_KEY` | Google Gemini. `user_provided` in the example. |

Model ids for those three are listed under `endpoints.openAI`, `endpoints.anthropic`, and `endpoints.google` in the yaml file. The lists are not fetched from the providers. They hold each provider's newest models: OpenAI `gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-6-luna`; Anthropic `claude-fable-5-2`, `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`; Google `gemini-4-neon`, `gemini-4-hydrogen`, `gemini-4-argon`, `gemini-3.8-flash`.

`interface.modelSelectAgents: false` keeps agents out of the model selector, so it lists models only. People open agents from the sidebar: the Agent Marketplace (its "My agents" filter shows their own), agents pinned to the chat list, and Workspace > Agents to create and edit them. A chat already using an agent still shows that agent in the selector button. Set it to `true` (the LibreChat default) to list agents in the selector again.

Custom endpoints read the key and base URL from the environment. The example leaves the keys blank. The base URLs are public hosts, not secrets. A chat with a blank key fails authentication. That is expected.

| Name | Role |
| --- | --- |
| `QWEN_API_KEY` | DashScope key. Empty. |
| `QWEN_BASE_URL` | DashScope compatible mode. China host in the example. The Singapore host is `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`. |
| `DEEPSEEK_API_KEY` | DeepSeek key. Empty. |
| `DEEPSEEK_BASE_URL` | DeepSeek OpenAI-compatible root. |
| `PRIVATE_API_KEY` | Key for a private OpenAI-compatible server. Empty. |
| `PRIVATE_BASE_URL` | vLLM, Ollama, or another server. The example points at `http://127.0.0.1:8000/v1`. Change the host and port to match the server. The model id in the picker is `local-model` until the yaml list is edited to the server's id. |

Qwen models in the yaml file: `qwen3.8-max`, `qwen3.7-plus`, `qwen3.8-flash` (titles use `qwen3.8-flash`). DeepSeek: `deepseek-flash`, `deepseek-v4-pro`, with `max_tokens: 65536` (DeepSeek's default without it is 8K output, too short for long documents). Fetch is off, so the names stay visible without a successful provider call.

## SSO placeholders

Not enabled. Leave them empty until the SSO phase in [ROADMAP.md](./ROADMAP.md).

OpenID Connect: `OPENID_CLIENT_ID`, `OPENID_CLIENT_SECRET`, `OPENID_ISSUER`, `OPENID_SESSION_SECRET`, `OPENID_SCOPE`, `OPENID_CALLBACK_URL`, `OPENID_BUTTON_LABEL`.

SAML: `SAML_ENTRY_POINT`, `SAML_ISSUER`, `SAML_CERT`, `SAML_CALLBACK_URL`, `SAML_SESSION_SECRET`.

LDAP: `LDAP_URL`, `LDAP_BIND_DN`, `LDAP_BIND_CREDENTIALS`, `LDAP_USER_SEARCH_BASE`.

Filling a client id does not by itself turn social login on. `ALLOW_SOCIAL_LOGIN` and `registration.socialLogins` stay closed until that phase is implemented.

## Search and data

| Name | Role |
| --- | --- |
| `MONGO_URI` | MongoDB. Required. |
| `MEILI_HOST` | Meilisearch. Optional. Unset or unreachable: chat works, conversation search fails. |
| `MEILI_MASTER_KEY` | Must match the Meilisearch process when search is on. |

## Desktop file bridge

The gars bot desktop app can expose folders the user granted on their own computer. The desktop dials out to this server over WebSocket; the server never connects to the user's PC. Protocol, security model, and limits: [DESKTOP-BRIDGE.md](./DESKTOP-BRIDGE.md).

| Name | Role |
| --- | --- |
| `GARS_DESKTOP_MCP_TOKEN` | Backend-only secret, at least 16 characters. LibreChat's MCP client sends it to `/api/desktop-bridge/mcp`. Empty in the example, which disables that endpoint (503) and leaves `Local files - desktop` without a working connection. Generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` and put it only in `.env`. |
| `GARS_DESKTOP_BRIDGE_CALL_TIMEOUT_MS` | Optional. Per tool call timeout. Default `300000`. |
| `GARS_DESKTOP_BRIDGE_MAX_PAYLOAD_BYTES` | Optional. WebSocket frame and MCP body limit. Default 16 MiB. |
| `mcpServers.gars-local-fs` | In the yaml file. Points LibreChat's MCP client at the backend's own `http://127.0.0.1:3080/api/desktop-bridge/mcp`. `{{LIBRECHAT_USER_ID}}` in `headers` makes the connection per user. Change the URL if the API listens on another host or port. |
| `mcpSettings.allowedAddresses` | In the yaml file. `127.0.0.1:3080`, the SSRF exemption for that URL. Keep it in step with the URL. |
| `USE_REDIS`, `REDIS_URI`, `REDIS_KEY_PREFIX`, `USE_REDIS_CLUSTER`, `REDIS_CA` … | The existing LibreChat Redis settings. With `USE_REDIS=true` the bridge shares tickets and desktop ownership across API replicas and forwards tool calls to the replica that holds the desktop's WebSocket. Off (the default): everything stays in one process, as before. |
| `DOMAIN_CLIENT` / `DOMAIN_SERVER` | A path in these URLs (for example `https://example.com/gars`) is the deployment sub-path. The ticket's `wsPath` includes it, and the WebSocket is accepted with and without it. |
| `REFRESH_TOKEN_GRACE_MS` | Optional (upstream variable). How long a just-rotated refresh token still answers a concurrent refresh (access token only, no new cookie). Default `60000`; `0` turns the grace off. Replaces the earlier local `REFRESH_TOKEN_ROTATION_GRACE_MS`, which is no longer read. |

Without Redis the ticket, connection, and pending-call state is per process: run one API process. With Redis, see the multi-instance section in DESKTOP-BRIDGE.md.

## Admin Panel

Do not set `ADMIN_PANEL_SESSION_SECRET` or start the `admin-panel` compose service. That panel is AGPL-3.0 and is not part of this product. See [RUN.md](./RUN.md).
