# Upstream sync

gars bot is a deployment of [LibreChat](https://github.com/LibreChat-AI/LibreChat) pinned to a stable release. It does not track upstream `main`.

## Pin

| | |
| --- | --- |
| Tag | `v0.8.9` |
| Commit | `d4e85d2205c78413ee27d631d7e3b7313556f21d` |
| Remote | `https://github.com/LibreChat-AI/LibreChat.git` |

`v0.8.9` is the newest stable tag as of 2026-12-02. `v0.8.9-rc1` is older than that tag. Release candidates are not pins.

Add the remote once in a clone:

```bash
git remote add upstream https://github.com/LibreChat-AI/LibreChat.git
git fetch upstream tag v0.8.9
```

## Why this branch is not current `main`

`origin/main` at `bb99552a252732dc4f50f37eff037982c0a7e0ba` is upstream `main`, 624 commits after `v0.8.9`. This work is branched from the tag.

A normal merge of this branch into that `main` keeps those post-release commits and does not pin the fork. After review, reset `main` to this branch. That reset is a force-push, and it is a maintainer action. This change set does not force-push `main`.

## When to take a newer release

Sync only at a stable tag (`v0.8.10`, `v0.9.0`, …). Do not merge upstream `main` or a release candidate.

1. `git fetch upstream tag vX.Y.Z`
2. Branch from the current gars branch: `git checkout -b cursor/sync-vX.Y.Z <current-gars-branch>`
3. Merge the tag: `git merge vX.Y.Z`
4. Resolve conflicts only in the files below. Prefer the tag for everything else, then re-apply a gars change that the tag overwrote.
5. Run the app, confirm the login title, the three languages, and the endpoint list.
6. Open a pull request. Do not rewrite `main` until that pull request is accepted, and do not force-push `main` from the sync branch itself.

A merge is easier to repeat than a rebase, because the fork will keep its own commits on top of each tag. Rebase onto the tag only for a branch that has not been pushed.

## Files this fork changes

Config and assets, which a tag almost never conflicts with:

- `docs/garschat/` — runbook, this file, config reference, roadmap, `librechat.yaml`, Docker override
- `.gitignore` — the two names above are ignored everywhere else, and these exceptions keep the copies under `docs/garschat/` tracked. A root `librechat.yaml` and a root `docker-compose.override.yaml` stay ignored
- `brand-assets/logo_en.svg` and `brand-assets/logo_en.png` — company English logo for the light theme. Replace `logo_en.svg` with a new file of the same name, then regenerate the PNGs (command below) and copy `logo_en.svg` to `client/public/assets/logo.svg`
- `brand-assets/logo_dark.jpg` — the supplied dark-theme logo, light artwork on a navy field. Keep this file as the source
- `brand-assets/logo_dark.png` and `client/public/assets/logo-dark.png` — that logo with the flat navy field removed, so it sits on the app's dark canvas. The mark and wordmark are not recolored
- `client/public/assets/logo.svg`
- `client/public/assets/favicon-16x16.png`
- `client/public/assets/favicon-32x32.png`
- `client/public/assets/apple-touch-icon-180x180.png`
- `client/public/assets/icon-192x192.png`
- `client/public/assets/maskable-icon.png`
- `.env.example` — `APP_TITLE`, `CUSTOM_FOOTER`, `HELP_AND_FAQ_URL`, `CONFIG_PATH`, registration comments, the Qwen, DeepSeek, and private endpoint variables, the empty `GARS_DESKTOP_MCP_TOKEN` block for the desktop bridge, and a gars note on upstream's `REFRESH_TOKEN_GRACE_MS` (it also covers the desktop refresh race)

Core files. Keep these diffs small and re-apply them by hand when a tag edits the same lines:

- `client/index.html` — document title and description, before the app boots
- `client/vite.config.ts` — PWA manifest `name` and `short_name`. The manifest is compiled into the client; env cannot change it at runtime
- `client/src/utils/documentTitle.ts` — fallback tab title before startup config loads
- `client/src/utils/__tests__/documentTitle.test.ts` — expectations for that fallback
- `client/src/utils/configuredCopy.ts` — if `customWelcome` or `CUSTOM_FOOTER` is a translation key, show it in the active language
- `client/src/components/Chat/Landing.tsx` — welcome string uses `configuredCopy`
- `client/src/components/Chat/Footer.tsx` — footer string uses `configuredCopy`. The fallback, used on the login screen because anonymous `/api/config` omits `customFooter`, is `com_ui_gars_footer` instead of the LibreChat link
- `client/src/components/Chat/__tests__/Footer.spec.tsx` — that fallback
- `client/src/components/Auth/AuthLayout.tsx` — login logo slot size (`h-48 w-48 sm:h-56 sm:w-56`) and `CHROME_REM` to match it. The logo is square and includes a wordmark, so the slot is larger than upstream's 40px bar. The image itself is upstream's `Brand/Logo` component
- `client/src/components/Brand/Logo.tsx` — bundled dark logo `assets/logo-dark.png` (`DEFAULT_DARK_LOGO`), shown under the `dark` class unless `interface.logo` / `APP_LOGO_URL` configures a light logo without a dark one, and the `gars bot` title fallback. `assets/logo.svg` is upstream's bundled default and is the gars file
- `client/src/components/Auth/Footer.tsx` — login and registration footer is `com_ui_gars_footer`. Upstream used this bar only for privacy and terms links, which this deployment does not publish
- `client/src/components/OAuth/Shell.tsx` — same logo slot, rendering `Brand/Logo`
- `client/src/locales/en/translation.json`
- `client/src/locales/zh-Hans/translation.json`
- `client/src/locales/vi/translation.json`
- `api/server/index.js` — mounts the bridge MCP router before the app-wide 3 MB JSON parser, passes `requireJwtAuth` to the bridge API router, and attaches the WebSocket upgrade handler after `configureServerTimeouts(server)`.
- `api/server/controllers/auth/LogoutController.js` — disconnects the authenticated user's desktop after processing the logout tokens. `LogoutController.spec.js` covers local and OpenID logout.
- `api/models/index.js` — wraps the exported `deleteAllUserSessions` so password reset, account deletion, bans, and other callers share the same bridge teardown.
- `packages/api/src/middleware/ban.ts`, `api/cache/banViolation.js`, and `api/server/middleware/checkBan.js` — scope non-browser User-Agent bans to the identified user, including when caching the ban, so a scripted request cannot lock out other users on a shared IP. `banViolation.spec.js` and `checkBan.spec.js` cover the policy.
- `packages/api/src/auth/sessionRevocation.ts` and `packages/api/src/auth/index.ts` — typed revocation callback and its export. Run `npm run build:api` before running the backend or its focused tests.
- Refresh rotation grace (the chat page and the desktop share one refresh cookie). Since the 2026-12-11 sync this is upstream's own mechanism (#18957: compare-and-set rotation, last ten replaced hashes, `REFRESH_TOKEN_GRACE_MS`, default 60 s); the local `findRotatedSession` / `issueAccessToken` / `REFRESH_TOKEN_ROTATION_GRACE_MS` implementation was dropped in its favour. `packages/api/src/auth/localRefresh.grace.spec.ts` keeps the desktop scenarios against the upstream API.

Keys added or edited in those three locale files only: `com_auth_welcome_back`, `com_auth_create_account`, `com_ui_gars_welcome`, `com_ui_gars_footer`. Other languages fall back to English for the two new keys.

New files for the desktop bridge, which a tag does not touch: `api/server/services/DesktopBridge/` (module, `tools.schema.json`, `cluster.js` and `redisStore.js` for Redis mode, and `__tests__/`), `api/test/services/desktopBridgeHarness.js`, `api/test/services/desktopBridgeMemoryStore.js`, `scripts/desktop-bridge-fake-desktop.js`, `scripts/desktop-bridge-dump-tools.mjs`, and `docs/garschat/DESKTOP-BRIDGE.md`. Re-check their upstream contracts after a sync. `{{LIBRECHAT_USER_ID}}` in YAML MCP `headers` forces a per-user connection (`requiresUserScopedConnection` in `packages/api/src/mcp/utils.ts`). The bridge also uses `requireJwtAuth` (`api/server/middleware`), `limiterCache`, `registerShutdownTask`, `cacheConfig`, `ioredisClient` and `createIoRedisSubscriber` from `@librechat/api`, and the `ws` and `@modelcontextprotocol/sdk` dependencies.

## Regenerating icons

From a machine with Node, after replacing `brand-assets/logo_en.svg`:

```bash
cd /tmp && npm install @resvg/resvg-js
```

Render the SVG at 16, 32, 180, 192, and 512, on a white square, with the artwork inset about 8 percent so a mask does not clip the wordmark. Write those PNGs to the `client/public/assets/` names listed above, and write the 512px render to `brand-assets/logo_en.png`. Copy the SVG to `client/public/assets/logo.svg`. Do not recolor the artwork. Favicon and PWA icons stay on that light mark. The dark logo is a login image, not an icon.

After replacing `brand-assets/logo_dark.jpg`, rebuild `logo_dark.png`. The field is the flat navy sampled from the corners (about `11 18 34`). Pixels within a small distance of that color become transparent, which drops the JPEG noise and the field. Pixels far from it keep their original color. The band between is a short fade, with the navy mixed out of the fringe so the edge does not pick up a blue rim on the near-black canvas. Crop to the remaining artwork with a little padding so the glow is not cut off. Keep the aspect ratio. Copy the PNG to `client/public/assets/logo-dark.png`. Do not recolor the mark or the wordmark.

## Conflict rules

- Take the tag's version of any file not in the list above.
- In a listed core file, take the tag's structure and put the gars string or the `configuredCopy` call back. Do not carry a larger fork of the component.
- In `.env.example`, keep upstream's new variables and put back `APP_TITLE=gars bot`, `CUSTOM_FOOTER=com_ui_gars_footer`, `CONFIG_PATH=./docs/garschat/librechat.yaml`, and the empty `QWEN_*`, `DEEPSEEK_*`, and `PRIVATE_*` keys.
- Never commit `.env`, API keys, or `docker-compose.override.yaml`.

## What stays out of the fork

Do not copy or modify the LibreChat Admin Panel. It is AGPL-3.0. The stock `docker-compose.yml` references that image. `docs/garschat/docker-compose.override.yaml` assigns it a profile so a normal `docker compose up` does not start it. Do not vendor the panel into this repository.

## Sync log

### 2026-12-11 — merge of upstream `main`

By maintainer decision this sync merged upstream `main` rather than a stable tag: `upstream/main` at `0587a819f4e5b535166fdb20699fe8c179679426` (1264 commits after `v0.8.9`), merged into `chore/merge-upstream-20261211` with a real merge commit. Backup of the previous head: `backup/pre-upstream-20261211`.

- Conflicts (14): `.env.example`, `api/models/index.js`, `api/server/index.js`, `api/server/controllers/AuthController.js`, `client/src/components/Auth/AuthLayout.tsx`, `client/src/components/OAuth/Shell.tsx`, `client/src/locales/en/translation.json`, `packages/api/src/auth/index.ts`, `packages/api/src/auth/localRefresh.ts`, `packages/api/src/middleware/ban.ts`, `packages/data-schemas/src/methods/{index,session}.ts`, `packages/data-schemas/src/{schema,types}/session.ts`.
- Refresh grace: upstream shipped the same fix, so the session, refresh handler, `AuthService.js` and `AuthController.js` take upstream; `REFRESH_TOKEN_ROTATION_GRACE_MS` is replaced by `REFRESH_TOKEN_GRACE_MS`.
- Logo: upstream added `client/src/components/Brand/Logo.tsx` (configurable `interface.logo`); the gars slot size stays in `AuthLayout.tsx` / `OAuth/Shell.tsx` and the dark logo moved into `Logo.tsx`.
- Desktop bridge wiring (`api/server/index.js`, `api/models/index.js`, `packages/api/src/auth/index.ts`) and the non-browser ban scope (`ban.ts`) were kept beside upstream's additions.

