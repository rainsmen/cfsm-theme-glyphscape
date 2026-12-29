# 字景 · cfsm-theme-glyphscape

**简体中文** | [繁體中文](README.zh-TW.md) | [English](README.en.md)

![字景 · Glyphscape 封面](docs/screenshots/cover.jpg)

为 **[CF-Server-Monitor](https://github.com/huilang-me/CF-Server-Monitor/)** 移植的「字景 · Glyphscape」状态页主题：保留页首可切换的 **锦鲤池塘** / **幽灵鬼域** 双字符场景、点阵地球仪、首页多样式三网延迟展示（色块 / 折线 / 数值）、双币种成本折算与详情页历史图表，并面向 CF-Server-Monitor 公开接口与 D1 配额策略完成原生重构。

## 界面预览

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/home-pond-light-overview.png" alt="锦鲤池塘 · 浅色总览" /><br />
      <sub><b>锦鲤池塘（浅色）</b> — 页首总览、点阵地球仪与节点网格</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/home-wraith-dark.png" alt="幽灵鬼域 · 深色主页延迟曲线" /><br />
      <sub><b>幽灵鬼域（深色）</b> — 幽灵背景与首页三网延迟折线</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/settings-panel.png" alt="显示偏好设置面板" /><br />
      <sub><b>显示偏好面板</b> — 支持访客本地调节与管理员全站默认保存</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/node-detail.png" alt="节点详情与网络延迟图表" /><br />
      <sub><b>节点详情页</b> — 多探针延迟折线、削峰与时间窗口缩放</sub>
    </td>
  </tr>
</table>

## 特性亮点

- **双字符场景与丝滑配色切换**：支持「锦鲤池塘（暖纸 / 暖墨）」「幽灵鬼域（阴天 / 长夜）」与「关闭」，管理员可在设置菜单指定全站默认场景；切换场景或深浅色时采用 View Transition 淡出与字符水波涟漪效果。
- **首页延迟多样式与零延迟历史轮询**：
  - 支持 **色块**（20 格延迟条）、**曲线**（多线路迷你 SVG 折线图）与 **数值** 三种样式，可选 **单列** 或 **双列**（2×2 网格）排列。
  - 后台开启「首页显示节点详情」时首屏直接渲染近 2 小时窗口；关闭时在前端内存通过 WebSocket `batchUpdate` 实时累积绘制，延迟曲线绝不从首页轮询 `/api/history/all`。
  - 默认开启的「当日流量」功能会按需读取各符合条件节点的 `/api/history/all`（若后端快照直接提供 `net_rx_daily`/`net_tx_daily` 则零历史请求；精确累计模式下每个北京时间自然日仅首轮拉取一次，后续由实时推送增量叠加；旧后端兜底估算模式下仅在前台每隔 10 分钟刷新；最大并发 4，切到后台自动暂停，关闭 `show_daily_traffic` 开关则完全不请求）。
- **三网去程 / 回程线路徽标**：
  - 延迟行旁以徽标标出电信 / 联通 / 移动的线路（CN2 GIA、9929、CMIN2 等），颜色区分档次（优质 / 优化 / 普通）。
  - 后端同时提供去程（国内 → 节点）时：去回程相同只显示一次；不同则分成「去 X ｜ 回 Y」两段，各自按自己的线路上色；悬停可看到去程检测探针的城市与 ASN。节点详情页分「三网去程」「三网回程」两行列出。
  - 空间不够时依次改用「X/Y」、带去程色点的回程、仅回程，避免被截成「…」。
  - 线路字段目前由 [Sa3ura/CF-Server-Monitor](https://github.com/Sa3ura/CF-Server-Monitor) 分支提供（回程由节点上的 `route-check.sh` 检测，去程由后台通过 Globalping 检测）；后端没有这些字段时不显示，其余功能不受影响。
- **流媒体 / AI 解锁**：
  - 卡片上以一排短标签（NF、D+、YT、GPT、Claude、Gemini、TikTok）标出各服务的解锁情况：绿色解锁，黄色部分解锁（Netflix 仅自制剧、ChatGPT 仅网页、Disney+ 即将上线），灰色划线为不可用，虚线框为检测失败；IPv4 / IPv6 取较好的一个，悬停可看两边的结果、地区与检测时间。
  - 节点详情页按服务 × IPv4 / IPv6 列出完整结果。检测超过 7 天的结果会变淡并标注「可能已过时」。
  - 结果由 [Sa3ura/CF-Server-Monitor](https://github.com/Sa3ura/CF-Server-Monitor) 分支节点上的 `unlock-check.sh` 上报；匿名访客要在后台开启「公开显示解锁结果」后才能看到。后端没有这个字段时不显示。
- **无三网卡片的对齐方式**：未配置三网探针的节点卡片支持 **自动**（默认：有节点显示延迟时补位，否则紧凑）、**紧凑**（自然收口）、**补位**（改画该节点的实时上下行流量曲线）与 **占位**（同样式的空骨架）。
- **离线卡片**：离线节点的数据模糊成骨架，中间显示「离线 N 分」与最后上报时间；未接入的节点单独标示。
- **卡片 / 表格两种视图**，页首状态栏可展示 **CPU / 内存 / 带宽** 最高的节点。按住 Ctrl / ⌘ / Shift 点击、鼠标中键点击，或用键盘按 Ctrl / ⌘ / Shift + Enter，可在新标签页打开节点（从延迟区域打开时直接进入「网络延迟」页）；节点名称是真正的链接，可右键复制地址。
- **实时连接状态与离线判定**：
  - 实时连接断开超过 5 秒时，页面底部提示「实时连接已断开，数据可能已过时」并提供「立即重连」；达到站点设定的单次会话时长上限时，可一键「恢复实时推送」。
  - 连接静默时会发送心跳，长时间无回应即视为断开并自动重连；断开 10 秒以上的，重连后会重新加载节点数据，补上断线期间的变化。
  - 节点停止上报超过 5 分钟即标为离线，无需等待新的推送；多站点部署时，某个站点断线不影响其他站点的判定。
  - 首次加载节点列表失败时，显示失败原因与「重试」按钮。
- **详情页实时图表**：「10 分钟」「30 分钟」「1 小时」范围会随 WebSocket 推送持续向前延伸，不额外请求后端；6 小时及以上的范围是后端按时段聚合的数据，只在打开页面或切换范围时读取。在线率与折线采用同一断点规则，上报间隔不固定的节点不会被误判为掉线。
- **三语界面**：简体中文、繁體中文与 English。语言依次跟随访客在后台管理面板选择的语言（两边同步）、后台的默认语言与浏览器语言；后台的日文、印尼文、法文、西班牙文暂以英文显示。
- **后台设置深度联动**：同步管理端上传的站点 Logo / Favicon、默认配色、语言，以及后台「显示选项」中的价格、到期时间、流量配额开关；完整支持 1 秒节流 WS 实时推送、`visibilitychange` 省流休眠和 4 种访问鉴权组合（`is_public × turnstile_enabled`）。
- **双币种成本与交互式点阵地球仪**：
  - 按国家/地区聚合节点并高亮在线/离线状态。
  - 月均支出与剩余价值按 `CNY / USD` 折算，识别后台提供的全部货币符号（`$`、`¥`、`€`、`A$`、`¥JPY`、`₩` 等）与月付至五年付的全部计费周期。
  - 汇率每日更新，优先使用后台 CSP 默认放行的来源（open.er-api.com、Frankfurter），每小时最多请求一次；请求失败时使用内置汇率。

## 安装到 CF-Server-Monitor

### 方式一：后台自定义主题 URL（同源部署）

1. 在 CF-Server-Monitor 管理后台 `/admin#/admin` → **外观 → 自定义主题 URL** 填入：
   ```text
   https://github.com/Sa3ura/cfsm-theme-glyphscape/tree/dist
   ```
   > Worker 会把分支 URL 缓存 1 小时。如需立即生效，可改用每次构建生成的 `dist` 分支 commit SHA URL（`https://github.com/Sa3ura/cfsm-theme-glyphscape/tree/<commit SHA>`）。
2. 如你 Fork 本仓库二次开发，推送到 `main` / `master` 后会自动触发 `.github/workflows/build.yml` 构建并追加提交到 `dist` 分支（需在仓库 **Settings → Actions → General → Workflow permissions** 开启 **Read and write permissions**）。

### 方式二：GitHub Pages 纯静态跨域部署

1. 在 GitHub 仓库 **Settings → Pages** 中将托管分支设为 **`dist`**。
2. 在仓库 **Settings → Secrets and variables → Actions** 中配置 Secrets：
   - `API_BASE`：你的 Worker origin（多站点逗号分隔，不含尾部 `/`）
   - `TITLE` / `BACKGROUND_IMAGE` / `CSP_API` / `CSP_STATIC`（选填）
3. 在每个源站 Cloudflare Worker 的环境变量中添加 `CORS_ALLOWED_ORIGINS`（纯 origin、逗号分隔）。

## 常见问题

- **已在后台填写价格，首页却不显示价格 / 到期时间 / 流量？**
  先检查后台 **设置 → 显示选项** 中的「显示价格」「显示到期时间」「显示流量配额」是否开启，主题与后台自带前端都遵循这些开关。再检查主题设置面板的「显示节点价格与剩余」。价格留空的节点不显示价格；价格填 `-1` 或 `0` 时显示「免费」。
- **后台改完设置，首页没有马上变化？**
  后端会缓存服务器列表约 2 分钟，稍后刷新即可。
- **主题更新后看到的仍是旧版本？**
  后台填写的分支 URL 会被 Worker 缓存 1 小时，改用 commit SHA URL 可立即生效。
- **首页延迟曲线刷新后从头开始？**
  后台未开启「首页显示节点详情」时，首页延迟只在当前页面内存中实时累积；开启后首屏直接显示近 2 小时数据。
- **详情页 6 小时以上的图表不会自动更新？**
  后端在 1 小时以上的范围按时段聚合保存数据，因此这些范围只在打开页面或切换范围时读取；10 分钟到 1 小时的范围会随实时推送自动更新。

## 本地开发与验证

```bash
npm install
npm run dev          # 本地开发（/api、/flags、/os-icons 代理至 VITE_DEV_PROXY_TARGET）
npm run typecheck    # TypeScript 类型检查
npm test             # 单元测试与合规校验
npm run build        # 生产构建（dist/ 仅含 index.html 与 assets/）
npm run validate:dist
```

> Node 25 及以上版本内置的 `localStorage` 会干扰测试，请以 `NODE_OPTIONS=--no-experimental-webstorage npm test` 运行（CI 使用 Node 22，不受影响）。

## 开源致谢

- 后端平台：[huilang-me/CF-Server-Monitor](https://github.com/huilang-me/CF-Server-Monitor/)
- 原主题设计与地球仪：[Ethan2258/monitor-theme-Glyphscape](https://github.com/Ethan2258/monitor-theme-Glyphscape)（MIT License）
- 锦鲤池塘引擎：[stqfdyr/ascii-pond](https://github.com/stqfdyr/ascii-pond)（MIT License）
- 幽灵鬼域引擎：[Ethan2258/ascii-ghost](https://github.com/Ethan2258/ascii-ghost)（MIT License）
