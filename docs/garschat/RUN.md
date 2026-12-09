# Run gars bot

gars bot is this repository, pinned to LibreChat `v0.8.9`. Two ways to run it are below. The branded client (logo, languages, PWA name) is in this source tree. The image named in `docker-compose.yml` (`registry.librechat.ai/librechat-ai/librechat-dev:latest`) is upstream and does not contain those changes, so Docker has to build the local `Dockerfile`.

Copy the environment once:

```bash
cp .env.example .env
```

`.env` is gitignored. Leave the API keys empty. `user_provided` on OpenAI, Anthropic, and Google is not a secret: it lists the endpoint and asks each person for a key.

## Docker Compose

Requires Docker Compose v2. The dev machines that will not have Docker should use the next section instead.

```bash
cp docs/garschat/docker-compose.override.yaml docker-compose.override.yaml
docker compose up -d --build mongodb meilisearch rag_api vectordb api
```

The override builds `garschat:local` from `Dockerfile` and mounts `docs/garschat/librechat.yaml` at the `CONFIG_PATH` from `.env`. It also puts the Admin Panel on a profile named `do-not-start`. Do not run `docker compose --profile do-not-start up`. That panel is AGPL-3.0 and is not part of gars bot.

`Dockerfile` uses Node 24. The first build installs dependencies and compiles the client. Later starts reuse the image.

Open `http://localhost:3080`. Meilisearch is included here. Conversation search uses it. The API still serves chat if Meilisearch is stopped, and search returns an error until it is back.

Stop:

```bash
docker compose stop
```

## Windows, without Docker

Node.js 22 or newer (the Docker image uses Node 24), npm 11, and MongoDB Community Server. Meilisearch is optional.

1. Install [MongoDB Community](https://www.mongodb.com/try/download/community) and start it. The default `.env` URI is `mongodb://127.0.0.1:27017/LibreChat`. No MongoDB user is required for a local `mongod --noauth` (or a Windows service with auth disabled).
2. Install Node 22+ and enable the npm version this repo pins:

   ```bash
   corepack enable
   corepack prepare npm@11.13.0 --activate
   ```

3. From the repository root:

   ```bash
   cp .env.example .env
   npm ci
   npm run frontend
   npm run backend
   ```

   `npm run frontend` builds the shared packages and the client. `npm run backend` serves the API and the built client on port 3080.

4. Meilisearch is optional. `.env.example` sets `MEILI_HOST=http://0.0.0.0:7700`. Without a server on that port, chat still loads and conversation search fails. To silence it, comment out `MEILI_HOST` or run Meilisearch separately and set `MEILI_MASTER_KEY` to the same value in both places.

`npm run backend:dev` and `npm run frontend:dev` are the watch-mode equivalents after the packages have been built once.

## First login

Registration is open. Open `http://localhost:3080/register`, create an email and password account, and sign in. Social buttons are off. No mailbox is required: `ALLOW_UNVERIFIED_EMAIL_LOGIN=true`.

To close registration, set `ALLOW_REGISTRATION=false` in `.env` and create accounts with:

```bash
npm run create-user
```

Domain limits are in [CONFIG.md](./CONFIG.md).

## Language

After sign-in: Settings (the account menu) → General → Language. English, 简体中文 (`zh-Hans`), and Tiếng Việt (`vi`) ship with LibreChat and include the gars bot welcome, login, and footer strings. Other LibreChat languages still appear in the list; their missing gars bot keys fall back to English.

## Endpoints

The model picker lists OpenAI, Anthropic, Google, Qwen, DeepSeek, and Private, plus the built-in Agents entry. A chat without a real key fails with an authentication error from the provider. That is expected. Put keys only in `.env`, never in git.

## Desktop file bridge

Optional. Lets an agent use folders granted in the gars bot desktop app.

1. Generate a secret and set `GARS_DESKTOP_MCP_TOKEN` in `.env` (see [CONFIG.md](./CONFIG.md#desktop-file-bridge)).
2. Restart the backend. `docs/garschat/librechat.yaml` already declares `gars-local-fs`.
3. Sign in to the desktop app against this server. It requests a ticket and connects to `/api/desktop-bridge/ws`. `GET /api/desktop-bridge/status` shows whether your desktop is connected.
4. In an agent, enable the `Local files - desktop` MCP server and ask it to list allowed directories.

Without a connected desktop the tools are still listed, and every call returns "No gars bot desktop is connected for this account." A reverse proxy must pass WebSocket upgrades for `/api/desktop-bridge/ws` (or `{sub-path}/api/desktop-bridge/ws` when `DOMAIN_CLIENT` has a path). Several API replicas need `USE_REDIS=true`; one process needs nothing extra. Details and a fake desktop for testing: [DESKTOP-BRIDGE.md](./DESKTOP-BRIDGE.md).

## Logo

The login and OAuth header use `client/public/assets/logo.svg`, copied from `brand-assets/logo_en.svg`. Favicon and PWA icons are the PNGs next to it. Swapping the mark is described in [UPSTREAM.md](./UPSTREAM.md).
