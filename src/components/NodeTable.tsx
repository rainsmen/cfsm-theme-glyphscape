import { memo } from "react"

import { PingCell, type OpenNode } from "@/components/CardPing"
import { Country, daysLeft, deployed, monthUsage, showsTraffic } from "@/components/NodeCard"
import { NodeLink } from "@/components/NodeLink"
import { RouteStrip } from "@/components/RouteBadge"
import { Card } from "@/components/ui/card"
import type { Node } from "@/lib/api"
import { convert, remaining, type Rates } from "@/lib/cost"
import { bytes, cycle, FOREVER, money, pct as formatPct, percent, rate, sinceSeen, trafficResetLabel, nextTrafficReset, uptime } from "@/lib/format"
import { t } from "@/lib/i18n"
import { openInNewTab } from "@/lib/route"
import { cn } from "@/lib/utils"

// Written out whole for Tailwind to find: with and without the latency and traffic columns.
const COLUMNS = {
  ping: {
    traffic: "grid grid-cols-[minmax(9.5rem,2.1fr)_minmax(5rem,0.9fr)_minmax(5.5rem,0.95fr)_repeat(2,minmax(5rem,0.9fr))_minmax(6rem,1.1fr)_minmax(11rem,1.75fr)_minmax(6.75rem,1.1fr)_minmax(9.5rem,1.45fr)] items-center gap-x-3",
    none: "grid grid-cols-[minmax(9.5rem,2.1fr)_minmax(5rem,0.9fr)_minmax(5.5rem,0.95fr)_repeat(2,minmax(5rem,0.9fr))_minmax(6rem,1.1fr)_minmax(11rem,1.75fr)_minmax(9.5rem,1.45fr)] items-center gap-x-3",
  },
  plain: {
    traffic: "grid grid-cols-[minmax(11rem,2.3fr)_minmax(5rem,0.95fr)_minmax(5.5rem,0.95fr)_repeat(2,minmax(5rem,0.95fr))_minmax(6rem,1.1fr)_minmax(6.75rem,1.1fr)_minmax(9.5rem,1.45fr)] items-center gap-x-3",
    none: "grid grid-cols-[minmax(11rem,2.3fr)_minmax(5rem,0.95fr)_minmax(5.5rem,0.95fr)_repeat(2,minmax(5rem,0.95fr))_minmax(6rem,1.1fr)_minmax(9.5rem,1.45fr)] items-center gap-x-3",
  },
}
const columnsFor = (ping: boolean, traffic: boolean) => COLUMNS[ping ? "ping" : "plain"][traffic ? "traffic" : "none"]

const Bar = memo(function Bar({ pct, foot }: { pct: number | null; foot?: string }) {
  if (pct === null) return <span className="text-muted-foreground">—</span>
  const hot = pct >= 90
  return (
    <div className="min-w-0">
      <div className={cn("tnum text-[13px] font-medium", hot && "text-hot")}>{formatPct(pct < 10 ? pct.toFixed(1) : pct.toFixed(0))}</div>
      <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-muted">
        <div className={cn("h-full rounded-full", hot ? "bg-hot" : "bg-foreground/80")} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
      </div>
      {foot && <div className="tnum mt-1 truncate text-[11px] text-muted-foreground">{foot}</div>}
    </div>
  )
})

export function NodeTable({ nodes, price, ping = true, rates, primary, onOpen }: {
  nodes: Node[]
  price: boolean
  ping?: boolean
  rates: Rates
  primary: "CNY" | "USD"
  onOpen: OpenNode
}) {
  // One column for every site: it stays while any of them shows traffic.
  const traffic = nodes.some(showsTraffic)
  const columns = columnsFor(ping, traffic)
  return (
    <Card className="flex-col overflow-x-auto bg-card">
      <div className={ping ? (traffic ? "min-w-[72rem]" : "min-w-[65rem]") : traffic ? "min-w-[62rem]" : "min-w-[55rem]"}>
        <div className={cn(columns, "border-b px-4 py-2.5 text-xs text-muted-foreground")}>
          <span>{t("节点")}</span>
          <span>{t("状态")}</span>
          <span>CPU</span>
          <span>{t("内存")}</span>
          <span>{t("硬盘")}</span>
          <span>{t("网速")}</span>
          {ping && <span>{t("延迟")}</span>}
          {traffic && <span>{t("本期流量")}</span>}
          <span>{price ? t("价格 · 剩余") : t("到期")}</span>
        </div>
        {nodes.map((n) => (
          <Row key={n.id} n={n} price={price} ping={ping} traffic={traffic} rates={rates} primary={primary} onOpen={onOpen} />
        ))}
      </div>
    </Card>
  )
}

