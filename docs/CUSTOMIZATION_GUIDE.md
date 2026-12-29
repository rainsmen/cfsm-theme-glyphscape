# 二次开发、样式调整与上游同步维护指南

本文档记录 `rainsmen/cfsm-theme-glyphscape` 基于上游 `Sa3ura/cfsm-theme-glyphscape`（基线提交 `4fe5bface5`）所做的全部定制改造、配套后端仓库改造、上游合并策略、常用样式/参数速查位置，以及修改与发布红线，方便后续快速改版和同步更新。

### 当前仓库与版本速览
- **主题仓库**：`https://github.com/rainsmen/cfsm-theme-glyphscape`（上游：`Sa3ura/cfsm-theme-glyphscape`，基线 `4fe5bface5`）
- **最新可用主题 URL**：
  - **Commit SHA URL（立即生效，推荐）**：`https://github.com/rainsmen/cfsm-theme-glyphscape/tree/916bad1f70ce8fdf14be4c390760ccf386f832d3`
  - **`dist` 分支 URL**：`https://github.com/rainsmen/cfsm-theme-glyphscape/tree/dist`
- **配套后端仓库**：`https://github.com/rainsmen/CF-Server-Monitor`（上游：`huilang-me/CF-Server-Monitor`，累计流量历史字段提交：`cd7bae301710789b18c9d56187ce0ad5c40283f2`）

---

## 1. 定制改动地图

相对上游基线 `4fe5bface5`，本分支的所有定制集中在以下文件：

### 1.1 卡片底部：左延迟 + 右丢包两列色块
- `src/components/CardPing.tsx`
  - `ProbeLine` 新增可选字段 `lossSlots`、`lossSlotTimes`、`lossSeries`。
  - `buildNodeProbeLines` 同步读取 `node.cfsmLoss` 填充丢包 20 格数组与序列。
  - `alignProbeLineForBlocks` 在关闭后台 `show_three_net_details` 时，将 WebSocket 实时累积的 `lossSeries` 对齐到 20 格时间轴。
  - 新增 `LossBlocks`、`ProbePairRow`、`lossShade`、`lossValueTone`、`formatLossValue`；默认 `blocks` 样式下每条探测占一行、拆为左右两等宽列（左延迟 / 右丢包）。
  - 同步更新 `PingSkeleton` 与 `pingBlockHeight`。
- 配套测试：`src/components/CardPing.test.tsx`、`src/__tests__/i18n.test.ts`（`pingBlockHeight("blocks", "grid", 4)` 断言更新为 `144`）。

### 1.2 桌面端 3 列大卡片
- `src/components/NodeList.tsx`：卡片网格断点由 `sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4` 改为 `sm:grid-cols-2 lg:grid-cols-3`（保持外层 `max-w-[1320px]`，单卡约 420px）。
- `src/App.tsx`：首次加载骨架屏网格同步改为 `sm:grid-cols-2 lg:grid-cols-3`。

### 1.3 本周期 / 当日出入站流量 + 北京时间（UTC+8）重置倒计时
- `src/lib/format.ts`：
  - 新增 `beijingDayStartMs`（返回北京时间当天 `00:00:00` 的 epoch 毫秒）。
  - `nextTrafficReset` 改为按固定 `UTC+8`（`BJ_OFFSET_MS = 8 * 3_600_000`）计算日期与剩余天数。
- `src/lib/todayTraffic.ts`（新增）：
  - `getTodayTrafficHours`：根据北京时间 0 点起经过小时数选择 `[1, 6, 12, 24]` 档位，上限锁死 `24`（CFSM 后端对匿名访客请求 `hours > 24` 会返回 `401`）。
  - `summarizeTodayTraffic` 与 `withLiveTodayTraffic`：
    - **精确累计差值模式（`mode: 'exact'`，配合 `rainsmen/CF-Server-Monitor` 后端 `src/utils/historyFields.js` 返回 `net_tx_monthly`、`net_rx_monthly`、`net_tx`、`net_rx`）**：优先使用周期累计计数器（全 0 或缺失时回退总累计计数器），跨 0 点支持 `<= 30` 分钟线性插值与重置归零识别，并与 WebSocket/快照实时计数器合并（保护 `/api/servers` 缓存滞后不误判重置）。
    - **速率积分兜底模式（`mode: 'estimated'`，未更新后端时自动降级）**：对 `net_out_speed` / `net_in_speed` 做梯形积分（跨日锚点不跨天计入、单段上限 `10` 分钟、`中位数 × 10` 离群钳制），且上限不超过当前本周期出站/入站。
  - `DailyTrafficConfig`、`useNodeTodayTraffic` 与 `useNodesTodayTraffic`：基于 `IntersectionObserver` 视口懒加载（卡片订阅）与总览聚合共享队列、`MAX_CONCURRENCY = 4` 并发上限、请求预算说明（开启 `show_daily_traffic` 且后端未直接提供 `net_rx_daily`/`net_tx_daily` 时，对 `N` 台节点：`exact` 模式每个北京时间自然日首轮请求 `N` 次并于次日 0 点刷新；旧后端 `estimated` 兜底模式下每 10 分钟前后台定时刷新，仅使用 `setTimeout`，禁止 `setInterval`）、失败指数退避（60 秒至 10 分钟）及 `visibilitychange` 后台暂停排空队列。
