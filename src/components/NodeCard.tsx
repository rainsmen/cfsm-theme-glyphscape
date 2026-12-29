import { memo, useContext, useEffect, useMemo, useRef, useState } from "react"
import { BackIcon, TagIcon } from "@/components/icons"

import { Badge } from "@/components/ui/badge"
import { Card } from "@/components/ui/card"
import { Flag, hasFlag } from "@/components/Flag"
import { CardPing, type OpenNode } from "@/components/CardPing"
import { NodeLink } from "@/components/NodeLink"
import { UnlockStrip } from "@/components/UnlockBadges"
import type { Node } from "@/lib/api"
import { normalizeTsMs } from "@/lib/cfsmWs"
import { convert, remaining, type Rates } from "@/lib/cost"
import { bytes, cycle, daysUntil, FOREVER, money, nextTrafficReset, osName, pair, pct as formatPct, percent, rate, seenAt, sinceSeen, uptime } from "@/lib/format"
import { getPublicAssetUrl } from "@/lib/cfsmConfig"
import { t } from "@/lib/i18n"
import { osIconFile } from "@/lib/osIcon"
import { openInNewTab } from "@/lib/route"
import { DailyTrafficConfig, useNodeTodayTraffic, withLiveTodayTraffic } from "@/lib/todayTraffic"
import { cn } from "@/lib/utils"

export function monthUsage(node: Node): number {
  if (typeof node.month_used === "number") return node.month_used
  const { month_rx: rx, month_tx: tx } = node
  switch (node.traffic_mode) {
    case "up":
      return tx
    case "down":
      return rx
    case "max":
      return Math.max(rx, tx)
    default:
      return rx + tx
  }
}

/** Whether the node's site lets visitors see its traffic: usage, totals and reset day alike. */
export function showsTraffic(node: Node) {
  return node.sysConfig?.show_tf !== false
}

export function deployed(node: Node) {
  return node.cpu_cores > 0 || node.mem_total > 0 || node.disk_total > 0
}

export function daysLeft(node: Node): number | null {
  return node.expires_in !== undefined ? node.expires_in : daysUntil(node.expires_at)
}

export function Status({ node }: { node: Node }) {
  return <StatusBadge {...statusOf(node)} />
}

type Tone = "online" | "offline" | "fresh"

function statusOf(node: Node): { word: string; label: string; full: string | undefined; tone: Tone } {
  const down = sinceSeen(node)
  const short = (seconds: number) =>
    seconds >= 86400 ? t("{n} 天", { n: Math.floor(seconds / 86400) }) : seconds >= 3600 ? t("{n} 小时", { n: Math.floor(seconds / 3600) }) : uptime(seconds)
  const word = node.online ? t("在线") : deployed(node) ? t("离线") : t("未接入")
  const label = node.online ? (node.metrics?.uptime ? short(node.metrics.uptime) : "") : deployed(node) && down >= 60 ? short(down) : ""
  const full = node.online
    ? (node.metrics?.uptime ? t("已运行 {v}", { v: uptime(node.metrics.uptime) }) : t("在线"))
    : deployed(node) && down >= 60
      ? t("离线 {v}", { v: uptime(down) })
      : word
  return { word, label, full, tone: node.online ? "online" : deployed(node) ? "offline" : "fresh" }
}

/**
 * Online, the word gives way to the uptime on a narrow card; offline, the
 * duration gives way instead, so "离线" is never reduced to a bare "25 分".
 */
const StatusBadge = memo(function StatusBadge({ word, label, full, tone }: { word: string; label: string; full: string | undefined; tone: Tone }) {
  const off = tone === "offline"
  return (
    <Badge
      data-tip={full}
      className={cn("tnum shrink-0 gap-1.5 font-bold", tone === "online" ? "text-foreground" : "text-muted-foreground")}
    >
      <span
        className={cn(
          "size-1.5 rounded-full",
          tone === "online" ? "bg-online" : off ? "bg-offline" : "bg-muted-foreground/40",
        )}
      />
      <span className={cn(label && !off && "@max-[22rem]:sr-only")}>{word}</span>
      {label && <span className={cn(off && "@max-[22rem]:sr-only")}>{label}</span>}
    </Badge>
  )
})

