# Glyphscape · cfsm-theme-glyphscape

[简体中文](README.md) | [繁體中文](README.zh-TW.md) | **English**

![Glyphscape cover](docs/screenshots/cover.jpg)

A port of the Glyphscape status-page theme to **[CF-Server-Monitor](https://github.com/huilang-me/CF-Server-Monitor/)**. It keeps the header's switchable **koi pond** and **ghost realm** ASCII scenes, the dot-matrix globe, homepage latency in several styles (blocks, chart, values), cost in two currencies and history charts on the detail page, and is rebuilt around CF-Server-Monitor's public API and D1 quota rules.

## Screenshots

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/home-pond-light-overview.png" alt="Koi pond, light overview" /><br />
      <sub><b>Koi pond (light)</b>: header overview, dot-matrix globe and node grid</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/home-wraith-dark.png" alt="Ghost realm, dark homepage latency charts" /><br />
      <sub><b>Ghost realm (dark)</b>: ghost backdrop and homepage latency charts</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/settings-panel.png" alt="Display settings panel" /><br />
      <sub><b>Display settings</b>: visitors adjust their own view, admins save site-wide defaults</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/node-detail.png" alt="Node detail and latency charts" /><br />
      <sub><b>Node detail</b>: per-probe latency lines, spike trimming and zoomable time windows</sub>
    </td>
  </tr>
</table>

## Features

- **Two ASCII scenes and smooth theme switching**: koi pond (warm paper / warm ink), ghost realm (overcast / long night) or off. Admins can set the site-wide default scene from the settings menu. Switching scene or light/dark mode uses a View Transition fade and a ripple across the characters.
- **Homepage latency in several styles, with no latency history polling**:
  - **Blocks** (a 20-slot latency bar), **Chart** (a mini SVG line per route) or **Values**, laid out in **1 col** or **2 col** (a 2×2 grid).
  - With "Show Node Details on Home" on in the admin panel, the first paint shows the last 2 hours. With it off, the lines build up in memory from WebSocket `batchUpdate` pushes. Latency charts never poll `/api/history/all` from the homepage.
  - The optional "Today's traffic" feature (`show_daily_traffic`, enabled by default) reads `/api/history/all` per eligible node unless the backend snapshot provides `net_rx_daily`/`net_tx_daily` directly (in exact counter mode, only once per Beijing calendar day plus live counter diffs; in legacy rate-estimation fallback mode, refreshed every 10 minutes while visible in the foreground; concurrency capped at 4, paused when hidden, and 0 requests when disabled).
- **Three-network outbound and return route badges**:
  - Badges beside the latency rows show the China Telecom / Unicom / Mobile routes (CN2 GIA, 9929, CMIN2 and so on), coloured by class (premium / optimized / standard).
  - When the backend also reports outbound routes (China → node): an outbound that matches the return route shows once; one that differs splits the badge into "Out X | Ret Y", each half in its own route's colour, and hovering shows the city and ASN of the probe that found the outbound route. The node page lists them as separate "Outbound routes" and "Return routes" rows.
  - Where space runs short the badge falls back to "X/Y", then the return route with a dot in the outbound route's colour, then the return route alone, rather than cutting it off with "…".
  - The route fields come from the [Sa3ura/CF-Server-Monitor](https://github.com/Sa3ura/CF-Server-Monitor) fork (return routes from `route-check.sh` on the node, outbound routes from Globalping in the admin panel). Without them no badges are shown and everything else works as usual.
- **Streaming / AI unlock**:
  - Cards show a row of short tags (NF, D+, YT, GPT, Claude, Gemini, TikTok) for each service: green unlocked, amber partly (Netflix originals only, ChatGPT web only, Disney+ coming soon), grey struck through unavailable, dashed failed to check. The better of IPv4 and IPv6 is shown; hovering gives both results, the region and when it was checked.
  - The node page lists every result by service and IPv4 / IPv6. Results older than 7 days fade and are marked as possibly out of date.
  - The results come from `unlock-check.sh` on nodes of the [Sa3ura/CF-Server-Monitor](https://github.com/Sa3ura/CF-Server-Monitor) fork; anonymous visitors see them only once the admin turns on "Show unlock results publicly". Without the field nothing is shown.
- **Cards without latency probes**: **Auto** (default: Fill when some node shows latency, otherwise Tight), **Tight** (the card closes up), **Fill** (draws the node's own live upload/download chart instead) or **Ghost** (an empty skeleton in the current style).
- **Offline cards**: an offline node's figures are blurred into a skeleton, with "Offline N min" and the time it was last seen on top. Nodes not yet connected are marked separately.
- **Card and table views**. The header can show the node with the highest **CPU, memory or bandwidth**. A Ctrl / ⌘ / Shift click, a middle click, or Ctrl / ⌘ / Shift + Enter on the keyboard opens a node in a new tab (from its latency rows, straight on the Latency tab). The node name is a real link, so the browser menu can copy its address.
- **Live connection status and offline detection**:
  - When the live connection has been down for 5 seconds, a notice at the foot of the page says "Live connection lost; figures may be out of date", with a Reconnect button. When the site's session time limit pauses live updates, Resume live picks them up again.
  - A quiet connection is sent a heartbeat, and one that stops answering is dropped and reconnected. After a gap of 10 seconds or more, the node data is reloaded on reconnecting, so changes made while disconnected are not missed.
  - A node that stops reporting for over 5 minutes is shown offline without waiting for another push. With several sites, one site's connection being down does not hold back the others.
  - If the node list fails to load at first, the page says why and offers a Retry button.
- **Live detail charts**: the 10 min, 30 min and 1 h ranges keep moving with the WebSocket pushes, without extra requests to the backend. Ranges of 6 hours and more are the backend's per-period aggregates and are read only when the page opens or the range changes. Uptime breaks where the chart lines break, so a node that reports at irregular intervals is not counted as down.
- **Three UI languages**: Simplified Chinese, Traditional Chinese and English. The language follows, in order, the one the visitor picked in the admin panel (the two stay in sync), the site's default language and the browser. The admin panel's Japanese, Indonesian, French and Spanish show in English for now.
- **Follows the admin settings**: the site logo and favicon uploaded in the admin panel, the default color scheme and language, and the price, expiration and traffic quota switches under "Display Options". Supports the 1-second throttled WebSocket stream, pausing on `visibilitychange`, and all four access combinations (`is_public × turnstile_enabled`).
- **Cost in two currencies and an interactive dot-matrix globe**:
  - Nodes are grouped by country or region, with online and offline states highlighted.
  - Monthly spend and remaining value are converted to `CNY` and `USD`. Every currency symbol the admin panel offers (`$`, `¥`, `€`, `A$`, `¥JPY`, `₩`…) and every billing cycle from monthly to five years is recognised.
  - Rates update daily, first from the sources the hub's CSP allows by default (open.er-api.com, Frankfurter), at most once an hour; when every source fails, built-in rates are used.

## Install on CF-Server-Monitor

### Option 1: custom theme URL in the admin panel (same origin)

1. In the CF-Server-Monitor admin panel, `/admin#/admin` → **Appearance → Custom Theme URL**, enter:
   ```text
   https://github.com/Sa3ura/cfsm-theme-glyphscape/tree/dist
   ```
   > The Worker caches a branch URL for 1 hour. To pick up a new build at once, use the `dist` commit SHA URL each build creates (`https://github.com/Sa3ura/cfsm-theme-glyphscape/tree/<commit SHA>`).
2. If you fork this repository, pushing to `main` or `master` runs `.github/workflows/build.yml`, which builds and commits to the `dist` branch. Enable **Read and write permissions** under **Settings → Actions → General → Workflow permissions** first.

### Option 2: static hosting on GitHub Pages (cross-origin)

1. Under **Settings → Pages**, set the source branch to **`dist`**.
2. Under **Settings → Secrets and variables → Actions**, add these secrets:
   - `API_BASE`: your Worker origin (several sites comma-separated, no trailing `/`)
   - `TITLE` / `BACKGROUND_IMAGE` / `CSP_API` / `CSP_STATIC` (optional)
3. On each source site's Cloudflare Worker, add the environment variable `CORS_ALLOWED_ORIGINS` (bare origins, comma-separated).

## FAQ

- **I set a price in the admin panel, but the homepage shows no price, expiration or traffic.**
  Check that "Show Price", "Show Expiration" and "Show Traffic Quota" are on under **Settings → Display Options** in the admin panel; this theme and the hub's own frontend both follow them. Then check "Show prices and remaining" in the theme's settings panel. A node with no price shows none; a price of `-1` or `0` shows as "Free".
- **I changed a setting in the admin panel, but the homepage did not change.**
  The hub caches the server list for about 2 minutes. Reload a little later.
- **I still see the old theme after an update.**
  The Worker caches a branch URL for 1 hour. A commit SHA URL takes effect at once.
- **The homepage latency lines start over after a reload.**
  With "Show Node Details on Home" off in the admin panel, homepage latency builds up only in the open page's memory. Turn it on to show the last 2 hours on first paint.
- **The detail charts at 6 hours and more do not update by themselves.**
  Past an hour the backend stores per-period aggregates, so those ranges are read only when the page opens or the range changes. The 10 min to 1 h ranges update with the live pushes.

## Local development

```bash
npm install
npm run dev          # dev server; /api, /flags and /os-icons proxy to VITE_DEV_PROXY_TARGET
npm run typecheck    # TypeScript type check
npm test             # unit and compliance tests
npm run build        # production build (dist/ holds only index.html and assets/)
npm run validate:dist
```

> On Node 25 and later, the built-in `localStorage` breaks the tests. Run them with `NODE_OPTIONS=--no-experimental-webstorage npm test` (CI uses Node 22 and is unaffected).

## Credits

- Backend: [huilang-me/CF-Server-Monitor](https://github.com/huilang-me/CF-Server-Monitor/)
- Original theme design and globe: [Ethan2258/monitor-theme-Glyphscape](https://github.com/Ethan2258/monitor-theme-Glyphscape) (MIT License)
- Koi pond engine: [stqfdyr/ascii-pond](https://github.com/stqfdyr/ascii-pond) (MIT License)
- Ghost realm engine: [Ethan2258/ascii-ghost](https://github.com/Ethan2258/ascii-ghost) (MIT License)