- `src/components/NodeCard.tsx`：流量区域左列固定为上行/出站、右列固定为下行/入站，依次展示实时速率、`本周期出站`/`本周期入站`、`当日出站`/`当日入站`；通过 `withLiveTodayTraffic` 叠加实时累计流量增量（含 `/api/servers` 缓存滞后保护），并按 `exact`/`estimated` 模式动态切换悬停口径提示。
- `src/components/NodeDetail.tsx`：信息栏同步展示 `本周期出入站` 与 `当日出入站`（详情页所选时间范围已覆盖当日小时数时直接复用已拉取的 `data.rows`，不重复请求），同样通过 `withLiveTodayTraffic` 叠加实时增量并动态切换口径提示。
- `src/types/cfsm.ts`、`src/lib/config.ts`、`src/components/SettingsMenu.tsx`、`src/App.tsx`：新增 `show_daily_traffic` 开关（默认 `true`），并在 `App.tsx` 提供 `DailyTrafficConfig`。
- `src/components/TrafficResetCompact.tsx`、`src/components/NodeTable.tsx`、`src/components/NodeDetail.tsx`：将重置日期的 `(UTC)` 标注替换为 `(${t("北京时间")})`。
- 配套测试：`src/lib/todayTraffic.test.ts`、`src/lib/trafficReset.test.ts`、`src/components/NodeCard.test.tsx`、`src/components/NodeTable.test.tsx`、`src/components/Tip.test.tsx`、`src/App.test.tsx`。

### 1.4 详情页合并单标签 + 移除硬盘图 + 延迟与丢包双轴折线图
- `src/components/detail/Plot.tsx`：
  - `Series`（`line` / `area`）新增可选 `axis?: "left" | "right"`。
  - `PlotProps` 新增可选 `rightAxis?: ValueAxis`，支持右侧副坐标轴刻度渲染、路径映射与悬停圆点对齐。
- `src/components/detail/ResourceCharts.tsx`：移除 `DiskPanel`，`useStages` 改为 4 阶段（`cpu`、`memory`、`network`、`counts`），布局为「CPU + 内存」一行、「网络 + 连接与进程」一行。
- `src/components/detail/LatencyChart.tsx`：新增 `showLoss` 属性，左轴保留原延迟曲线（`ms`），右轴绘制同色并排分组柱状图显示丢包率（`%`，置于折线底层且 `0%` 静默不画柱；`<=10%` 缩放到 `0–10%`、`<=20%` 缩放到 `0–20%`，其余自适应至 `100%`）；悬停提示同时显示延迟与丢包率。
- `src/components/NodeDetail.tsx` & `src/App.tsx`：
  - 合并原「资源」「网络延迟」双标签为单一「详情」视图，共用顶部一套时间范围按钮与一次 `/api/history/all` 请求。
  - 最底部全宽渲染 `#node-latency-chart`（「延迟与丢包」双轴混合图），标题栏右侧集中放置「丢包柱状」「削峰」「重置缩放」；从卡片底部点击进入时自动平滑滚动到该图。
- 配套测试：`src/components/detail/Plot.test.tsx`。

### 1.5 修复 PC 端地球仪不转与场景过慢
- `src/components/Globe.tsx`：移除 `reduced.matches` 对自动巡航旋转与在线节点脉冲环的拦截。
- `src/vendor/ascii-pond/pond.js`：移除 `reducedMotion.matches ? 0.2 : 1` 的 1/5 降速乘子。
- `src/vendor/ascii-ghost/scene.js`：移除 `reducedMotion.matches ? 0.2 : 1` 的 1/5 降速乘子。