/**
 * Laid over an offline card's figures, which are blurred into a skeleton: the
 * last reading would pass for a live one. Says how long the node has been down
 * and when it last reported, on a feathered patch of the card's own colour so
 * the text stands clear of the blur beneath it.
 */
function OfflineVeil({ node }: { node: Node }) {
  // `sinceSeen` is counted when the node is mapped, which happens only when some
  // server pushes an update: with every node down, nothing would. So count on
  // from when this node arrived, re-rendering as each minute turns over.
  const since = useMemo(() => ({ down: sinceSeen(node), at: Date.now() }), [node])
  const [now, setNow] = useState(since.at)
  const down = since.down + Math.max(0, now - since.at) / 1000
  useEffect(() => {
    const timer = setTimeout(() => setNow(Date.now()), 60_000 - ((down * 1000) % 60_000) + 50)
    return () => clearTimeout(timer)
  }, [down])
  return (
    <div className="absolute inset-0 flex items-center justify-center">
      <div className="flex flex-col items-center gap-1.5 rounded-full bg-[color-mix(in_srgb,var(--offline-card)_72%,transparent)] px-5 py-2.5 text-center shadow-[0_0_24px_16px_color-mix(in_srgb,var(--offline-card)_72%,transparent)]">
      <span className="inline-flex items-center gap-1.5 text-sm font-medium text-hot">
        <span className="size-1.5 rounded-full bg-hot" />
        {down >= 60 ? t("离线 {v}", { v: uptime(down) }) : t("离线")}
      </span>
      {node.last_seen > 0 && (
        <span className="tnum text-xs text-muted-foreground">{t("最后上报 {v}", { v: seenAt(node.last_seen * 1000) })}</span>
      )}
      </div>
    </div>
  )
}

export const Country = memo(
  function Country({ node, className }: { node: Node; className?: string }) {
    if (!node.country) return null
    if (hasFlag(node.country)) return <Flag code={node.country} apiBase={node.apiBase} className={className} />
    return (
      <Badge className="shrink-0 font-normal text-muted-foreground">
        {node.country}
      </Badge>
    )
  },
  (a, b) => a.node.country === b.node.country && a.node.apiBase === b.node.apiBase && a.className === b.className,
)

/** The hub's own OS logo from `/os-icons/`, as its dashboard shows it; hidden if the file fails to load. */
const OsIcon = memo(function OsIcon({ os, apiBase }: { os: string; apiBase?: string }) {
  const src = getPublicAssetUrl(`os-icons/${osIconFile(os)}`, apiBase)
  const [failed, setFailed] = useState<string | null>(null)
  if (failed === src) return null
  return <img src={src} alt="" data-tip={os} onError={() => setFailed(src)} className="size-3 shrink-0 object-contain" />
})

function trafficModeName(mode: string): string {
  switch (mode) {
    case "up":
      return t("仅上行")
    case "down":
      return t("仅下行")
    case "max":
      return t("上下行取大")
    default:
      return t("双向")
  }
}

function splitRate(bps: number): [string, string] {
  const formatted = rate(bps)
  const idx = formatted.lastIndexOf(" ")
  return idx > 0 ? [formatted.slice(0, idx), formatted.slice(idx + 1)] : [formatted, ""]
}

function Expiry({ days }: { days: number | null }) {
  if (days === null) return <span className="text-xs font-bold text-muted-foreground" data-tip={t("没有到期日")}>{t("长期")}</span>
  const tone = days < 0 ? "text-hot" : days <= 7 ? "text-warn" : "text-muted-foreground"
  return (
    <span className={cn("tnum text-xs font-bold", tone)}>
      {days < 0 ? t("已过期 {n} 天", { n: -days }) : days === 0 ? t("今天到期") : t("{n} 天后到期", { n: days })}
    </span>
  )
}

