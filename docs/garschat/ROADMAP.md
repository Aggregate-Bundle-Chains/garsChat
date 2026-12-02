# Roadmap

Phase 1 is the branded chat UI: LibreChat `v0.8.9`, email login, English, 简体中文, and Tiếng Việt, and the model endpoints in `docs/garschat/librechat.yaml`. Nothing in this file is built yet.

The product name on screen is **gars bot**. The repository and this folder stay `garsChat` and `docs/garschat`.

Markets:

- China: private deployment, domestic models, Feishu, DingTalk, WeCom, and SSO.
- Vietnam and Singapore: English and Vietnamese, Slack, Teams, WhatsApp, Telegram, Zalo, Google Workspace, and Microsoft 365.

## Architecture

gars bot stays the main UI. DeepSeek Harness, if it is adopted later, is an execution engine behind that UI. It does not replace the chat shell, the login page, or the channel adapters.

Do not build the Vietnam and Singapore portal on WeKnora alone. WeKnora can be one knowledge or retrieval component. The portal still needs the channel, identity, and office-suite pieces below, and those are not WeKnora features.

Prefer configuration, brand assets, and separate MCP servers over patches to LibreChat. Do not vendor the LibreChat Admin Panel. It is AGPL-3.0, and a closed-source shipment cannot absorb it.

Sync LibreChat only at stable tags. The procedure is [UPSTREAM.md](./UPSTREAM.md).

## Knowledge base: RAGFlow

Use RAGFlow as the knowledge base for office documents, not LibreChat's built-in file search as the system of record.

- Run RAGFlow beside gars bot. Connect it as a retrieval service the agent calls, ideally through an MCP server or the existing RAG HTTP API, so the chat UI does not fork a second knowledge UI.
- Keep tenant documents in the customer's deployment. China deployments stay on the private network. Vietnam and Singapore can use the same shape in their own region.
- Ingestion, parsing, and citation stay in RAGFlow. gars bot shows the answer and the citation. It does not reimplement chunking.
- Decide one index per office (or per tenant) before the first pilot, including who can upload and who can query.

## Google Workspace

Use the official Google Workspace remote MCP, as documented by LibreChat:

https://www.librechat.ai/docs/mcp_servers/google_workspace

It covers Gmail, Drive, Calendar, People, and Chat, with per-user OAuth. It is a Google Developer Preview. It does not list Docs, Sheets, or Meet. Do not claim those three work through this server. If a pilot needs Docs or Sheets, that is a separate connector, tracked on its own, and it is not part of this MCP.

Per-user OAuth means each employee connects their own Google account. Do not put a shared workspace refresh token in `.env`.

Microsoft 365 is the parallel track for offices that are not on Google. It is not covered by the Google MCP. Plan an M365 connector (mail, calendar, files) the same way: per-user OAuth, separate MCP, no secrets in git.

## Office agent

An office agent is a LibreChat agent configured for the customer's daily work, not a new chat application.

- Instructions and tools for mail, calendar, files, and the knowledge base.
- Model routing: Qwen or the private endpoint for China; OpenAI, Anthropic, Gemini, or DeepSeek for Vietnam and Singapore. The Phase 1 endpoints are the slots. Keys are still the customer's.
- The agent runs inside gars bot. A later execution engine (including DeepSeek Harness) may run a tool call. The person still types in gars bot.

## Channels

Overseas, via OpenClaw:

- Slack
- Microsoft Teams
- WhatsApp
- Telegram
- Zalo, experimental only. There is no Zalo Official Account path in this plan. Do not promise OA delivery.

Domestic IM, via LangBot or OpenClaw, whichever fits the customer's existing bots:

- Feishu
- DingTalk
- WeCom

The channel process is a separate service. It authenticates the employee back to the same gars bot account. It does not embed a second UI. LibreChat's own channel gateway remains available for Slack where it already fits; OpenClaw is the plan for the wider set, including the networks the gateway does not cover.

## SSO

Phase 1 is email and password, with OpenID, SAML, and LDAP variables left empty. See [CONFIG.md](./CONFIG.md).

Later:

- China: the customer's IdP, typically OIDC or LDAP against the office directory. Feishu or DingTalk login only if that IdP is the one the customer already uses.
- Vietnam and Singapore: OIDC against Google Workspace or Microsoft Entra.

Turn social login on only for the providers the customer actually uses. Keep `registration.allowedDomains` aligned with the IdP's email domain so a social button cannot create an outsider account.

## Industry tools

GARS and the rest of the remote-sensing toolchain (imagery, tasking, internal data services) attach as MCP tools or HTTP actions on the office agent. They are customer systems. This repository does not reimplement them and does not call a vendor to provision them.

Each tool gets a name, an owner, and a network rule (private deployment only, or reachable from the Vietnam/Singapore host). Credentials stay in the deployment environment.