### 1.6 多语言词条同步
- `src/locales/en.ts`、`src/locales/zh-TW.ts`：补全上述全部新增文案（含精确模式悬停文案 `按北京时间 0 点起累计流量差值计算`），并移除不再使用的旧键（`资源`、`硬盘用量`、`网络延迟`）。

---

## 2. 配套后端定制与上游同步（`rainsmen/CF-Server-Monitor`）

### 2.1 改造原因与零额外 D1 开销说明
- **原因**：原后端 `/api/history/all` 仅返回瞬时速率 `net_in_speed` / `net_out_speed`，而 `hours > 1`（如 `24h` 120 点）采用约 12 分钟间隔的稀疏采样。将单次突发速率乘以 10 分钟采样跨度会放大误差（甚至出现当日流量 > 本周期总流量、每次刷新波动 10–20 GB）。
- **零额外单次查询行读说明**：CF-Server-Monitor 的 D1 `metrics_history` 与 `metrics_history_old` 表**本身每次写入就已持久化** `net_rx`、`net_tx`、`net_rx_monthly`、`net_tx_monthly`，只是查询列白名单未返回。将其加入返回列后，无需改动表结构，也**不增加单次 `/api/history/all` 查询的 D1 行读取次数（Rows Read）**；无论稀疏采样如何变化，累计差值天然精确。首页开启当日流量时每个符合条件的节点仍会触发一次历史查询（`exact` 模式下每日一次，总成本与节点数 `N` 成正比，区别于单次查询列宽）。

### 2.2 后端修改文件清单（提交 `cd7bae30`）
- `src/utils/historyFields.js`：在 `HISTORY_ALL_QUERY_COLUMNS` 的 `net_out_speed` 之后新增：
  - `'net_rx'`、`'net_tx'`、`'net_rx_monthly'`、`'net_tx_monthly'`
- `test/history-query.test.js`：新增单元测试，断言 `HISTORY_ALL_QUERY_COLUMNS` 包含上述 4 个累计流量字段。

### 2.3 后端上游同步、测试与 Worker 部署步骤
当上游 `huilang-me/CF-Server-Monitor` 发布新版本时，可按以下流程同步：

```bash
git clone https://github.com/rainsmen/CF-Server-Monitor.git
cd CF-Server-Monitor
git remote add upstream https://github.com/huilang-me/CF-Server-Monitor.git
git fetch upstream
git merge upstream/main
```

1. **检查冲突与列保留**：确认 `src/utils/historyFields.js` 中的 `HISTORY_ALL_QUERY_COLUMNS` 仍包含 `'net_rx'`、`'net_tx'`、`'net_rx_monthly'`、`'net_tx_monthly'`。
2. **运行后端验证**：
   ```bash
   npm ci
   npm run test:history-query
   npm test
   ```
   > 说明：`npm run test:history-query` 专门覆盖历史采样 SQL 与字段断言；在无交互或无 root 权限的 Linux 终端运行完整 `npm test` 时，`test/frontend-live-socket.test.js` 中的 `vite-plugin-mkcert` 可能会因调用 `sudo` 安装本地证书失败而报错，属环境证书权限问题而非业务逻辑回归。
3. **重新部署 Worker**：推送到 `rainsmen/CF-Server-Monitor` 的 `main` 后，确认 Cloudflare Workers Git 自动部署已触发并成功，或在本地执行 `npm run deploy`（`wrangler deploy`）使线上接口生效。

### 2.4 线上生效自检清单
- **悬停提示自检**：鼠标悬停在卡片「当日出站 / 当日入站」或详情页「当日出入站」上：
  - 显示 `按北京时间 0 点起累计流量差值计算` → 已成功启用后端精确累计差值（`exact`）。
  - 显示 `按北京时间 0 点起历史速率采样积分估算（每 10 分钟更新）` → 后端尚未重新部署或历史记录仍为旧数据，主题正以兜底估算模式运行。
- **接口抓包自检**：打开浏览器 DevTools 检查 `/api/history/all?hours=...` 响应行中是否已出现 `net_tx_monthly`、`net_rx_monthly` 字段。

---

## 3. 主题上游更新后如何同步合并