const Price = memo(function Price({ price, currency, billing_cycle, days, rates, primary }: {
  price: number
  currency: string
  billing_cycle: string
  days: number | null
  rates: Rates
  primary: "CNY" | "USD"
}) {
  const node = { price, currency, billing_cycle }
  const left = remaining(node, days)
  const code = currency.toUpperCase()
  const pick = (both: { cny: number; usd: number }) => (primary === "CNY" ? money(both.cny, "CNY") : money(both.usd, "USD"))
  const billed = node.price > 0 && code !== "CNY" && code !== "USD" ? convert(node.price, code, rates) : null
  const worth = left === null ? null : convert(left, code, rates)
  return (
    <div className="mt-2.5 flex items-center justify-between gap-3 border-t border-dashed pt-2 text-xs font-bold">
      <span
        className="tnum inline-flex min-w-0 items-center gap-1.5"
        data-tip={billed ? t("账单 {v}", { v: money(node.price, code) }) : undefined}
      >
        <TagIcon className="size-3 shrink-0 text-muted-foreground" />
        {node.price > 0 ? (
          <span className="truncate">
            {billed ? `≈${pick(billed)}` : money(node.price, code)}
            <span className="font-semibold text-muted-foreground"> / {cycle(node.billing_cycle)}</span>
          </span>
        ) : (
          <span className="text-muted-foreground">{t("免费")}</span>
        )}
      </span>
      {left !== null && (
        <span
          className="tnum inline-flex min-w-0 shrink-0 items-baseline gap-1.5"
          data-tip={`${t("剩余 {n} 天按当前价格折算", { n: days })}${worth ? `${t("：")}${money(worth.cny, "CNY")} ≈ ${money(worth.usd, "USD")}` : ""}`}
        >
          <span className="font-semibold text-muted-foreground">{t("剩余")}</span>
          <span className="font-extrabold">{worth ? pick(worth) : money(left, code)}</span>
        </span>
      )}
    </div>
  )
})

const CardHead = memo(function CardHead({ node, name, os, virt, arch, days, showExpire, status }: {
  node: Node
  name: string
  os: string
  virt: string
  arch: string
  days: number | null
  showExpire: boolean
  status: ReturnType<typeof statusOf>
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-1.5">
          <Country node={node} />
          <h3 className="truncate text-[15.5px] font-extrabold tracking-tight @max-[20rem]:text-[14px]" data-tip={name} data-tip-overflow=""><NodeLink id={node.id}>{name}</NodeLink></h3>
        </div>
        <p className="mt-1 flex min-w-0 items-center gap-1 text-xs font-semibold text-muted-foreground">
          {os && <OsIcon os={os} apiBase={node.apiBase} />}
          <span
            className="truncate"
            data-tip={os ? [os, virt !== "none" && virt, arch].filter(Boolean).join(" · ") : undefined}
            data-tip-overflow=""
          >
            {os ? [osName(os), virt !== "none" && virt, arch].filter(Boolean).join(" · ") : t("等待首次上报")}
          </span>
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <div className="flex items-center gap-1">
          {node.stale && (
            <Badge className="shrink-0 border-warn/40 text-warn" data-tip={t("该站点最新刷新失败，当前显示上次缓存数据")}>
              {t("已过期")}
            </Badge>
          )}
          <StatusBadge {...status} />
        </div>
        {showExpire && <Expiry days={days} />}
      </div>
    </div>
  )
}, (a, b) =>
  a.node.country === b.node.country && a.node.apiBase === b.node.apiBase && a.node.stale === b.node.stale &&
  a.name === b.name && a.os === b.os &&
  a.virt === b.virt && a.arch === b.arch && a.days === b.days && a.showExpire === b.showExpire &&
  a.status.word === b.status.word && a.status.label === b.status.label && a.status.full === b.status.full && a.status.tone === b.status.tone)

