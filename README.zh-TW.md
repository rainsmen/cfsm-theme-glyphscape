# 字景 · cfsm-theme-glyphscape

[简体中文](README.md) | **繁體中文** | [English](README.en.md)

![字景 · Glyphscape 封面](docs/screenshots/cover.jpg)

為 **[CF-Server-Monitor](https://github.com/huilang-me/CF-Server-Monitor/)** 移植的「字景 · Glyphscape」狀態頁主題：保留頁首可切換的 **錦鯉池塘** / **幽靈鬼域** 雙字元場景、點陣地球儀、首頁多樣式三網延遲展示（色塊 / 折線 / 數值）、雙幣種成本換算與詳情頁歷史圖表，並針對 CF-Server-Monitor 公開介面與 D1 配額策略完成原生重構。

## 介面預覽

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/home-pond-light-overview.png" alt="錦鯉池塘 · 淺色總覽" /><br />
      <sub><b>錦鯉池塘（淺色）</b> — 頁首總覽、點陣地球儀與節點網格</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/home-wraith-dark.png" alt="幽靈鬼域 · 深色首頁延遲曲線" /><br />
      <sub><b>幽靈鬼域（深色）</b> — 幽靈背景與首頁三網延遲折線</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/settings-panel.png" alt="顯示偏好設定面板" /><br />
      <sub><b>顯示偏好面板</b> — 支援訪客本機調整與管理員儲存全站預設</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/node-detail.png" alt="節點詳情與網路延遲圖表" /><br />
      <sub><b>節點詳情頁</b> — 多探針延遲折線、削峰與時間視窗縮放</sub>
    </td>
  </tr>
</table>

## 特色亮點

- **雙字元場景與流暢配色切換**：支援「錦鯉池塘（暖紙 / 暖墨）」「幽靈鬼域（陰天 / 長夜）」與「關閉」，管理員可在設定選單指定全站預設場景；切換場景或深淺色時採用 View Transition 淡出與字元水波漣漪效果。
- **首頁延遲多樣式，且不輪詢延遲歷史**：
  - 支援 **色塊**（20 格延遲條）、**曲線**（多線路迷你 SVG 折線圖）與 **數值** 三種樣式，可選 **單欄** 或 **雙欄**（2×2 網格）排列。
  - 後台開啟「首頁顯示節點詳情」時首屏直接繪製近 2 小時視窗；關閉時在前端記憶體透過 WebSocket `batchUpdate` 即時累積繪製，延遲曲線絕不從首頁輪詢 `/api/history/all`。
  - 預設開啟的「當日流量」功能會依需求讀取各符合條件節點的 `/api/history/all`（若後端快照直接提供 `net_rx_daily`/`net_tx_daily` 則零歷史請求；精確累計模式下每個北京時間自然日僅首輪拉取一次，後續由即時推送增量疊加；舊後端備援估算模式下僅在前台每隔 10 分鐘重新整理；最大並發 4，切到背景自動暫停，關閉 `show_daily_traffic` 開關則完全不請求）。
- **三網去程 / 回程線路徽章**：
  - 延遲行旁以徽章標示電信 / 聯通 / 移動的線路（CN2 GIA、9929、CMIN2 等），顏色區分檔次（優質 / 優化 / 普通）。
  - 後端同時提供去程（國內 → 節點）時：去回程相同只顯示一次；不同則分成「去 X ｜ 回 Y」兩段，各自依自己的線路上色；滑鼠懸停可看到去程檢測探針的城市與 ASN。節點詳情頁分「三網去程」「三網回程」兩行列出。
  - 空間不足時依序改用「X/Y」、帶去程色點的回程、僅回程，避免被截成「…」。
  - 線路欄位目前由 [Sa3ura/CF-Server-Monitor](https://github.com/Sa3ura/CF-Server-Monitor) 分支提供（回程由節點上的 `route-check.sh` 檢測，去程由後台透過 Globalping 檢測）；後端沒有這些欄位時不顯示，其餘功能不受影響。
- **串流 / AI 解鎖**：
  - 卡片上以一排短標籤（NF、D+、YT、GPT、Claude、Gemini、TikTok）標示各服務的解鎖情況：綠色解鎖，黃色部分解鎖（Netflix 僅自製劇、ChatGPT 僅網頁、Disney+ 即將上線），灰色劃線為不可用，虛線框為檢測失敗；IPv4 / IPv6 取較好的一個，滑鼠懸停可看兩邊的結果、地區與檢測時間。
  - 節點詳情頁依服務 × IPv4 / IPv6 列出完整結果。檢測超過 7 天的結果會變淡並標註「可能已過時」。
  - 結果由 [Sa3ura/CF-Server-Monitor](https://github.com/Sa3ura/CF-Server-Monitor) 分支節點上的 `unlock-check.sh` 上報；匿名訪客要在後台開啟「公開顯示解鎖結果」後才看得到。後端沒有這個欄位時不顯示。
- **無三網卡片的對齊方式**：未設定三網探針的節點卡片支援 **自動**（預設：有節點顯示延遲時補位，否則緊湊）、**緊湊**（自然收口）、**補位**（改畫該節點的即時上下行流量曲線）與 **佔位**（同樣式的空骨架）。
- **離線卡片**：離線節點的數據模糊成骨架，中間顯示「離線 N 分」與最後上報時間；尚未接入的節點另外標示。
- **卡片 / 表格兩種檢視**，頁首狀態列可展示 **CPU / 記憶體 / 頻寬** 最高的節點。按住 Ctrl / ⌘ / Shift 點擊、滑鼠中鍵點擊，或用鍵盤按 Ctrl / ⌘ / Shift + Enter，可在新分頁開啟節點（從延遲區域開啟時直接進入「網路延遲」頁）；節點名稱是真正的連結，可按右鍵複製網址。
- **即時連線狀態與離線判定**：
  - 即時連線中斷超過 5 秒時，頁面底部提示「即時連線已中斷，資料可能已過時」並提供「立即重連」；達到站點設定的單次工作階段時長上限時，可一鍵「恢復即時推送」。
  - 連線靜默時會送出心跳，長時間沒有回應即視為中斷並自動重連；中斷 10 秒以上的，重連後會重新載入節點資料，補上斷線期間的變化。
  - 節點停止上報超過 5 分鐘即標為離線，不必等待新的推送；多站點部署時，某個站點斷線不影響其他站點的判定。
  - 首次載入節點列表失敗時，顯示失敗原因與「重試」按鈕。
- **詳情頁即時圖表**：「10 分鐘」「30 分鐘」「1 小時」範圍會隨 WebSocket 推送持續向前延伸，不額外請求後端；6 小時及以上的範圍是後端依時段彙整的資料，只在開啟頁面或切換範圍時讀取。線上率與折線採用同一斷點規則，上報間隔不固定的節點不會被誤判為斷線。
- **三語介面**：簡體中文、繁體中文與 English。語言依序跟隨訪客在後台管理面板選擇的語言（兩邊同步）、後台的預設語言與瀏覽器語言；後台的日文、印尼文、法文、西班牙文暫以英文顯示。
- **後台設定深度連動**：同步管理端上傳的站點 Logo / Favicon、預設配色、語言，以及後台「顯示選項」中的價格、到期時間、流量配額開關；完整支援 1 秒節流 WS 即時推送、`visibilitychange` 省流休眠與 4 種存取驗證組合（`is_public × turnstile_enabled`）。
- **雙幣種成本與互動式點陣地球儀**：
  - 依國家/地區彙整節點並標示上線/離線狀態。
  - 月均支出與剩餘價值以 `CNY / USD` 換算，可識別後台提供的全部貨幣符號（`$`、`¥`、`€`、`A$`、`¥JPY`、`₩` 等）與月付至五年付的全部計費週期。
  - 匯率每日更新，優先使用後台 CSP 預設放行的來源（open.er-api.com、Frankfurter），每小時最多請求一次；請求失敗時使用內建匯率。

## 安裝到 CF-Server-Monitor

### 方式一：後台自訂主題 URL（同源部署）

1. 在 CF-Server-Monitor 管理後台 `/admin#/admin` → **外觀 → 自訂主題 URL** 填入：
   ```text
   https://github.com/Sa3ura/cfsm-theme-glyphscape/tree/dist
   ```
   > Worker 會將分支 URL 快取 1 小時。若要立即生效，可改用每次建置產生的 `dist` 分支 commit SHA URL（`https://github.com/Sa3ura/cfsm-theme-glyphscape/tree/<commit SHA>`）。
2. 若你 Fork 本儲存庫二次開發，推送到 `main` / `master` 後會自動觸發 `.github/workflows/build.yml` 建置並追加提交到 `dist` 分支（需在儲存庫 **Settings → Actions → General → Workflow permissions** 開啟 **Read and write permissions**）。

### 方式二：GitHub Pages 純靜態跨網域部署

1. 在 GitHub 儲存庫 **Settings → Pages** 中將託管分支設為 **`dist`**。
2. 在儲存庫 **Settings → Secrets and variables → Actions** 中設定 Secrets：
   - `API_BASE`：你的 Worker origin（多站點以逗號分隔，不含結尾 `/`）
   - `TITLE` / `BACKGROUND_IMAGE` / `CSP_API` / `CSP_STATIC`（選填）
3. 在每個來源站 Cloudflare Worker 的環境變數中加入 `CORS_ALLOWED_ORIGINS`（純 origin，以逗號分隔）。

## 常見問題

- **後台已填寫價格，首頁卻不顯示價格 / 到期時間 / 流量？**
  先檢查後台 **設定 → 顯示選項** 中的「顯示價格」「顯示到期時間」「顯示流量配額」是否開啟，主題與後台內建前端都遵循這些開關。再檢查主題設定面板的「顯示節點價格與剩餘」。價格留空的節點不顯示價格；價格填 `-1` 或 `0` 時顯示「免費」。
- **後台改完設定，首頁沒有馬上變化？**
  後端會快取伺服器列表約 2 分鐘，稍後重新整理即可。
- **主題更新後看到的仍是舊版本？**
  後台填寫的分支 URL 會被 Worker 快取 1 小時，改用 commit SHA URL 可立即生效。
- **首頁延遲曲線重新整理後從頭開始？**
  後台未開啟「首頁顯示節點詳情」時，首頁延遲只在目前頁面的記憶體中即時累積；開啟後首屏直接顯示近 2 小時數據。
- **詳情頁 6 小時以上的圖表不會自動更新？**
  後端在 1 小時以上的範圍依時段彙整保存資料，因此這些範圍只在開啟頁面或切換範圍時讀取；10 分鐘到 1 小時的範圍會隨即時推送自動更新。

## 本機開發與驗證

```bash
npm install
npm run dev          # 本機開發（/api、/flags、/os-icons 代理至 VITE_DEV_PROXY_TARGET）
npm run typecheck    # TypeScript 型別檢查
npm test             # 單元測試與合規校驗
npm run build        # 正式建置（dist/ 僅含 index.html 與 assets/）
npm run validate:dist
```

> Node 25 以上版本內建的 `localStorage` 會干擾測試，請以 `NODE_OPTIONS=--no-experimental-webstorage npm test` 執行（CI 使用 Node 22，不受影響）。

## 開源致謝

- 後端平台：[huilang-me/CF-Server-Monitor](https://github.com/huilang-me/CF-Server-Monitor/)
- 原主題設計與地球儀：[Ethan2258/monitor-theme-Glyphscape](https://github.com/Ethan2258/monitor-theme-Glyphscape)（MIT License）
- 錦鯉池塘引擎：[stqfdyr/ascii-pond](https://github.com/stqfdyr/ascii-pond)（MIT License）
- 幽靈鬼域引擎：[Ethan2258/ascii-ghost](https://github.com/Ethan2258/ascii-ghost)（MIT License）