仓库已配置双远程：
- `origin`：`https://github.com/rainsmen/cfsm-theme-glyphscape.git`
- `upstream`：`https://github.com/Sa3ura/cfsm-theme-glyphscape.git`

### 3.1 标准同步步骤

建议在临时分支合并验证无误后再切回 `main`：

```bash
# 1. 确保当前工作区干净（保留未跟踪的 需求文件.txt 没关系）
git status

# 2. 拉取上游最新代码
git fetch upstream

# 3. 新建同步分支并合并 upstream/main
git checkout -b sync-upstream main
git merge upstream/main
```

### 3.2 冲突高发文件处理策略

| 文件 | 容易冲突的原因 | 合并建议 |
| :--- | :--- | :--- |
| `src/components/NodeDetail.tsx` | 本分支合并了双标签并加入了当日流量 & 底部双轴区 | 保留本分支的单标签「详情」结构、`withLiveTodayTraffic`、`dailyTip` 与 `#node-latency-chart`；如上游有新字段（如新硬件指标），合入上方 `Facts` 区块 |
| `src/components/CardPing.tsx` | 本分支将 `blocks` 改成了 `ProbePairRow` 两列 | 保留 `LossBlocks`、`ProbePairRow`、`lossSlots` 对齐逻辑；如上游改了探针筛选或路由徽标逻辑，保留上游逻辑 |
| `src/components/NodeCard.tsx` | 本分支改了流量两列顺序并接入 `useNodeTodayTraffic` | 保留左出右入三行流量区、`cardRef`、`withLiveTodayTraffic` 与 `dailyTip`；上游如有新卡片元素（如新徽标/状态）按位置并入 |
| `src/App.tsx` | 本分支加入了 `DailyTrafficConfig` 与 3 列骨架 | **务必确保所有 Hook（包括 `dailyTrafficSettings = useMemo(...)`）都在 `if (configLoading) return` 之前** |
| `src/components/detail/Plot.tsx` | 本分支加入了 `rightAxis` | 合并上游修复时，保留 `Geometry.yRight`、`paths()` 选轴及 `Frame` 右侧刻度 |
| `src/components/detail/ResourceCharts.tsx` | 本分支移除了 `DiskPanel` | 如上游新增面板以外的修复直接合入，继续保持不渲染 `DiskPanel`（或按需恢复） |
| `src/locales/en.ts` / `zh-TW.ts` | 新增/删除了词条 | 合并后运行 `i18n.test.ts`，根据测试输出的缺失/冗余键表直接增删 |
| `src/vendor/ascii-*` / `Globe.tsx` | 本分支移除了 `reducedMotion` 降速/停转 | 如上游升级动画引擎，合入后搜索 `prefers-reduced-motion`，确保未重新加回降速逻辑 |

### 3.3 合并后必跑验证

```bash
npm install
npm run typecheck
NODE_OPTIONS="--no-experimental-webstorage" npm test
npm run build
npm run validate:dist
```

> 说明：Node 25+ 内置了实验性 `localStorage`，与 jsdom 的 `localStorage` 冲突会导致 `compliance.test.ts` 报错，因此本地需加 `NODE_OPTIONS="--no-experimental-webstorage"`（GitHub Actions 使用 Node 22，无需该参数）。

确认全部通过后合并回 `main` 并推送：

```bash
git checkout main
git merge --no-ff sync-upstream
git branch -d sync-upstream
git push origin main
```

---

## 4. 常见样式与参数快速修改速查表

### 4.1 全局配色与字体变量（`src/index.css`）
`src/index.css` 顶部的 4 组 CSS 变量块分别控制 4 种外观：
- `:root`：锦鲤池塘 · 浅色
- `.dark`：锦鲤池塘 · 深色
- `:root.wraith:not(.dark)`：幽灵鬼域 · 浅色
- `:root.wraith.dark`：幽灵鬼域 · 深色

常用变量名：
- 背景与卡片：`--background`、`--card`、`--popover`、`--border`、`--muted`
- 状态与丢包语义色：`--online`（绿）、`--warn`（黄/琥珀）、`--hot`（红）、`--offline`（灰）
- 上下行流量色：`--rx`（入站/下行）、`--tx`（出站/上行）
- 多探针曲线调色板：`--chart-1` ~ `--chart-8`
- 地球仪配色：`--globe`、`--globe-land`、`--marker`

