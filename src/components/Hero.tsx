import { useContext, useEffect, useRef, useState } from "react"
import { InIcon, OutIcon } from "@/components/icons"

import { daysLeft, deployed, showsTraffic } from "@/components/NodeCard"
import { Regions } from "@/components/Regions"
import { evenGrain, SPEED_WINDOW, throughput, type Node } from "@/lib/api"
import { normalizeTsMs } from "@/lib/cfsmWs"
import { monthly, remaining, sum, type Rates } from "@/lib/cost"
import { bytes, money, pair, pct, percent, rate, seenAt } from "@/lib/format"
import { t, tk } from "@/lib/i18n"
import { DailyTrafficConfig, useNodesTodayTraffic } from "@/lib/todayTraffic"
import { cn } from "@/lib/utils"

const STILL = matchMedia("(prefers-reduced-motion: reduce)")
function useRoll(target: number, ms = 550): number {
  const [shown, setShown] = useState(target)
  const now = useRef(target)
  const still = STILL.matches || document.hidden
  useEffect(() => {
    if (still) {
      now.current = target
      return
    }
    const from = now.current
    const start = performance.now()
    let frame = 0
    const step = (t: number) => {
      if (document.hidden) {
        now.current = target
        setShown(target)
        return
      }
      const k = Math.min(1, (t - start) / ms)
      const value = from + (target - from) * (1 - (1 - k) ** 3)
      now.current = value
      setShown(value)
      if (k < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [target, ms, still])
  return still ? target : shown
}

export function speedTierClass(unit: string): string {
  switch (unit) {
    case "B/s":
      return "text-speed-idle"
    case "KB/s":
      return "text-speed-low"
    case "MB/s":
      return "text-speed-high"
    case "GB/s":
    case "TB/s":
    case "PB/s":
      return "text-speed-max"
    default:
      return ""
  }
}

function RollingFigure({ value, format, className, speedTone = false }: { value: number; format: (n: number) => string; className?: string; speedTone?: boolean }) {
  return <Figure text={format(useRoll(value))} className={className} speedTone={speedTone} />
}

function Figure({ text, className, speedTone = false }: { text: string; className?: string; speedTone?: boolean }) {
  const at = text.lastIndexOf(" ")
  const unit = at >= 0 ? text.slice(at + 1) : ""
  return (
    <span className={cn("tnum whitespace-nowrap", speedTone && speedTierClass(unit), className)}>
      {at < 0 ? text : text.slice(0, at)}
      {at >= 0 && <span className="ml-1 text-[0.5em] font-semibold text-muted-foreground">{unit}</span>}
    </span>
  )
}

function Wake({ ids }: { ids: string[] }) {
  const history = evenGrain(throughput(ids))
  if (history.length < 2) {
    return (
      <div className="mt-4">
        <div className="flex h-10 items-end sm:h-14">
          <div className="w-full border-t border-dashed border-muted-foreground/40" />
        </div>
        <div className="mt-1 text-[11px] text-muted-foreground">{t("正在记录实时网速曲线…")}</div>
      </div>
    )
  }
  const top = Math.max(...history.flatMap((s) => [s.rx, s.tx]), 1)
  const end = history[history.length - 1].at
  type P = [number, number][]
  const points = (pick: (s: { rx: number; tx: number }) => number): P =>
    history.map((s) => [Math.max(0, 100 - ((end - s.at) / SPEED_WINDOW) * 100), 38 - (pick(s) / top) * 34])
  const curve = (p: P) => {
    let d = `M${p[0][0]},${p[0][1]}`
    for (let i = 0; i < p.length - 1; i++) {
      const [p0, p1, p2, p3] = [p[i - 1] ?? p[i], p[i], p[i + 1], p[i + 2] ?? p[i + 1]]
      const lo = Math.min(p1[1], p2[1]), hi = Math.max(p1[1], p2[1])
      const c1y = Math.min(hi, Math.max(lo, p1[1] + (p2[1] - p0[1]) / 6))
      const c2y = Math.min(hi, Math.max(lo, p2[1] - (p3[1] - p1[1]) / 6))
      d += ` C${p1[0] + (p2[0] - p0[0]) / 6},${c1y} ${p2[0] - (p3[0] - p1[0]) / 6},${c2y} ${p2[0]},${p2[1]}`
    }
    return d
  }
  const area = (p: P) => `${curve(p)} L100,40 L${p[0][0]},40 Z`
  const rx = points((s) => s.rx), tx = points((s) => s.tx)
  return (
    <div className="mt-4">
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="h-10 w-full sm:h-14" aria-hidden>
        <defs>
          <linearGradient id="wake-rx" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--rx)" stopOpacity="0.28" />
            <stop offset="1" stopColor="var(--rx)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="wake-tx" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--tx)" stopOpacity="0.2" />
            <stop offset="1" stopColor="var(--tx)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={area(rx)} fill="url(#wake-rx)" />
        <path d={area(tx)} fill="url(#wake-tx)" />
        <path d={curve(rx)} fill="none" stroke="var(--rx)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        <path d={curve(tx)} fill="none" stroke="var(--tx)" strokeWidth={1.5} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
        <span>{t("十分钟窗口")}</span>
        <span className="inline-flex items-center gap-3">
          <span className="inline-flex items-center gap-1"><span className="h-0.5 w-3 rounded-full bg-rx" />{t("下行")}</span>
          <span className="inline-flex items-center gap-1"><span className="h-0 w-3 border-t-[1.5px] border-dashed border-tx" />{t("上行")}</span>
          <span>{t("现在")}</span>
        </span>
      </div>
    </div>
  )
}

function Stat({ label, children, foot, tone, compact = false, prominentFoot = false, tip, className }: {
  label: string
  children: React.ReactNode
  foot?: React.ReactNode
  tone?: "highlight"
  compact?: boolean
  prominentFoot?: boolean
  tip?: string
  className?: string
}) {
  const hi = tone === "highlight"
  const valSize = compact ? "text-base/tight" : "text-lg/tight"
  return (
    <div className={cn("min-w-0", className)} data-tip={tip}>
      <dt className={cn("text-xs font-bold", hi ? "text-speed-max" : "text-muted-foreground")}>{label}</dt>
      <dd className={cn("mt-1 font-bold sm:mt-1.5", valSize, hi && "text-speed-max")}>{children}</dd>
      {foot && (
        <dd
          className={cn(
            "tnum mt-1 truncate font-bold",
            prominentFoot ? valSize : "text-xs",
            hi ? (prominentFoot ? "text-speed-max" : "text-speed-max/80") : "text-muted-foreground",
          )}
        >
          {foot}
        </dd>
      )}
    </div>
  )
}

function inOrder({ cny, usd, primary }: { cny: number; usd: number; primary: "CNY" | "USD" }) {
  const [first, second] = primary === "CNY" ? [money(cny, "CNY"), money(usd, "USD")] : [money(usd, "USD"), money(cny, "CNY")]
  return { first, second }
}

export type HeroPeak = "cpu" | "mem" | "net"

type HeroPeakInfo = {
  node: Node
  value: number
  label: string
  text: string
  hot: boolean
  tip: string
  rx?: number
  tx?: number
}

function pickHeroPeak(online: Node[], metric: HeroPeak): HeroPeakInfo | null {
  let best: HeroPeakInfo | null = null
  for (const n of online) {
    const m = n.metrics
    if (!m) continue
    if (metric === "mem") {
      if (m.mem_total <= 0) continue
      const memPct = percent(m.mem_used, m.mem_total)
      if (!best || memPct > best.value) {
        best = {
          node: n,
          value: memPct,
          label: t("内存最高"),
          text: pct(memPct.toFixed(1)),
          hot: memPct >= 90,
          tip: `${t("内存")} ${pair(m.mem_used, m.mem_total)}`,
        }
      }
    } else if (metric === "net") {
      const bw = m.net_rx + m.net_tx
      if (!best || bw > best.value) {
        best = {
          node: n,
          value: bw,
          label: t("带宽最高"),
          text: rate(bw),
          hot: false,
          tip: t("总带宽 {v}", { v: rate(bw) }),
          rx: m.net_rx,
          tx: m.net_tx,
        }
      }
    } else if (!best || m.cpu > best.value) {
      best = {
        node: n,
        value: m.cpu,
        label: t("CPU 最高"),
        text: pct(m.cpu.toFixed(1)),
        hot: m.cpu >= 90,
        tip: t("负载 {v}", { v: m.load.map((v) => v.toFixed(2)).join(" ") }),
      }
    }
  }
  return best
}

function Overview({ nodes, cost, rates, primary, peak, onOpen }: {
  nodes: Node[]
  cost: boolean
  rates: Rates
  primary: "CNY" | "USD"
  peak: HeroPeak
  onOpen?: (id: string) => void
}) {
  const liveNodes = nodes.filter((n) => !n.stale)
  const online = liveNodes.filter((n) => n.online)
  const offline = liveNodes.filter((n) => !n.online && deployed(n))
  // Traffic adds up only the sites that show it, as their cards do.
  const metered = liveNodes.filter(showsTraffic)
  const add = (pick: (n: Node) => number) => metered.reduce((total, n) => total + pick(n), 0)
  // Hidden only when every node's site hides it, so it does not blink out while nodes load.
  const showTraffic = liveNodes.length === 0 || metered.length > 0
  const dailyCfg = useContext(DailyTrafficConfig)
  const showDaily = showTraffic && dailyCfg.enabled
  const meteredDeployed = metered.filter(deployed).map((n) => ({
    rawId: n.rawId,
    apiBase: n.apiBase,
    month_tx: n.month_tx,
    month_rx: n.month_rx,
    total_tx: n.total_tx,
    total_rx: n.total_rx,
    day_tx: n.day_tx,
    day_rx: n.day_rx,
    hasNativeDailyTraffic: n.hasNativeDailyTraffic,
    counterTimeMs: normalizeTsMs(n.cfsmServer.timestamp || n.cfsmServer.last_updated) || undefined,
  }))
  const daily = useNodesTodayTraffic({
    nodes: meteredDeployed,
    enabled: showDaily,
    turnstileEnabled: dailyCfg.turnstileEnabled,
  })
  const dailyComplete = daily.hasAny && daily.complete
  const dailyFoot = dailyComplete
    ? `${t("合计")} ${bytes(daily.down + daily.up)}`
    : daily.failedCount > 0 && daily.hasAny
      ? t("部分合计 {v} · {n} 台暂不可用", { v: bytes(daily.down + daily.up), n: daily.failedCount })
      : daily.failedCount > 0
        ? t("部分节点暂不可用（{n} 台）", { n: daily.failedCount })
        : daily.pendingCount > 0 && daily.totalCount > 0
          ? t("已汇总 {ready}/{total} 台", { ready: daily.readyCount, total: daily.totalCount })
          : t("北京时间 0 点起")
  const dailyModeTip =
    daily.complete && daily.exactCount === daily.readyCount
      ? t("按北京时间 0 点起累计流量差值计算")
      : t("按北京时间 0 点起历史速率采样积分估算（每 10 分钟更新）")
  const dailyTipParts = [dailyModeTip]
  if (!daily.complete && daily.totalCount > 0) {
    dailyTipParts.push(
      t("已覆盖 {ready}/{total} 台", {
        ready: daily.readyCount + daily.staleCount,
        total: daily.totalCount,
      }),
    )
    if (daily.failedCount > 0) {
      dailyTipParts.push(t("{n} 台读取失败", { n: daily.failedCount }))
    }
    if (daily.lastSuccessAt) {
      dailyTipParts.push(t("上次成功 {v}", { v: seenAt(daily.lastSuccessAt) }))
    }
  }
  const dailyTip = dailyTipParts.join(" · ")
  const history = throughput(liveNodes.map((n) => n.id))
  const now = history.at(-1) ?? { rx: 0, tx: 0 }
  const busiest = pickHeroPeak(online, peak)

  const spend = sum(liveNodes.flatMap((n) => {
    const amount = monthly(n)
    return amount === null ? [] : [{ amount, currency: n.currency }]
  }), rates)
  const left = sum(liveNodes.flatMap((n) => {
    const amount = remaining(n, daysLeft(n))
    return amount === null ? [] : [{ amount, currency: n.currency }]
  }), rates)
  const next = liveNodes
    .flatMap((n) => {
      const days = daysLeft(n)
      return days === null ? [] : [{ node: n, days }]
    })
    .sort((a, b) => a.days - b.days)[0]

  const spent = inOrder({ cny: spend.cny, usd: spend.usd, primary })
  const kept = inOrder({ cny: left.cny, usd: left.usd, primary })
  const usd = rates.cny.USD
  const fiveCols = showDaily && cost

  return (
    <div data-pond-avoid="" data-pond-dim="box" data-sky-dim="" className="min-w-0">
      <p className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
        <span className="inline-flex h-7 items-center gap-2 rounded-full border bg-card/80 px-3 shadow-xs">
          <span className={cn("size-2 rounded-full", offline.length ? "bg-hot" : "bg-online")} />
          <span>
            <span className="tnum text-foreground">{online.length}</span>
            <span className="tnum"> / {liveNodes.length}</span> {t("台在线")}
            {offline.length > 0 && <span className="text-hot"> · {t("{n} 台离线", { n: offline.length })}</span>}
          </span>
        </span>
        {busiest && (
          <span className="flex min-w-0 max-w-full flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
            <span className="shrink-0">{busiest.label}</span>
            {onOpen ? (
              <button
                type="button"
                onClick={() => onOpen(busiest.node.id)}
                className="min-w-0 max-w-[16rem] cursor-pointer truncate text-foreground underline-offset-4 hover:underline"
                data-tip={t("查看 {name} 详情", { name: busiest.node.name })}
              >
                {busiest.node.name}
              </button>
            ) : (
              <span className="min-w-0 max-w-[16rem] truncate text-foreground">{busiest.node.name}</span>
            )}
            {busiest.rx !== undefined && busiest.tx !== undefined ? (
              <span
                className="tnum inline-flex shrink-0 items-center gap-2 self-center whitespace-nowrap text-foreground"
                data-tip={busiest.tip}
              >
                <span className="inline-flex items-center gap-0.5">
                  <InIcon className="size-3 text-rx" />
                  {rate(busiest.rx)}
                </span>
                <span className="inline-flex items-center gap-0.5">
                  <OutIcon className="size-3 text-tx" />
                  {rate(busiest.tx)}
                </span>
              </span>
            ) : (
              <span className={cn("tnum shrink-0", busiest.hot && "text-hot")} data-tip={busiest.tip}>
                {busiest.text}
              </span>
            )}
          </span>
        )}
      </p>

      <div className="mt-5 flex flex-wrap gap-x-12 gap-y-4 sm:mt-7">
        {[
          { label: tk("实时下行"), value: now.rx, Icon: InIcon, tone: "text-rx" },
          { label: tk("实时上行"), value: now.tx, Icon: OutIcon, tone: "text-tx" },
        ].map(({ label, value, Icon, tone }) => (
          <div key={label}>
            <div className="flex items-center gap-1.5 text-xs font-bold text-muted-foreground">
              <Icon className={cn("size-3.5", tone)} />
              {t(label)}
            </div>
            <RollingFigure
              value={value}
              format={rate}
              speedTone
              className="mt-1.5 block text-3xl/none font-bold tracking-tight sm:text-5xl/none"
            />
          </div>
        ))}
      </div>
      <Wake ids={liveNodes.map((n) => n.id)} />

      <dl
        className={cn(
          "mt-5 grid grid-cols-2 gap-x-4 gap-y-4 border-t pt-5 sm:mt-6 sm:pt-6",
          fiveCols
            ? "sm:grid-cols-6 sm:gap-y-5 md:flex md:flex-nowrap md:gap-x-3.5 lg:grid lg:grid-cols-6 lg:gap-x-4 lg:gap-y-5 xl:flex xl:flex-nowrap xl:gap-x-3.5"
            : "sm:flex sm:flex-wrap sm:gap-x-5 sm:gap-y-6 lg:max-xl:grid lg:max-xl:grid-cols-2 lg:max-xl:gap-x-8",
        )}
      >
        {showDaily && (
          <Stat
            tone="highlight"
            compact={fiveCols}
            prominentFoot={dailyComplete}
            label={t("当日流量")}
            tip={dailyTip}
            foot={dailyFoot}
            className={
              fiveCols
                ? "col-span-2 sm:col-span-3 md:flex-[1.35] lg:col-span-3 xl:flex-[1.35]"
                : "col-span-2 sm:min-w-[8.5rem] sm:flex-[1.5] lg:max-xl:col-span-1"
            }
          >
            <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="tnum whitespace-nowrap">↓ {daily.hasAny ? bytes(daily.down) : "—"}</span>
              <span className="tnum whitespace-nowrap">↑ {daily.hasAny ? bytes(daily.up) : "—"}</span>
            </span>
          </Stat>
        )}
        {showTraffic && (
          <Stat
            compact={fiveCols}
            label={t("本周期流量")}
            foot={`${t("累计")} ↓${bytes(add((n) => n.total_rx))} ↑${bytes(add((n) => n.total_tx))}`}
            className={
              fiveCols
                ? "col-span-2 sm:col-span-3 sm:border-l sm:pl-4 md:flex-[1.45] md:pl-3.5 lg:col-span-3 lg:pl-4 xl:flex-[1.45] xl:pl-3.5"
                : "col-span-2 sm:min-w-[8.5rem] sm:flex-[1.5] sm:border-l sm:pl-5 sm:first:border-l-0 sm:first:pl-0 lg:max-xl:col-span-1 lg:max-xl:border-l-0 lg:max-xl:pl-0"
            }
          >
            <span className={cn("flex flex-wrap items-baseline gap-y-0.5", fiveCols ? "gap-x-2" : "gap-x-3")}>
              <span className="tnum whitespace-nowrap">↓ {bytes(add((n) => n.month_rx))}</span>
              <span className="tnum whitespace-nowrap text-muted-foreground">↑ {bytes(add((n) => n.month_tx))}</span>
            </span>
          </Stat>
        )}
        {cost && (
          <Stat
            compact={fiveCols}
            label={t("月均支出")}
            foot={spend.count ? spent.second : t("还没有填写价格")}
            className={
              fiveCols
                ? "sm:col-span-2 md:flex-[0.9] md:border-l md:pl-3.5 lg:col-span-2 lg:border-l-0 lg:pl-0 xl:flex-[0.9] xl:border-l xl:pl-3.5"
                : "sm:min-w-[8.5rem] sm:flex-1 sm:border-l sm:pl-5 sm:first:border-l-0 sm:first:pl-0 lg:max-xl:col-span-1 lg:max-xl:border-l-0 lg:max-xl:pl-0"
            }
          >
            <span className="tnum">{spend.count ? spent.first : "—"}</span>
          </Stat>
        )}
        {cost && (
          <Stat
            compact={fiveCols}
            label={t("剩余价值")}
            foot={left.count ? kept.second : t("没有可折算的")}
            className={
              fiveCols
                ? "sm:col-span-2 sm:border-l sm:pl-4 md:flex-[0.9] md:pl-3.5 lg:col-span-2 lg:pl-4 xl:flex-[0.9] xl:pl-3.5"
                : "sm:min-w-[8.5rem] sm:flex-1 sm:border-l sm:pl-5 sm:first:border-l-0 sm:first:pl-0 lg:max-xl:col-span-1 lg:max-xl:border-l-0 lg:max-xl:pl-0"
            }
          >
            <span className="tnum">{left.count ? kept.first : "—"}</span>
          </Stat>
        )}
        <Stat
          compact={fiveCols}
          label={t("最近到期")}
          className={
            fiveCols
              ? "col-span-2 sm:col-span-2 sm:border-l sm:pl-4 md:flex-1 md:pl-3.5 lg:col-span-2 lg:pl-4 xl:flex-1 xl:pl-3.5"
              : "col-span-2 sm:min-w-[8.5rem] sm:flex-1 sm:border-l sm:pl-5 sm:first:border-l-0 sm:first:pl-0 lg:max-xl:col-span-1 lg:max-xl:border-l-0 lg:max-xl:pl-0"
          }
          foot={
            next ? (
              <span className={next.days < 0 ? "text-hot" : next.days <= 7 ? "text-warn" : undefined}>
                {next.days < 0 ? t("已过期 {n} 天", { n: -next.days }) : next.days === 0 ? t("今天到期") : t("{n} 天后", { n: next.days })}
              </span>
            ) : t("都没有到期日")
          }
        >
          {next && onOpen ? (
            <button
              type="button"
              onClick={() => onOpen(next.node.id)}
              className="block max-w-full cursor-pointer truncate text-left underline-offset-4 hover:underline"
              data-tip={t("查看 {name} 详情", { name: next.node.name })}
            >
              {next.node.name}
            </button>
          ) : (
            <span className="block truncate" data-tip={next?.node.name} data-tip-overflow="">{next ? next.node.name : "—"}</span>
          )}
        </Stat>
      </dl>

      {cost && (spend.count > 0 || left.count > 0) && (
        <p className="tnum mt-5 text-[11px] text-muted-foreground">
          {t("汇率")} 1 USD = ¥{(usd ?? 0).toFixed(4)} · {rates.live ? t("{date} 更新", { date: rates.date.slice(5) }) : t("参考值，未取到当日汇率")}
          {[...new Set([...spend.missing, ...left.missing])].length > 0 &&
            ` · ${t("{list} 无汇率，未计入", { list: [...new Set([...spend.missing, ...left.missing])].join(t("、")) })}`}
        </p>
      )}
    </div>
  )
}

export function Hero({ nodes, scope, region, onRegion, onOpen, summary, globe, cost, rates, primary, peak = "cpu" }: {
  nodes: Node[]
  scope: Node[]
  region: string | null
  onRegion: (code: string | null) => void
  onOpen?: (id: string) => void
  summary: boolean
  globe: boolean
  cost: boolean
  rates: Rates
  primary: "CNY" | "USD"
  peak?: HeroPeak
}) {
  const showGlobe = globe && scope.some((n) => n.country)
  if (!summary && !showGlobe) return <div className="h-24" />
  return (
    <section
      className={cn(
        "relative mx-auto grid w-full max-w-[1320px] items-center gap-x-10 gap-y-6 px-4 pt-4 pb-8 sm:gap-y-10 sm:px-6 sm:pb-12 lg:pt-6 lg:pb-14 xl:gap-x-10 [.tall-scene_&]:sm:pb-20 [.tall-scene_&]:lg:pb-36 [.tall-scene_&]:xl:pb-28",
        summary && showGlobe && "lg:grid-cols-[minmax(0,1fr)_auto]",
      )}
    >
      {summary && <Overview nodes={nodes} cost={cost} rates={rates} primary={primary} peak={peak} onOpen={onOpen} />}
      {showGlobe && <Regions nodes={scope} selected={region} onPick={onRegion} />}
    </section>
  )
}