const Row = memo(function Row({ n, price, ping, traffic, rates, primary, onOpen }: {
  n: Node
  price: boolean
  ping: boolean
  traffic: boolean
  rates: Rates
  primary: "CNY" | "USD"
  onOpen: OpenNode
}) {
  const pick = (both: { cny: number; usd: number }) => (primary === "CNY" ? money(both.cny, "CNY") : money(both.usd, "USD"))
  const m = n.metrics
  const used = monthUsage(n)
  const reset = nextTrafficReset(n.traffic_reset_day)
  const resetLabel = trafficResetLabel(n.traffic_reset_day)
  const days = daysLeft(n)
  const left = remaining(n, days)
  const worth = left === null ? null : convert(left, n.currency, rates)
  const code = n.currency.toUpperCase()
  const billed = n.price > 0 && code !== "CNY" && code !== "USD" ? convert(n.price, code, rates) : null
  const columns = columnsFor(ping, traffic)
  const showPrice = price && n.priced && n.sysConfig?.show_price !== false
  return (
    <div
      role="button"
      data-node={n.id}
      tabIndex={0}
      onClick={(e) => openInNewTab(e, n.id) || onOpen(n.id)}
      onAuxClick={(e) => openInNewTab(e, n.id)}
      onMouseDown={(e) => e.button === 1 && e.preventDefault()}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), openInNewTab(e, n.id) || onOpen(n.id))}
      aria-keyshortcuts="Control+Enter Meta+Enter Shift+Enter"
      className={cn(
        columns,
        "cursor-pointer border-b px-4 py-3 transition-colors last:border-b-0 hover:bg-secondary/50 focus-visible:bg-secondary/50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset",
        "[content-visibility:auto] [contain-intrinsic-block-size:auto_70px]",
        !n.online && "text-muted-foreground",
      )}
    >
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <Country node={n} />
          <span className="truncate text-sm font-medium" data-tip={n.name} data-tip-overflow=""><NodeLink id={n.id}>{n.name}</NodeLink></span>
        </div>
        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
          {n.public_remark || [n.virt !== "none" && n.virt, n.arch, n.cpu_cores ? t("{n} 核", { n: n.cpu_cores }) : ""].filter(Boolean).join(" · ") || t("等待首次上报")}
        </div>
        {n.routes.length > 0 && <RouteStrip routes={n.routes} compact className="mt-1.5" />}
      </div>
      <div className="tnum min-w-0 text-xs">
        <div className="flex items-center gap-1.5">
          <span className={cn("size-1.5 shrink-0 rounded-full", n.online ? "bg-online" : deployed(n) ? "bg-offline" : "bg-muted-foreground/40")} />
          {n.online ? t("在线") : deployed(n) ? t("离线") : t("未接入")}
        </div>
        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
          {n.online ? (m ? uptime(m.uptime) : "") : deployed(n) && sinceSeen(n) >= 60 ? uptime(sinceSeen(n)) : ""}
        </div>
      </div>
      <Bar pct={m ? m.cpu : null} foot={m ? m.load.map((x) => x.toFixed(2)).join(" ") : undefined} />
      <Bar pct={m ? percent(m.mem_used, m.mem_total) : null} foot={m ? bytes(m.mem_total) : undefined} />
      <Bar pct={m ? percent(m.disk_used, m.disk_total) : null} foot={m ? bytes(m.disk_total) : undefined} />
      <div className="tnum min-w-0 text-xs">
        <div className="truncate"><span className="text-rx">↓</span> {m ? rate(m.net_rx) : "—"}</div>
        <div className="mt-0.5 truncate"><span className="text-tx">↑</span> {m ? rate(m.net_tx) : "—"}</div>
      </div>
      {ping && <PingCell node={n} onOpen={onOpen} />}
      {traffic && (
        <div className="min-w-0" data-cell="traffic">
          {!showsTraffic(n) ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <>
              {n.traffic_limit > 0 ? (
                <Bar pct={percent(used, n.traffic_limit)} foot={`${bytes(used)} / ${bytes(n.traffic_limit)}`} />
              ) : (
                <div className="tnum text-xs">
                  {bytes(used)} <span className="text-muted-foreground">· {t(FOREVER)}</span>
                </div>
              )}
              {resetLabel && (
                <div className="tnum mt-1 truncate text-[11px] text-muted-foreground" data-tip={reset ? `${reset.date} (${t("北京时间")})` : undefined}>
                  {resetLabel}
                </div>
              )}
            </>
          )}
        </div>
      )}
      <div className="tnum min-w-0 text-xs">
        {showPrice && (
          <div className="truncate" data-tip={billed ? t("账单 {v}", { v: money(n.price, code) }) : undefined}>
            {n.price > 0 ? (
              <>
                {billed ? `≈${pick(billed)}` : money(n.price, code)}
                <span className="text-muted-foreground"> / {cycle(n.billing_cycle)}</span>
              </>
            ) : (
              <span className="text-muted-foreground">{t("免费")}</span>
            )}
          </div>
        )}
        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
          {showPrice && worth ? `${t("剩余")} ${pick(worth)} · ` : ""}
          <span className={days !== null && days < 0 ? "text-hot" : days !== null && days <= 7 ? "text-warn" : undefined}>
            {days === null ? t("长期") : days < 0 ? t("已过期 {n} 天", { n: -days }) : days === 0 ? t("今天到期") : t("{n} 天到期", { n: days })}
          </span>
        </div>
      </div>
    </div>
  )
})
