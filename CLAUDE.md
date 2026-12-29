# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A React 19 + Vite 6 + Tailwind 4 single-page **theme** for [CF-Server-Monitor](https://github.com/huilang-me/CF-Server-Monitor/) (a Cloudflare Worker + D1 server-monitoring backend). The repo ships no backend: the built `dist/` (`index.html` + `assets/` only) is served by the Worker as a custom theme, or hosted statically on GitHub Pages and pointed at one or more Worker origins. README and UI strings are Chinese.

## Commands

```bash
npm run dev            # Vite on :5173; proxies /api (incl. WS), /flags, /os-icons to VITE_DEV_PROXY_TARGET (default https://localhost:8787)
npm run typecheck      # tsc --noEmit (strict, noUnusedLocals/Parameters)
npm test               # vitest run (all tests)
npx vitest run src/lib/format.test.ts        # single file
npx vitest run -t "tri-state"                # single test by name
npm run build          # vite build -> dist/
npm run build:github-page   # vite build + inject <meta name="apiBase|cspApi|cspStatic">, <title>, background from env/.env
npm run validate:dist  # MUST pass; see "Compliance guardrails"
```

CI (`.github/workflows/build.yml`) runs typecheck → test → build (GitHub Pages variant if any of `API_BASE/TITLE/BACKGROUND_IMAGE/CSP_API/CSP_STATIC` secrets are set) → `validate:dist`, then commits `dist/` onto the `dist` branch on every push to `main`. Don't commit `dist/` on `main`.

`.oxlintrc.json` exists but oxlint is not a dependency and there is no lint script; run `npx oxlint` ad hoc if needed (`src/vendor/**` is ignored).

Tests default to the Node environment; tests touching `document`/`localStorage` need the `// @vitest-environment jsdom` pragma at the top (see `src/__tests__/compliance.test.ts`). On Node ≥ 25 the built-in `localStorage` global shadows jsdom's and every compliance test fails with `Cannot read properties of undefined (reading 'clear')`; run with `NODE_OPTIONS=--no-experimental-webstorage` (CI uses Node 22 and is unaffected).

## Compliance guardrails (enforced by `scripts/validate-dist.mjs` and `src/__tests__/compliance.test.ts`)

The theme must respect the backend's public API surface and D1 quota. `validate:dist` scans every non-test file under `src/` (excluding `vendor/` and `__tests__/`) and fails if:

- any `/api/...` literal is not one of `/api/config`, `/api/servers`, `/api/server`, `/api/history/all`, `/api/ws`, `/api/theme_options`;
- it contains `/admin/api`, `/updateDatabase`, `/clearHistory`, `/api/rpc2`, `save_settings`, `/api/me`, `/api/nodes`, `/api/themes/`;
- `setInterval` appears anywhere except `src/lib/cfsmWs.ts` (the 1 s WS render throttle). No REST polling — live data comes only from the WebSocket.
- `dist/` contains anything other than `index.html` and `assets/` (hence `publicDir: false` and inline/bundled assets).
- `index.html` lacks exactly one `<link rel="icon">` marked `data-glyphscape-icon="1"`, read as the hub reads it (`<link\b[^>]*>`). A plugin in `vite.config.ts` writes the koi icon there, so the browser never probes `/favicon.ico` (behind Cloudflare Access that returns the sign-in page's icon); the hub swaps in the admin's favicon by replacing that tag.

Other invariants the compliance test locks in:
- `/api/history/all` only accepts hours in `ALLOWED_HISTORY_HOURS` (`cfsmApi.ts`); latency views never poll it from the homepage. The optional homepage `show_daily_traffic` feature reads `/api/history/all` per eligible node (0 calls when disabled or when snapshot provides `net_rx_daily`/`net_tx_daily`; once per Beijing day in `exact` counter mode; 10-minute foreground refresh in legacy `estimated` fallback; concurrency 4, paused when hidden).
- Ping/loss values are tri-state: `false` (or `''`/`'false'`) = probe hidden, `null` = timeout (kept in legend), `0` = a valid 0 ms reading. Don't collapse these with truthiness checks. A probe whose live ping and loss both read `false` (or, when REST omitted them, the window's last point) was turned off by the admin and leaves the card at once, old window points or not (`isProbeDisabled` in `CardPing.tsx`); both must be `false`, as an agent may report ping without loss.
- WS `batchUpdate` payloads are partial; `mergeServerMetrics` must keep unspecified fields (including `route_ct/cu/cm`, `route_go_ct/cu/cm`, `route_go_meta` and `unlock_meta`) and normalize second-precision timestamps to ms.
- Auth: 401 clears the JWT, 403 clears Turnstile cache, without reload loops. All four `is_public × turnstile_enabled` combinations must work.