### 4.2 首页卡片列数与容器宽度
- **桌面列数**：`src/components/NodeList.tsx`（`grid gap-4 sm:grid-cols-2 lg:grid-cols-3`）和 `src/App.tsx` 加载骨架屏（同步修改）。
  - 例：想改回 4 列，加上 `xl:grid-cols-4`；想在大屏 2 列，去掉 `lg:grid-cols-3`。
- **页面最大宽度**：搜索 `max-w-[1320px]`（位于 `src/App.tsx`、`src/components/NodeCard.tsx` 等），统一替换即可放宽或收窄整站版心。

### 4.3 延迟与丢包色块阈值及样式
- **延迟色阶阈值**：`src/lib/latency.ts`
  - `MID_MS = 100`（`>= 100ms` 变黄）
  - `SLOW_MS = 250`（`>= 250ms` 变红）
- **丢包色阶阈值与文字格式**：`src/components/CardPing.tsx`
  - `lossShade(v)`：控制 20 格色块背景（当前：`0%` 绿、`>0% & <3%` 黄、`>=3% & <10%` 橙、`>=10%` 或超时红）。
  - `lossValueTone(loss)` & `formatLossValue(loss)`：控制右列顶部数值颜色与小数位数（当前 `loss.toFixed(1)%`）。
  - `ProbePairRow`：调整两列间距（`gap-x-3`）或色块高度（`className="h-2"`）。

### 4.4 当日流量统计参数与节流
位于 `src/lib/todayTraffic.ts` 顶部常量：
- `REFRESH_TTL_MS = 10 * 60_000`：正常刷新周期（10 分钟，可根据 Cloudflare D1 配额调大到 `15 * 60_000` 或 `30 * 60_000`）。
- `ERROR_RETRY_MS = 60_000`：失败重试间隔（1 分钟）。
- `MAX_CONCURRENCY = 4`：同时请求 `/api/history/all` 的最大并发数。
- `MIDNIGHT_INTERP_MAX_GAP_MS = 30 * 60_000`：精确差值模式下跨北京时间 0 点的最大线性插值间隔（超出则从当日首条样本起算）。
- `RESET_DROP_RATIO = 0.8`：累计计数器回落低于上次值 `80%` 时视为周期/系统重置（避免将 `/api/servers` 约 2 分钟缓存滞后误判为重置）。
- `MAX_SAMPLE_SPAN_MS = 10 * 60_000` / `OUTLIER_SPEED_FACTOR = 10` / `OUTLIER_MIN_SAMPLES = 5`：降级估算模式下的掉线空洞跨度上限与离群尖峰钳制参数。
- `HISTORY_HOURS_STEPS = [1, 6, 12, 24]`：仅允许 CFSM 后端对匿名访客开放的档位（**切勿加入 `48`**，否则匿名用户会 401）。

### 4.5 详情页图表布局与双轴行为
- **是否显示硬盘图 / 调整资源面板顺序**：`src/components/detail/ResourceCharts.tsx`（`RESOURCE_GRID` 控制两列栅格，组件末尾 JSX 控制渲染顺序；若要恢复硬盘图，从 `git show 4fe5bface5:src/components/detail/ResourceCharts.tsx` 参考 `DiskPanel` 即可）。
- **右侧丢包副坐标轴刻度与线型**：`src/components/detail/LatencyChart.tsx`
  - `rightAxis` 中的 `domainTop` 阶梯（当前 `<=10` 固定 `10%`、`<=20` 固定 `20%`、其余按 `axisTop` 到 `100%`）。
  - `series` 中丢包柱状样式（当前 `kind: "bar"`, `fillOpacity: 0.42`, `capOpacity: 0.9`, `minHeight: 2.5`，并排分组 `groupIndex`/`groupCount`）。
- **丢包柱状默认是否开启**：`src/components/NodeDetail.tsx` 中的 `const [showLoss, setShowLoss] = useState(true)`。

### 4.6 地球仪与背景动画速度
- **地球仪巡航速度**：`src/components/Globe.tsx` 中的 `CRUISE_SPEED = 14`（度/秒）。
- **场景帧率与手机 DPR**：`src/lib/pond.ts` 中的 `SCENE_FPS = 30` 和 `sceneDpr`。
- **锦鲤 / 幽灵基础移动速度**：`src/vendor/ascii-pond/pond.js` 与 `src/vendor/ascii-ghost/scene.js`。