export const NodeCard = memo(function NodeCard({ node, price, remarks, rates, primary, onOpen }: {
  node: Node
  price: boolean
  remarks: boolean
  rates: Rates
  primary: "CNY" | "USD"
  onOpen: OpenNode
}) {
  const m = node.metrics
  const days = daysLeft(node)
  const showPrice = price && node.priced && node.sysConfig?.show_price !== false
  const showExpire = node.sysConfig?.show_expire !== false
  const showTf = showsTraffic(node)
  // Made from the two figures alone, so the traffic meter's memo holds between pushes.
  const reset = nextTrafficReset(node.traffic_reset_day)
  const resetDays = reset?.days
  const resetDate = reset?.date
  const resetTitle =
    resetDays !== undefined && resetDate
      ? `${t("{n} 天后重置", { n: resetDays })} · ${resetDate} (${t("北京时间")})`
      : undefined
  const used = monthUsage(node)
  const limit = node.traffic_limit
  const usedPct = limit > 0 ? percent(used, limit) : null
  const remain = limit > 0 ? limit - used : null
  const quotaTier = usedPct === null ? "none" : usedPct >= 90 ? "hot" : usedPct >= 70 ? "warn" : "ok"
  const quotaBoxCls =
    quotaTier === "hot"
      ? "border-(--q-hot-border) bg-(--q-hot-bg) text-(--q-hot-ink)"
      : quotaTier === "warn"
        ? "border-(--q-warn-border) bg-(--q-warn-bg) text-(--q-warn-ink)"
        : quotaTier === "none"
          ? "border-(--q-none-border) bg-(--q-none-bg) text-(--q-none-ink)"
          : "border-(--q-ok-border) bg-(--q-ok-bg) text-(--q-ok-ink)"
  const quotaBarCls =
    quotaTier === "hot" ? "bg-(--q-hot-bar)" : quotaTier === "warn" ? "bg-(--q-warn-bar)" : "bg-(--q-ok-bar)"

  const memPct = m ? percent(m.mem_used, m.mem_total) : null
  const diskPct = m ? percent(m.disk_used, m.disk_total) : null
  const cpuHot = !!m && m.cpu >= 90
  const memHot = memPct !== null && memPct >= 90
  const diskHot = diskPct !== null && diskPct >= 90
  const [txVal, txUnit] = m ? splitRate(m.net_tx) : ["—", ""]
  const [rxVal, rxUnit] = m ? splitRate(m.net_rx) : ["—", ""]

  const offline = !node.online && deployed(node)
  const status = statusOf(node)
  const cardRef = useRef<HTMLDivElement>(null)
  const dailyCfg = useContext(DailyTrafficConfig)
  const rawDailyTraffic = useNodeTodayTraffic({
    rawId: node.rawId,
    apiBase: node.apiBase,
    enabled: showTf && dailyCfg.enabled && deployed(node) && !node.hasNativeDailyTraffic,
    turnstileEnabled: dailyCfg.turnstileEnabled,
    cardRef,
  })
  const dailyTraffic = useMemo(() => {
    if (!showTf || !dailyCfg.enabled) return null
    if (node.hasNativeDailyTraffic) {
      return {
        up: node.day_tx,
        down: node.day_rx,
        sampleCount: 1,
        hasSamples: true,
        mode: "exact" as const,
        hasUp: true,
        hasDown: true,
      }
    }
    return withLiveTodayTraffic(rawDailyTraffic, {
      monthTx: node.month_tx,
      monthRx: node.month_rx,
      totalTx: node.total_tx,
      totalRx: node.total_rx,
      timestampMs: normalizeTsMs(node.cfsmServer.timestamp || node.cfsmServer.last_updated) || undefined,
    })
  }, [
    showTf,
    dailyCfg.enabled,
    node.hasNativeDailyTraffic,
    node.day_tx,
    node.day_rx,
    rawDailyTraffic,
    node.month_tx,
    node.month_rx,
    node.total_tx,
    node.total_rx,
    node.cfsmServer.timestamp,
    node.cfsmServer.last_updated,
  ])
  const dailyBaseTip =
    dailyTraffic?.mode === "exact"
      ? t("按北京时间 0 点起累计流量差值计算")
      : t("按北京时间 0 点起历史速率采样积分估算（每 10 分钟更新）")
  const dailyTip = dailyTraffic?.stale
    ? `${dailyBaseTip} · ${t("最新刷新失败，当前显示上次成功数据")}`
    : dailyBaseTip

  return (
    <Card
      ref={cardRef}
      onClick={(e) => openInNewTab(e, node.id) || onOpen(node.id)}
      onAuxClick={(e) => openInNewTab(e, node.id)}
      // A middle press would otherwise start the browser's autoscroll.
      onMouseDown={(e) => e.button === 1 && e.preventDefault()}
      data-node={node.id}
      className={cn(
        "@container min-w-0 cursor-pointer flex-col rounded-[11px] border-2 p-4 shadow-[3px_3px_0_var(--card-frame-shadow)] transition-[transform,box-shadow,border-color] outline-none hover:-translate-x-px hover:-translate-y-px hover:shadow-[4px_4px_0_var(--card-frame-shadow)] focus-visible:ring-[3px] focus-visible:ring-ring/50",
        "[content-visibility:auto] [contain-intrinsic-block-size:auto_330px]",
        offline
          ? "border-hot/70 bg-(--offline-card) [--offline-card:color-mix(in_srgb,var(--hot)_5%,var(--card))]"
          : "border-(--card-frame-border) bg-card",
      )}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), openInNewTab(e, node.id) || onOpen(node.id))}
      aria-keyshortcuts="Control+Enter Meta+Enter Shift+Enter"
    >
      <CardHead
        node={node}
        name={node.name}
        os={node.os}
        virt={node.virt}
        arch={node.arch}
        days={days}
        showExpire={showExpire}
        // The veil gives the duration, so the badge keeps to the word.
        status={offline ? { ...status, label: "" } : status}
      />

      {(node.public_remark || remarks) && (
        <p
          className={cn("mt-2 h-4 truncate text-xs font-semibold text-muted-foreground", !node.public_remark && "max-sm:hidden")}
          data-tip={node.public_remark || undefined}
          data-tip-overflow=""
          aria-hidden={node.public_remark ? undefined : true}
        >
          {node.public_remark}
        </p>
      )}

      {deployed(node) ? (
        <div className="flex flex-1 flex-col">
          <div className="relative flex flex-1 flex-col">
          {/* inert: out of the tab order, the pointer and the accessibility tree at once,
              so the latency block's own button cannot be reached under the blur. */}
          <div inert={offline} className={cn("flex flex-1 flex-col", offline && "blur-[4px] grayscale opacity-45 select-none")}>
          <div className="mt-3 grid grid-cols-[max-content_minmax(0,1fr)_minmax(0,1fr)_max-content] items-start gap-x-3 @max-[21rem]:gap-x-2">
            <div className="flex flex-col leading-tight">
              <span className="text-[11px] font-bold whitespace-nowrap text-muted-foreground">{t("CPU {n} 核", { n: node.cpu_cores })}</span>
              <span className={cn("tnum mt-1 text-[20px] leading-none font-extrabold tracking-tight @max-[21rem]:text-[18px]", cpuHot && "text-hot")}>
                {m ? formatPct(m.cpu < 10 ? m.cpu.toFixed(1) : Math.round(m.cpu)) : "—"}
              </span>
            </div>

            <div className="min-w-0">
              <div className="flex items-baseline justify-between gap-1 leading-tight">
                <span className="truncate text-[11px] font-bold text-muted-foreground">{t("内存")}</span>
                <span className={cn("tnum shrink-0 text-[13px] font-extrabold", memHot && "text-hot")}>
                  {memPct === null ? "—" : formatPct(memPct < 10 ? memPct.toFixed(1) : Math.round(memPct))}
                </span>
              </div>
              <div className="my-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className={cn("h-full w-full rounded-full transition-transform duration-500", memHot ? "bg-hot" : "bg-blue-500 dark:bg-blue-400")}
                  style={{ transform: `translateX(${(memPct === null ? 0 : Math.min(100, Math.max(0, memPct))) - 100}%)` }}
                />
              </div>
              <div className="tnum truncate text-[11px] font-semibold text-muted-foreground">
                {m ? pair(m.mem_used, m.mem_total) : bytes(node.mem_total)}
              </div>
            </div>

            <div className="min-w-0">
              <div className="flex items-baseline justify-between gap-1 leading-tight">
                <span className="truncate text-[11px] font-bold text-muted-foreground">{t("硬盘")}</span>
                <span className={cn("tnum shrink-0 text-[13px] font-extrabold", diskHot && "text-hot")}>
                  {diskPct === null ? "—" : formatPct(diskPct < 10 ? diskPct.toFixed(1) : Math.round(diskPct))}
                </span>
              </div>
              <div className="my-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className={cn("h-full w-full rounded-full transition-transform duration-500", diskHot ? "bg-hot" : "bg-teal-500 dark:bg-teal-400")}
                  style={{ transform: `translateX(${(diskPct === null ? 0 : Math.min(100, Math.max(0, diskPct))) - 100}%)` }}
                />
              </div>
              <div className="tnum truncate text-[11px] font-semibold text-muted-foreground">
                {m ? pair(m.disk_used, m.disk_total) : bytes(node.disk_total)}
              </div>
            </div>

            <div className="text-right leading-tight" data-tip={t("1 / 5 / 15 分钟系统负载")}>
              <span className="block text-[11px] font-bold text-muted-foreground">{t("负载")}</span>
              <span className="tnum mt-0.5 block text-[14px] font-extrabold">{m ? m.load[0].toFixed(2) : "—"}</span>
              <span className="tnum mt-0.5 block text-[10.5px] font-semibold text-muted-foreground">
                {m ? `${m.load[1].toFixed(2)}/${m.load[2].toFixed(2)}` : "—"}
              </span>
            </div>
          </div>

          {showTf && (
            <div className={cn("mt-3 rounded-lg border-[1.5px] px-2.5 py-2", quotaBoxCls)}>
              <div className="flex items-baseline justify-between gap-2">
                <span className="inline-flex min-w-0 items-baseline gap-1.5 text-xs font-bold">
                  <span className="shrink-0">{t("月流量")}</span>
                  <strong className="tnum truncate text-[13.5px] font-extrabold">
                    {limit > 0 ? pair(used, limit) : bytes(used)}
                  </strong>
                </span>
                <span className="tnum shrink-0 text-[13.5px] font-extrabold">
                  {usedPct !== null ? formatPct(usedPct.toFixed(1)) : t("无配额")}
                </span>
              </div>
              {usedPct !== null ? (
                <div className="my-1.5 h-[7px] w-full overflow-hidden rounded-full border border-(--q-track-border) bg-(--q-track-bg)">
                  <div
                    className={cn("h-full w-full rounded-full transition-transform duration-500", quotaBarCls)}
                    style={{ transform: `translateX(${Math.min(100, Math.max(0, usedPct)) - 100}%)` }}
                  />
                </div>
              ) : (
                <div className="h-1" />
              )}
              <div className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate text-[11px] font-bold opacity-90">
                  {trafficModeName(node.traffic_mode)}
                  {resetDate && resetDays !== undefined && (
                    <>
                      {" · "}
                      <span className="tnum" data-tip={resetTitle} aria-label={resetTitle}>
                        {resetDate.slice(5)} {t("重置")} · {t("剩 {n} 天", { n: resetDays })}
                      </span>
                    </>
                  )}
                </span>
                <span className="tnum shrink-0 text-[12.5px] font-extrabold whitespace-nowrap">
                  {remain === null
                    ? `∞ ${t(FOREVER)}`
                    : remain >= 0
                      ? `${t("剩余")} ${bytes(remain)}`
                      : `${t("超额")} ${bytes(-remain)}`}
                </span>
              </div>
            </div>
          )}

          <div className="mt-2.5 grid grid-cols-2 gap-x-3 border-t border-dashed pt-2.5 text-xs">
            <div className="min-w-0 space-y-1">
              <div className="flex items-baseline justify-between gap-1">
                <span className="shrink-0 font-bold text-muted-foreground">{t("上行")}</span>
                <span className="tnum inline-flex items-baseline gap-0.5 font-extrabold text-tx whitespace-nowrap">
                  {m ? (
                    <>
                      <span>↑</span>
                      <span className="text-[17px] leading-none @max-[21rem]:text-[15px]">{txVal}</span>
                      {txUnit && <span className="text-[11px] font-bold">{txUnit}</span>}
                    </>
                  ) : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between gap-1 text-[11.5px] font-semibold text-muted-foreground">
                <span className="truncate">{showTf ? t("本周期出站") : t("累计")}</span>
                <strong className="tnum shrink-0 font-extrabold text-foreground">{bytes(showTf ? node.month_tx : node.total_tx)}</strong>
              </div>
              {showTf && dailyCfg.enabled && (
                <div className="flex items-center justify-between gap-1 text-[11.5px] font-semibold text-muted-foreground" data-tip={dailyTip}>
                  <span className="truncate">{t("当日出站")}</span>
                  <strong className="tnum shrink-0 font-extrabold text-foreground">
                    {dailyTraffic?.hasSamples && dailyTraffic.hasUp !== false ? bytes(dailyTraffic.up) : "—"}
                  </strong>
                </div>
              )}
            </div>

            <div className="min-w-0 space-y-1 border-l border-dashed pl-3">
              <div className="flex items-baseline justify-between gap-1">
                <span className="shrink-0 font-bold text-muted-foreground">{t("下行")}</span>
                <span className="tnum inline-flex items-baseline gap-0.5 font-extrabold text-rx whitespace-nowrap">
                  {m ? (
                    <>
                      <span>↓</span>
                      <span className="text-[17px] leading-none @max-[21rem]:text-[15px]">{rxVal}</span>
                      {rxUnit && <span className="text-[11px] font-bold">{rxUnit}</span>}
                    </>
                  ) : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between gap-1 text-[11.5px] font-semibold text-muted-foreground">
                <span className="truncate">{showTf ? t("本周期入站") : t("累计")}</span>
                <strong className="tnum shrink-0 font-extrabold text-foreground">{bytes(showTf ? node.month_rx : node.total_rx)}</strong>
              </div>
              {showTf && dailyCfg.enabled && (
                <div className="flex items-center justify-between gap-1 text-[11.5px] font-semibold text-muted-foreground" data-tip={dailyTip}>
                  <span className="truncate">{t("当日入站")}</span>
                  <strong className="tnum shrink-0 font-extrabold text-foreground">
                    {dailyTraffic?.hasSamples && dailyTraffic.hasDown !== false ? bytes(dailyTraffic.down) : "—"}
                  </strong>
                </div>
              )}
            </div>
          </div>
          {node.unlock && <UnlockStrip info={node.unlock} className="mt-2.5" />}
          <CardPing node={node} onOpen={onOpen} />
          </div>
          {offline && <OfflineVeil node={node} />}
          </div>
          {showPrice && (
            <Price
              price={node.price}
              currency={node.currency}
              billing_cycle={node.billing_cycle}
              days={days}
              rates={rates}
              primary={primary}
            />
          )}
        </div>
      ) : (
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
          {t("还没有接入。在管理后台安装并启动探针。")}
        </p>
      )}
    </Card>
  )
})