## Architecture

Data flows backend → raw `Server` (`src/types/cfsm.ts`, backend shape, MB units, string flags) → adapter → Glyphscape `Node` (`src/lib/api.ts`, bytes, normalized currency/billing/country) → components.

- **`lib/cfsmConfig.ts`** — resolves API base(s): `<meta name="apiBase">` (comma-separated, multi-site) or same origin. Everything is multi-site aware; servers carry `_apiBase` and node ids are keyed by base + id.
- **`lib/cfsmHttp.ts`** — fetch wrapper: JWT / Turnstile headers, localStorage token keys (`STORAGE_KEYS`), 401/403 handling.
- **`lib/cfsmApi.ts`** — the only place endpoints are called: `loadSiteConfigsOnce` (cached `/api/config` per base), `fetchAllServers`, `fetchServerDetail`, `fetchServerHistory`, `saveThemeOptions`.
- **`lib/cfsmWs.ts`** — `CfsmWsManager`: one socket per base, exponential backoff, buffers `batchUpdate` and flushes at most once per second, pauses on `visibilitychange` hidden, honors `frontend_ws_timeout_minutes`. A socket quiet for 30 s is sent `{"type":"ping"}` (the hub auto-answers `pong` without waking its DO); one silent 75 s is replaced as if closed. `onLiveTick` ages only the nodes an open socket covers. Also `mergeServerMetrics` (incremental merge + sliding latency window) and `preserveLiveLatencyWindow` (keeps WS-accumulated ping points across snapshot reloads when the backend's `show_three_net_details` is off).
- **`lib/cfsmAdapter.ts`** — `serverToNode`, `mapHistoryToGlyphscape`, unit/currency/carrier normalization. Carrier names come from site config (`custom_ct_name` etc.).
- **`lib/api.ts`** — `Node`/`Metrics` types and the `useCfsmNodes` hook that orchestrates snapshot load → WS start → merge → `serverToNode`, reusing unchanged `Node` objects (`reuseNodes`) to limit re-renders.
- **`lib/config.ts`** — theme display `Config`. Effective config = `sanitizeConfig({...siteConfig.theme_options, ...localPrefs})`. Visitors' changes go to localStorage (`glyphscape:local_prefs`); when `/api/config` reports `authorization`, the settings menu can save site-wide defaults via `/api/theme_options`. Adding a setting means updating the `Config` type, `DEFAULTS`, a normalizer in `sanitizeConfig`, the `GlyphscapeThemeOptions` type, and a control in `components/SettingsMenu.tsx`.
- **`App.tsx`** — bootstraps site configs and auth gates (`components/AuthGates.tsx`), hash routing (`#/server/<id>?tab=...`; `NodeDetail` is lazy-loaded), color mode, scene choice, filters, card/table layout. Many UI prefs live in `glyphscape:*` localStorage keys; `main.tsx` reads some of them synchronously before first paint to set `dark`/`wraith` classes.
- **Homepage latency** (`components/CardPing.tsx`): `buildNodeProbeLines` / `alignProbeLineForBlocks` produce per-carrier lines rendered as 20-slot blocks, a mini SVG chart, or numbers (`ping_style`). Which carriers: `ping_probes` is empty (the first four), `*` (all, up to the hub's eight), or probe keys picked in the settings panel (`ct,cu,node_1`; hand-written names still match), drawn in the order listed; keys before `*` (`bd,ct,*`) put those first and the rest after, which is how the panel saves a reordered All; the table names at most four and counts the rest. With `show_three_net_details` on, the server snapshot supplies the window; otherwise the series is built only from live WS samples in memory. A card with no probes follows `empty_ping_mode`: `info` draws the node's own throughput from `speedHistory` (`nodeThroughput` in `lib/api.ts`, the same in-memory WS samples as the hero chart), `placeholder` draws an empty skeleton of the current style/layout, and the default `auto` is resolved in `App.tsx` (`info` when any node has latency, else `compact`).
- **i18n** (`lib/i18n.ts`, `src/locales/`): UI strings are written as Simplified Chinese and wrapped in `t("…")` (with `{name}` params); that text is the key into the `en` / `zh-TW` tables (`a||b` = singular||plural by `{n}`). Module-level labels use `tk("…")` and are translated at render with `t(label)`. Language = visitor's `language_preference` (the admin panel's own localStorage key, so they stay in sync; the settings panel writes it too) → `/api/config` `default_language` → browser; ja/id/fr/es fall back to English. Hero and `<main>` are keyed on the language in `App.tsx` so memoised parts re-render. `src/__tests__/i18n.test.ts` fails on any Chinese left outside `t`/`tk` (allowlist in `i18nScan.ts`) and on keys missing from or unused in either table.
- **Header scenes** — `SceneStage` cross-fades between `Pond` (koi, `lib/pond.ts`) and `Realm` (ghost, `lib/realm.ts`), which lazily import vendored canvas engines from `src/vendor/ascii-pond` and `src/vendor/ascii-ghost` (third-party MIT code; plain JS with `.d.ts` shims — avoid editing, see `THIRD_PARTY_NOTICES.md`).
- **Detail charts** (`components/NodeDetail.tsx`): history is read once per node/range/retry. At ranges up to an hour (`isLiveRange`), `lib/liveHistory.ts` carries it on with the WS samples taken since the page opened, one point per history `step`, trimmed to the range — the hub keeps raw report rows there. Past an hour the hub keeps one row per `long_history_points` slice (minutes to hours wide), so those ranges stay as read. `Plot` keeps the hovered row as a time, so the moving rows don't shift the cursor.
- **Other lib modules**: `globe.ts`/`land.ts` (dot-matrix globe), `cost.ts`/`rates.ts` (CNY/USD conversion; live rates fetched from public FX sources and cached), `routeType.ts` (three-net route badges like CN2 GIA / 9929 / CMIN2 → tier; `route_*` is the return route, `route_go_*` the outbound route that only the Sa3ura hub fork sends — upstream has neither, so every route field is optional and a hub without outbound routes must render exactly as before), `unlock.ts` (streaming / AI unlock results from the fork's `unlock_meta`, shown as a card strip and a detail table; absent on upstream hubs and, unless the admin turns on show_unlock, for anonymous visitors; `parseUnlock` caches by string so unchanged nodes stay reusable), `format.ts` (`osName` shortens vendor OS names for cards), `filter.ts`, `osIcon.ts` (the hub's `/os-icons/` keyword table, copied from its `osIcon.js`; OS logos are never bundled), `siteLogo.ts` (picks up the Worker-injected favicon/logo from the initial DOM, skipping the theme's own marked icon), `sceneIcons.ts` (the koi / ghost / plain icons, shared with `vite.config.ts`; written with no `"`, `<` or `>` so they sit in an HTML attribute and the hub's tag match stays whole).

Path alias `@/` → `src/`.