### 4.7 新增一个设置面板开关的标准 4 步
1. `src/types/cfsm.ts`：在 `GlyphscapeThemeOptions` 中添加可选字段。
2. `src/lib/config.ts`：在 `Config`、`DEFAULTS` 和 `sanitizeConfig` 中补全默认值与校验。
3. `src/components/SettingsMenu.tsx`：在对应分组的 `switches([...])` 数组中加一行 `["field_name", tk("中文标签")]`。
4. `src/locales/en.ts` 与 `src/locales/zh-TW.ts`：补上该中文键的英文与繁体中文翻译。

---

## 5. 修改红线与常见避坑清单

1. **严禁违反 React Rules of Hooks**：
   - 在 `src/App.tsx` 等带提前返回（`if (configLoading) return ...`）的组件中，**所有 `useState` / `useEffect` / `useMemo` / `useContext` 必须写在所有 `return` 之前**。否则数据加载完从 loading 切到正常视图时会触发 React Error #310 白屏崩溃。
2. **所有可见中文必须包裹 `t()` / `tk()` 且三语键对齐**：
   - `src/__tests__/i18n.test.ts` 会扫描全部源码，任何裸露的中文 UI 字符串、或在 `en.ts` / `zh-TW.ts` 中缺失/多余的键、或占位符 `{name}` 不一致，都会导致测试失败。
3. **遵守 `scripts/validate-dist.mjs` 合规规则**：
   - 除了 `src/lib/cfsmWs.ts`，**其余非测试文件禁止出现 `setInterval`**（定时器请用 `setTimeout` 链式调度）。
   - 仅允许调用白名单接口：`/api/config`、`/api/servers`、`/api/server`、`/api/history/all`、`/api/ws`、`/api/theme_options`。
   - `dist/` 目录只能包含 `index.html` 与 `assets/`。
4. **Tailwind CSS v4 `source(none)` 扫描范围**：
   - `src/index.css` 配置了 `@source "../index.html"`、`@source "../src/App.tsx"`、`@source "../src/components"`。**如果在 `src/lib/` 中写 Tailwind 工具类（且 `components/` 里没用到），CSS 不会被打包进产物**，样式请放在 `src/components/` 或 `src/index.css` 中。
5. **保持 `需求文件.txt` 与临时文件不入库**：
   - 提交前用 `git status` 检查，只 `git add` 源码与文档文件，勿将个人笔记或 `/tmp` 日志文件提交到分支。

---

## 6. 构建与发布到 CF-Server-Monitor

### 方式一：开启 GitHub Actions 自动构建（推荐）
本仓库已包含 `.github/workflows/build.yml`：
1. 打开 GitHub 仓库 `Settings → Actions → General → Workflow permissions`。
2. 选择 **Read and write permissions** 并保存。
3. 以后每次 `git push origin main`，Actions 会自动运行 `typecheck`、`test`、`build`、`validate:dist`，并将产物追加提交到 `dist` 分支。

### 方式二：本地手动构建并更新 `dist` 分支（不动当前 `main` 工作区）

```bash
# 1. 本地校验并生成 dist/
npm run typecheck
NODE_OPTIONS="--no-experimental-webstorage" npm test
npm run build
npm run validate:dist

# 2. 在临时目录把 dist/ 推送到远程 dist 分支
MAIN_SHA="$(git rev-parse --short HEAD)"
rm -rf /tmp/glyphscape_dist_publish
git clone --branch dist --depth 1 https://github.com/rainsmen/cfsm-theme-glyphscape.git /tmp/glyphscape_dist_publish
cd /tmp/glyphscape_dist_publish
git rm -rf -q --ignore-unmatch .
find . -maxdepth 1 ! -name '.' ! -name '.git' -exec rm -rf {} +
cp -r /home/rainan/projects/glyphscape/dist/. ./
git add -A
git commit -m "chore(dist): rebuild bundle from $MAIN_SHA"
git push origin dist
echo "Theme URL: https://github.com/rainsmen/cfsm-theme-glyphscape/tree/$(git rev-parse HEAD)"
cd /home/rainan/projects/glyphscape
rm -rf /tmp/glyphscape_dist_publish
```

将输出的 **Commit SHA URL**（`https://github.com/rainsmen/cfsm-theme-glyphscape/tree/<SHA>`）填入 CF-Server-Monitor 管理后台 **外观 → 自定义主题 URL** 即可绕过 Worker 对分支 URL 的 1 小时缓存并立即生效。