export function NodeHead({ node, onBack }: { node: Node; onBack: () => void }) {
  return (
    <section data-pond-avoid="" data-pond-dim="box" data-sky-dim="" className="relative mx-auto w-full max-w-[1320px] px-4 pt-2 pb-8 sm:px-6 sm:pb-10 lg:pt-4 lg:pb-12 [.tall-scene_&]:sm:pb-16 [.tall-scene_&]:lg:pb-20">
      <button type="button" onClick={onBack} className="mb-3 inline-flex min-h-10 items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground sm:mb-5 sm:min-h-0">
        <BackIcon className="size-4" /> {t("全部节点")}
      </button>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 items-start gap-3">
          {node.country && (
            <span className="mt-1.5 flex shrink-0 sm:mt-2">
              <Country node={node} className="h-5 w-7.5 rounded-[3px] sm:h-6 sm:w-9" />
            </span>
          )}
          <h1 className="min-w-0 text-2xl font-medium tracking-tight break-words sm:text-4xl">{node.name}</h1>
        </div>
        <Status node={node} />
        {node.agent_version && <Badge className="tnum font-normal text-muted-foreground">agent {node.agent_version}</Badge>}
        {node.group && <Badge className="font-normal text-muted-foreground">{node.group}</Badge>}
        {node.ipv4Ok && <Badge className="font-normal text-muted-foreground">IPv4</Badge>}
        {node.ipv6Ok && <Badge className="font-normal text-muted-foreground">IPv6</Badge>}
      </div>
      <p className="mt-3 text-sm text-muted-foreground">
        {[osName(node.os), node.virt !== "none" ? node.virt : "", node.arch].filter(Boolean).join(" · ") || t("等待首次上报")}
      </p>
      {node.tagsList.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {node.tagsList.map((tag) => (
            <Badge key={tag} className="font-normal text-muted-foreground">
              {tag}
            </Badge>
          ))}
        </div>
      )}
    </section>
  )
}
