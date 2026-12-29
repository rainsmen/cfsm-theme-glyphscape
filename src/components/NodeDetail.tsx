import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react"

import { Skeleton } from "@/components/ui/skeleton"
import { daysLeft, monthUsage, showsTraffic } from "@/components/NodeCard"
import { LatencyChart, type PingRow } from "@/components/detail/LatencyChart"
import { ResourceCharts, ResourceSkeleton } from "@/components/detail/ResourceCharts"
import {
  CHART_MARGIN, PALETTE, pct, Placeholder, RING, Swatch, axisWidth, binaryAxis, useNarrow,
} from "@/components/detail/chart"
import type { Node } from "@/lib/api"
import { fetchServerHistory } from "@/lib/cfsmApi"
import { normalizeTsMs } from "@/lib/cfsmWs"
import { getLang, t, tk } from "@/lib/i18n"
import { mapHistoryToGlyphscape, ONLINE_THRESHOLD_MS, type MappedHistory } from "@/lib/cfsmAdapter"
import { addSample, isLiveRange, liveSample, withLive, type LiveHistory, type LiveSample } from "@/lib/liveHistory"
import { PingConfig, PingSummaryLines, buildNodeProbeLines } from "@/components/CardPing"
import { RouteBadge, RouteStrip } from "@/components/RouteBadge"
import { UnlockTable } from "@/components/UnlockBadges"
import { convert, remaining, type Rates } from "@/lib/cost"
import { DailyTrafficConfig, getTodayTrafficHours, summarizeTodayTraffic, useNodeTodayTraffic, withLiveTodayTraffic } from "@/lib/todayTraffic"
import {
  axisTop, beijingDayStartMs, bytes, cfsmWindows, cycle, despike, quarters, rollingMean, cpuName, FOREVER, money, pair, nextTrafficReset, trafficResetLabel,
  RATE_FLOOR, reporting, sinceSeen, snugRateAxis, withGaps, type Spacing,
} from "@/lib/format"

type TabKey = "resources" | "latency"

type Loaded = { nodeId: string; hours: number; attempt: number; history: MappedHistory; failed: string; at: number }

const EMPTY: MappedHistory = { metrics: [], ping: [], probes: {}, rows: [] }
const LIVE_HISTORY_CACHE_TTL_MS = 60_000
const LONG_HISTORY_CACHE_TTL_MS = 3 * 60_000

const UPTIME_SLICES = 96
const UPTIME_SLICES_NARROW = 48
const LATENCY_HEIGHT = "h-[clamp(18rem,45svh,28rem)]"

function windowOf(last: number | undefined, hours: number, step: number | undefined, gone: number): [number, number] {
  const end = last === undefined ? 0 : last + gone * (step ?? 0) * 1_000
  return [end - hours * 3_600_000, end]
}

function despikeWindow(points: { ts: number }[]): number {
  let step = Infinity
  for (let i = 1; i < points.length; i++) step = Math.min(step, points[i].ts - points[i - 1].ts)
  if (!Number.isFinite(step) || step <= 0) return 3
  return Math.min(15, Math.max(3, Math.round(420 / step) | 1))
}

function Fact({ label, value }: { label: string; value?: React.ReactNode }) {
  if (value === null || value === undefined || value === "") return null
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-4 border-b border-dashed py-2 last:border-b-0">
      <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="tnum min-w-0 text-right text-[13px] break-words">{value}</dd>
    </div>
  )
}

/**
 * Joins the present items with " · ". Each item is an inline-block, so a short
 * one moves to the next line whole instead of splitting at its spaces, while one
 * wider than the column (a vendor OS name on a phone) wraps inside its own box
 * rather than pushing the page sideways.
 */
function parts(...items: (string | undefined | null)[]): React.ReactNode {
  const kept = items.filter((s): s is string => !!s)
  if (!kept.length) return null
  return kept.map((s, i) => (
    <span key={i}>
      {i > 0 && " · "}
      <span className="inline-block max-w-full break-words">{s}</span>
    </span>
  ))
}

function Facts({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="@container min-w-0">
      <h3 className="mb-1 text-[11px] font-medium tracking-[0.12em] text-muted-foreground uppercase">{title}</h3>
      <dl>{children}</dl>
    </section>
  )
}

const RESOURCE_KEYS = ["cpu", "mem_used", "swap_used", "rx", "tx", "disk_used", "tcp", "udp", "procs"] as const

export function NodeDetail({
  node,
  allowLongHistory,
  price,
  rates,
  primary,
  turnstileEnabled,
  onUnauthorized,
  onForbidden,
  tab: controlledTab,
  onTab
}: {
  node: Node
  allowLongHistory: boolean
  price: boolean
  rates: Rates
  primary: "CNY" | "USD"
  turnstileEnabled: boolean
  onUnauthorized: (baseUrl: string) => void
  onForbidden: (baseUrl: string) => void
  tab?: TabKey
  onTab?: (tab: TabKey) => void
}) {
  const ranges = useMemo(() => cfsmWindows(allowLongHistory), [allowLongHistory])
  const tab = controlledTab ?? "resources"

  const [chartsMounted, setChartsMounted] = useState(false)
  useEffect(() => {
    const id = requestAnimationFrame(() => setChartsMounted(true))
    return () => cancelAnimationFrame(id)
  }, [])

  // Default window 0.167 hours (10m) per theme-develop.md
  const [rawHours, setRawHours] = useState(0.167)
  const hours = ranges.some((r) => r.hours === rawHours) ? rawHours : 0.167

  const [smooth, setSmooth] = useState(false)
  const [showLoss, setShowLoss] = useState(true)
  const [hiddenProbes, setHiddenProbes] = useState<number[]>([])
  const cache = useRef<Loaded | null>(null)
  const historyCache = useRef(new Map<string, { history: MappedHistory; at: number }>())
  const inflight = useRef(new Map<string, Promise<MappedHistory | string>>())
  const scrolledLatencyForRef = useRef<string | null>(null)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [, startDrawing] = useTransition()
  const narrow = useNarrow()

  // Every push since the page opened, so the ranges up to an hour move on with the
  // live data rather than standing where it was read (see `withLive`). Taken in
  // render, as the node arrives, so each push draws in the commit that brings it.
  const [tail, setTail] = useState<{ node: Node | null; samples: LiveSample[] }>({ node: null, samples: [] })
  if (tail.node !== node) {
    const kept = tail.node?.id === node.id ? tail.samples : []
    setTail({ node, samples: addSample(kept, liveSample(node)) })
  }

  const current = loaded?.nodeId === node.id ? loaded : undefined
  const shownHours = current?.hours ?? hours
  const failed = current?.failed ?? ""
  const history = current?.history ?? null
  const data = useMemo(
    (): LiveHistory | null =>
      history && !failed && isLiveRange(shownHours) ? withLive(history, tail.samples, shownHours) : history,
    [history, failed, shownHours, tail.samples],
  )
  const stale = !!current && (current.hours !== hours || current.attempt !== attempt)

  const area = useRef<HTMLDivElement>(null)
  const latencyArea = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    const measure = () => setWidth(Math.round(el.clientWidth / 8) * 8)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])

  const panelWidth = innerWidth >= 1024 ? (width - 40) / 2 : width
  const plot = Math.max(120, panelWidth - axisWidth(narrow) - CHART_MARGIN.right)
  const widePlot = panelWidth === width ? null : Math.max(120, width - axisWidth(narrow) - CHART_MARGIN.right)
  const latencyRightWidth = showLoss ? (narrow ? 36 : 44) + 6 : CHART_MARGIN.right
  const latencyPlot = Math.max(120, width - axisWidth(narrow) - latencyRightWidth)

  // Fetch /api/history/all on open, range switch (after TTL expiry), or retry — never on a timer.
  useEffect(() => {
    let active = true
    const cached = cache.current
    if (cached && cached.nodeId === node.id && cached.hours === hours && cached.attempt === attempt) {
      return
    }

    const settle = (history: MappedHistory, failMsg = "") => {
      if (!active) return
      const next: Loaded = { nodeId: node.id, hours, attempt, history, failed: failMsg, at: Date.now() }
      cache.current = next
      startDrawing(() => setLoaded(next))
    }

    const cacheKey = `${node.id}\0${hours}`
    const ttl = isLiveRange(hours) ? LIVE_HISTORY_CACHE_TTL_MS : LONG_HISTORY_CACHE_TTL_MS
    if (attempt === 0) {
      const hit = historyCache.current.get(cacheKey)
      if (hit && Date.now() - hit.at < ttl) {
        settle(hit.history)
        return
      }
    }

    const inflightKey = `${cacheKey}\0${attempt}`
    let request = inflight.current.get(inflightKey)
    if (!request) {
      request = fetchServerHistory(node.rawId, hours, node.apiBase, turnstileEnabled, {
        onUnauthorized,
        onForbidden,
      })
        .then((res): MappedHistory | string =>
          res.error || !Array.isArray(res.data)
            ? res.error || tk("无法读取历史数据")
            : mapHistoryToGlyphscape(res.data, node, node.siteConfig),
        )
        .catch((e: Error) => e.message || tk("网络异常"))
        .finally(() => {
          if (inflight.current.get(inflightKey) === request) {
            inflight.current.delete(inflightKey)
          }
        })
      inflight.current.set(inflightKey, request)
    }
    void request.then((result) => {
      if (typeof result === "string") {
        settle(EMPTY, result)
      } else {
        historyCache.current.set(cacheKey, { history: result, at: Date.now() })
        settle(result)
      }
    })

    return () => {
      active = false
    }
  }, [node.id, node.rawId, node.apiBase, hours, attempt, turnstileEnabled, onUnauthorized, onForbidden])

  const shownKey = current ? `detail:${current.nodeId}:${current.hours}:${current.attempt}` : ""
  const [painted, setPainted] = useState("")
  useEffect(() => {
    if (!shownKey) return
    let second = 0
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setPainted(shownKey))
    })
    return () => {
      cancelAnimationFrame(first)
      cancelAnimationFrame(second)
    }
  }, [shownKey])

  const [drawnStage, setDrawnStage] = useState("")
  const [zoomSlot, setZoomSlot] = useState<HTMLElement | null>(null)

  const floorKey = `${node.id}:${width}`
  const [floor, setFloor] = useState({ key: "", height: 0 })
  const region = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = content.current
    if (!el) return
    const watch = new ResizeObserver(() => {
      const height = el.offsetHeight
      const room = Math.max(0, document.documentElement.scrollHeight - innerHeight - scrollY)
      setFloor((f) => {
        const held = f.key === floorKey ? f.height : 0
        if (height >= held) return height === held ? f : { key: floorKey, height }
        const next = Math.max(height, held - room)
        return next === held ? f : { key: floorKey, height: next }
      })
    })
    watch.observe(el)
    return () => watch.disconnect()
  }, [floorKey])

  useEffect(() => {
    let frame = 0
    const relax = () => {
      frame = 0
      const outer = region.current
      const inner = content.current
      if (!outer || !inner) return
      const reach = Math.ceil(innerHeight - outer.getBoundingClientRect().top)
      setFloor((f) => {
        if (f.key !== floorKey || f.height <= inner.offsetHeight) return f
        const height = Math.max(inner.offsetHeight, Math.min(f.height, reach))
        return height === f.height ? f : { key: floorKey, height }
      })
    }
    const scrolled = () => {
      frame ||= requestAnimationFrame(relax)
    }
    addEventListener("scroll", scrolled, { passive: true })
    return () => {
      removeEventListener("scroll", scrolled)
      cancelAnimationFrame(frame)
    }
  }, [floorKey])

  const minHeight = floor.key === floorKey ? floor.height : 0
  const m = node.metrics

  const pingSeries = useMemo(
    () =>
      [...new Set((data?.ping ?? []).map((p) => p.task_id))]
        .map((id) => {
          const points = (data?.ping ?? []).filter((p) => p.task_id === id)
          const loss = data?.loss?.[id]
          return { id, name: data?.probes?.[id] ?? t("探测 {n}", { n: id }), points, loss }
        })
        .filter((s) => s.points.length > 0),
    [data],
  )
  const probeOrder = useMemo(() => pingSeries.map((s) => s.id), [pingSeries])

  const metricRows = useMemo(() => {
    const lift = (v: number) => Math.max(v, RATE_FLOOR)
    return (data?.metrics ?? []).map((p) => ({
      ...p,
      ts: p.ts * 1_000,
      cpu_band: [p.cpu, p.cpu],
      rx: lift(p.net_rx),
      tx: lift(p.net_tx),
      rx_band: [lift(p.net_rx), lift(p.net_rx)],
      tx_band: [lift(p.net_tx), lift(p.net_tx)],
    }))
  }, [data])

  // Where the history meets the live points across the hub's cache (see `withLive`).
  const joinedAt = data?.joined?.[1]
  // How the rows' gaps are read (see `Spacing`): drawn on across where the
  // history meets the live points, at least the history's own spacing apart,
  // and never a gap short of the five minutes the hub calls a node offline after.
  const step = data?.step
  const spacing = useMemo(
    (): Spacing => ({
      joined: joinedAt === undefined ? undefined : joinedAt * 1_000,
      floor: (step ?? 0) * 1_000,
      least: ONLINE_THRESHOLD_MS,
    }),
    [joinedAt, step],
  )
  const { chartRows, solo } = useMemo(() => {
    const rows = withGaps(metricRows, spacing) as Record<string, unknown>[]
    const soloSet = new Set<string>()
    const has = (r: Record<string, unknown> | undefined, k: string) => r?.[k] !== undefined && r[k] !== null
    rows.forEach((r, i) => {
      for (const k of RESOURCE_KEYS) {
        if (has(r, k) && !has(rows[i - 1], k) && !has(rows[i + 1], k)) {
          r.solo = { ...(r.solo as object), [k]: true }
          soloSet.add(k)
        }
      }
    })
    return { chartRows: rows as { ts: number }[], solo: soloSet }
  }, [metricRows, spacing])

  const peak = useMemo(() => ({ cpu: null, net: null }), [])

  const axes = useMemo(() => {
    const max = (pick: (m: (typeof metricRows)[number]) => number) =>
      metricRows.reduce((hi, item) => Math.max(hi, pick(item)), 0)
    const cpu = axisTop(max((item) => item.cpu_band[1]), 4, 100)
    const mem = Math.max(node.mem_total, max((item) => item.swap_used ?? 0))
    const counts = axisTop(max((item) => Math.max(item.tcp ?? 0, item.udp ?? 0, item.procs ?? 0)), 8, Infinity)
    return {
      cpu: { domain: [0, cpu], ticks: quarters(cpu) },
      mem: binaryAxis(mem),
      counts: { domain: [0, counts], ticks: quarters(counts) },
      rate: snugRateAxis(
        metricRows.reduce((lo, item) => Math.min(lo, item.rx, item.tx), Infinity),
        max((item) => Math.max(item.rx_band[1], item.tx_band[1])),
      ),
    }
  }, [metricRows, node.mem_total])

  const has = useMemo(() => {
    const rows = data?.metrics ?? []
    return {
      swap: node.swap_total > 0 && rows.some((item) => item.swap_used !== undefined),
      counts: rows.some((item) => item.tcp !== undefined || item.procs !== undefined),
    }
  }, [data, node.swap_total])

  const gone = !node.online && step ? Math.floor(sinceSeen(node) / step) : 0
  const lastMetric = metricRows.length ? metricRows[metricRows.length - 1].ts : undefined
  const resourceWindow = useMemo(
    () => windowOf(lastMetric, shownHours, step, gone),
    [lastMetric, shownHours, step, gone],
  )

  const availability = useMemo(() => {
    const rows = metricRows
    const count = Math.max(1, Math.min(narrow ? UPTIME_SLICES_NARROW : UPTIME_SLICES, rows.length))
    return reporting(rows.map((r) => r.ts), resourceWindow, count, spacing)
  }, [metricRows, narrow, resourceWindow, spacing])

  const shownProbes = useMemo(
    () => pingSeries.filter((s) => !hiddenProbes.includes(s.id)),
    [pingSeries, hiddenProbes],
  )
  const spread = useMemo(() => {
    const typical = shownProbes.flatMap((s) => {
      const answered = s.points.flatMap((p) => (p.latency === null ? [] : [p.latency])).sort((a, b) => a - b)
      return answered.length ? [answered[answered.length >> 1]] : []
    })
    return typical.length > 1 && Math.max(...typical) >= 6 * Math.max(1, Math.min(...typical))
  }, [shownProbes])

  const style = useCallback(
    (id: number) => PALETTE[Math.max(0, pingSeries.findIndex((p) => p.id === id)) % PALETTE.length],
    [pingSeries],
  )

  const pingRows = useMemo(() => {
    const rows = new Map<number, PingRow>()
    for (const s of pingSeries) {
      const windowSize = despikeWindow(s.points)
      const smoothed = despike(s.points.map((p) => p.latency), windowSize)
      const trend = rollingMean(smoothed, Math.max(5, Math.round(s.points.length / 30)) | 1)
      s.points.forEach((p, i) => {
        const row: PingRow = rows.get(p.ts) ?? { ts: p.ts * 1_000 }
        row[`t${s.id}`] = p.latency
        row[`s${s.id}`] = smoothed[i]
        row[`m${s.id}`] = trend[i]
        row[`l${s.id}`] = p.loss ?? null
        if (p.lossInferred) row[`li${s.id}`] = 1
        row[`b${s.id}`] = p.latency === null ? null : [p.latency, p.latency]
        row[`c${s.id}`] = smoothed[i] === null ? null : [smoothed[i]!, smoothed[i]!]
        rows.set(p.ts, row)
      })
    }
    return [...rows.values()].sort((a, b) => a.ts - b.ts)
  }, [pingSeries])

  const lastPing = pingRows.length ? pingRows[pingRows.length - 1].ts : undefined
  const latencyWindow = useMemo(
    () => windowOf(lastPing, shownHours, step, gone),
    [lastPing, shownHours, step, gone],
  )

  const staging = !failed && !!data && data.metrics.length > 0 && drawnStage !== shownKey
  const dim = !!data && (stale || painted !== shownKey || staging)

  const days = daysLeft(node)
  const showPrice = price && node.priced && node.sysConfig?.show_price !== false
  const showExpire = node.sysConfig?.show_expire !== false
  const showTf = showsTraffic(node)
  const dailyCfg = useContext(DailyTrafficConfig)
  const canReuseHistoryForDaily = Boolean(
    !node.hasNativeDailyTraffic &&
      data &&
      !failed &&
      data.rows.length > 0 &&
      shownHours >= getTodayTrafficHours(beijingDayStartMs(), Date.now()),
  )
  const fetchedDaily = useNodeTodayTraffic({
    rawId: node.rawId,
    apiBase: node.apiBase,
    enabled: showTf && dailyCfg.enabled && !node.hasNativeDailyTraffic && !canReuseHistoryForDaily,
    turnstileEnabled,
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
    const counters = {
      monthTx: node.month_tx,
      monthRx: node.month_rx,
      totalTx: node.total_tx,
      totalRx: node.total_rx,
      timestampMs: normalizeTsMs(node.cfsmServer.timestamp || node.cfsmServer.last_updated) || undefined,
    }
    const base =
      canReuseHistoryForDaily && data
        ? (() => {
            const nowMs = Date.now()
            return summarizeTodayTraffic(data.rows, beijingDayStartMs(nowMs), nowMs, counters)
          })()
        : fetchedDaily
    return withLiveTodayTraffic(base, counters)
  }, [
    showTf,
    dailyCfg.enabled,
    node.hasNativeDailyTraffic,
    node.day_tx,
    node.day_rx,
    canReuseHistoryForDaily,
    data,
    fetchedDaily,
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
  const reset = nextTrafficReset(node.traffic_reset_day)
  const resetLabel = trafficResetLabel(node.traffic_reset_day)
  const worth = showPrice ? remaining(node, days) : null
  const both = (amount: number) => {
    const c = convert(amount, node.currency, rates)
    if (!c) return money(amount, node.currency)
    const pairTexts = primary === "CNY" ? [money(c.cny, "CNY"), money(c.usd, "USD")] : [money(c.usd, "USD"), money(c.cny, "CNY")]
    return pairTexts.join(" · ")
  }
  const billedIn = node.currency.toUpperCase()
  const used = monthUsage(node)
  const pingSettings = useContext(PingConfig)
  const routeByProbeId = useMemo(() => {
    const idMap: Record<"ct" | "cu" | "cm", number> = { ct: 1, cu: 2, cm: 3 }
    return new Map(node.routes.map((r) => [idMap[r.key], r]))
  }, [node.routes])
  const pingLines = useMemo(
    () => (pingSettings.show ? buildNodeProbeLines(node, pingSettings.probes) : []),
    [pingSettings.show, node, pingSettings.probes],
  )
  const openLatencyChart = useCallback(() => {
    onTab?.("latency")
    scrolledLatencyForRef.current = node.id
    latencyArea.current?.scrollIntoView({ behavior: "smooth", block: "start" })
  }, [onTab, node.id])
  const hasData = Boolean(data)
  useEffect(() => {
    if (tab !== "latency") {
      scrolledLatencyForRef.current = null
      return
    }
    if (!chartsMounted || !hasData || scrolledLatencyForRef.current === node.id) return
    scrolledLatencyForRef.current = node.id
    const id = requestAnimationFrame(() => {
      latencyArea.current?.scrollIntoView({ behavior: "smooth", block: "start" })
    })
    return () => cancelAnimationFrame(id)
  }, [tab, chartsMounted, hasData, node.id])
  const pingNow = pingLines.length ? <PingSummaryLines lines={pingLines} layout={pingSettings.layout} onClick={openLatencyChart} /> : null
  const expired = days !== null && days < 0
  // `aside` marks the bracketed conversion, which follows the price without a separator.
  const renewal: { text: string; tone?: string; aside?: boolean }[] = [
    ...(showPrice
      ? node.price > 0
        ? [
            { text: `${money(node.price, node.currency)} / ${cycle(node.billing_cycle)}` },
            ...(billedIn === "CNY" || billedIn === "USD" ? [] : [{ text: t("（≈ {v}）", { v: both(node.price) }), aside: true }]),
          ]
        : [{ text: t("免费") }]
      : []),
    ...(showExpire
      ? [!node.expires_at
          ? { text: t("长期") }
          : expired
            ? { text: `${node.expires_at} ${t("已过期 {n} 天", { n: -days })}`, tone: "text-warn" }
            : { text: t("{date} 到期", { date: node.expires_at }) }]
      : []),
  ]

  return (
    <div className="space-y-4">
      <div className="grid gap-x-10 gap-y-6 md:grid-cols-2">
        <Facts title={t("机器")}>
          <Fact label={t("系统")} value={parts(node.os, node.kernel)} />
          <Fact
            label="CPU"
            value={node.cpu_name ? `${cpuName(node.cpu_name)} × ${node.cpu_cores}` : t("{n} 核", { n: node.cpu_cores })}
          />
          <Fact label={t("内存 / 硬盘")} value={`${bytes(node.mem_total)} / ${bytes(node.disk_total)}`} />
          <Fact
            label={t("架构")}
            value={parts(node.arch, node.virt !== "none" ? node.virt : "", m ? t("{n} 进程", { n: m.procs }) : "")}
          />
          <Fact label={t("负载")} value={m ? m.load.map((n) => n.toFixed(2)).join(" · ") : null} />
          <Fact
            label={t("Swap / 连接")}
            value={
              m
                ? parts(node.swap_total > 0 ? pair(m.swap_used, node.swap_total) : "", `TCP ${m.tcp}`, `UDP ${m.udp}`)
                : null
            }
          />
          {node.diskIo && (
            <Fact
              label={t("磁盘 I/O")}
              value={`${t("读")} ${bytes(node.diskIo.read_bps, 1)}/s · ${t("写")} ${bytes(node.diskIo.write_bps, 1)}/s · Util ${pct(node.diskIo.util.toFixed(1))}`}
            />
          )}
          {node.gpuItems.length > 0 && (
            <Fact
              label="GPU"
              value={node.gpuItems.map((g) => `${g.name}${typeof g.info === "number" ? ` (${g.info}%)` : ""}`).join(" · ")}
            />
          )}
          <Fact
            label={t("网络可达")}
            value={parts(node.ipv4Ok ? t("IPv4 可达") : null, node.ipv6Ok ? t("IPv6 可达") : null)}
          />
          {node.routes.some((r) => r.go) ? (
            // A hub that reports outbound routes gets one row per direction.
            <>
              <Fact label={t("三网去程")} value={<RouteStrip routes={node.routes} side="go" className="justify-end" />} />
              {node.routes.some((r) => r.back) && (
                <Fact label={t("三网回程")} value={<RouteStrip routes={node.routes} side="back" className="justify-end" />} />
              )}
            </>
          ) : (
            <Fact
              label={t("三网线路")}
              value={node.routes.length > 0 ? <RouteStrip routes={node.routes} className="justify-end" /> : null}
            />
          )}
        </Facts>
        <div className="min-w-0 space-y-6">
          <Facts title={t("流量")}>
            {showTf && (
              <Fact
                label={t("本期流量")}
                value={[
                  node.traffic_limit > 0 ? pair(used, node.traffic_limit) : `${bytes(used)} · ${FOREVER}`,
                  node.traffic_limit > 0 ? t(TRAFFIC_MODES[node.traffic_mode] ?? "") : "",
                ].filter(Boolean).join(" · ")}
              />
            )}
            {showTf && <Fact label={t("本周期出入站")} value={`↑ ${bytes(node.month_tx)} · ↓ ${bytes(node.month_rx)}`} />}
            {showTf && dailyCfg.enabled && (
              <Fact
                label={t("当日出入站")}
                value={
                  <span data-tip={dailyTip}>
                    {dailyTraffic?.hasSamples
                      ? `↑ ${dailyTraffic.hasUp !== false ? bytes(dailyTraffic.up) : "—"} · ↓ ${dailyTraffic.hasDown !== false ? bytes(dailyTraffic.down) : "—"}`
                      : "—"}
                  </span>
                }
              />
            )}
            {showTf && <Fact label={t("流量重置")} value={reset ? `${reset.date} (${t("北京时间")}) · ${resetLabel}` : resetLabel} />}
            <Fact label={t("实时速率")} value={m ? `↑ ${bytes(m.net_tx, 1)}/s · ↓ ${bytes(m.net_rx, 1)}/s` : null} />
            <Fact label={t("累计流量")} value={`↑ ${bytes(node.total_tx)} · ↓ ${bytes(node.total_rx)}`} />
            <Fact label={t("延迟")} value={pingNow} />
          </Facts>
          {(showPrice || showExpire) && (
            <Facts title={showPrice ? t("费用") : t("到期")}>
              <Fact
                label={showPrice ? t("续费") : t("到期")}
                value={renewal.map((part, i) => (
                  <span key={i}>
                    {i > 0 && (part.aside ? (getLang() === "zh" || getLang() === "zh-TW" ? "" : " ") : renewal[i - 1].aside ? (getLang() === "en" ? " · " : "· ") : " · ")}
                    <span className={`whitespace-nowrap ${part.tone ?? ""}`}>{part.text}</span>
                  </span>
                ))}
              />
              <Fact
                label={t("剩余价值")}
                value={
                  worth !== null ? (
                    `${both(worth)} · ${t("剩 {n} 天", { n: days })}`
                  ) : showPrice && days !== null && days <= 0 && node.price > 0 ? (
                    <span className="text-warn">{days === 0 ? t("今天到期") : t("已过期 {n} 天", { n: -days })}</span>
                  ) : null
                }
              />
            </Facts>
          )}
          {node.unlock && <UnlockTable info={node.unlock} />}
        </div>
      </div>

      <div ref={area} id="node-charts" className="space-y-3 scroll-mt-4 border-t pt-3">
        <div role="tablist" aria-label={t("图表")} className="flex gap-5 border-b">
          <button
            id="node-tab-detail"
            type="button"
            role="tab"
            aria-selected
            aria-controls="node-tabpanel"
            className={`-mb-px inline-flex min-h-9 items-center border-b-2 border-foreground px-0.5 text-sm font-medium text-foreground transition-colors sm:min-h-8 ${RING}`}
          >
            {t("详情")}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div role="group" aria-label={t("时间范围")} className="flex flex-wrap gap-1">
            {ranges.map((r) => (
              <button
                key={r.hours}
                type="button"
                aria-pressed={hours === r.hours}
                onClick={() => setRawHours(r.hours)}
                className={`inline-flex min-h-8 items-center justify-center rounded-full px-2.5 text-xs whitespace-nowrap transition-colors sm:min-h-6 ${RING} ${
                  hours === r.hours
                    ? "bg-muted text-foreground ring-1 ring-border"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div
        ref={region}
        id="node-tabpanel"
        role="tabpanel"
        aria-labelledby="node-tab-detail"
        style={minHeight ? { minHeight } : undefined}
      >
        <div ref={content}>
          {!data || !chartsMounted ? (
            <div className="space-y-7" aria-busy>
              <ResourceSkeleton />
              <Skeleton className={`${LATENCY_HEIGHT} w-full`} />
            </div>
          ) : (
            <div aria-busy={dim} className={`transition-opacity duration-300 ${dim ? "opacity-60" : ""}`}>
              {failed ? (
                <Placeholder className={LATENCY_HEIGHT} tone="error">
                  <span>{t("读取历史数据失败：")}{t(failed)}</span>
                  <button
                    type="button"
                    className={`rounded-md border px-2.5 py-1 text-xs text-foreground hover:bg-muted ${RING}`}
                    onClick={() => setAttempt((n) => n + 1)}
                  >
                    {t("重试")}
                  </button>
                </Placeholder>
              ) : (
                <div className="space-y-7">
                  {data.metrics.length === 0 ? (
                    <Placeholder className="h-44">{t("这段时间没有历史数据")}</Placeholder>
                  ) : (
                    <ResourceCharts
                      rows={chartRows}
                      window={resourceWindow}
                      plot={plot}
                      widePlot={widePlot}
                      narrow={narrow}
                      solo={solo}
                      axes={axes}
                      peak={peak}
                      has={has}
                      availability={availability}
                      hours={shownHours}
                      memTotal={node.mem_total}
                      swapTotal={node.swap_total}
                      diskTotal={node.disk_total}
                      stage={shownKey}
                      onDrawn={setDrawnStage}
                    />
                  )}

                  <section ref={latencyArea} id="node-latency-chart" className="scroll-mt-4 space-y-3 border-t pt-5">
                    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                      <h4 className="flex flex-wrap items-center gap-2 text-xs leading-5 font-medium text-muted-foreground">
                        <span>{t("延迟与丢包")}</span>
                        <span className="inline-flex items-center gap-1.5 font-normal opacity-80">
                          <span aria-hidden>·</span>
                          <span className="inline-flex items-center gap-1">
                            <svg width="12" height="10" viewBox="0 0 12 10" aria-hidden>
                              <line x1="0" y1="5" x2="12" y2="5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                            </svg>
                            {t("折线延迟")}
                          </span>
                          <span aria-hidden>·</span>
                          <span className="inline-flex items-center gap-1">
                            <svg width="12" height="10" viewBox="0 0 12 10" aria-hidden>
                              <rect x="0.5" y="5" width="2.8" height="4.5" rx="0.6" fill="currentColor" fillOpacity="0.5" />
                              <rect x="4.6" y="2" width="2.8" height="7.5" rx="0.6" fill="currentColor" fillOpacity="0.7" />
                              <rect x="8.7" y="4" width="2.8" height="5.5" rx="0.6" fill="currentColor" fillOpacity="0.5" />
                            </svg>
                            {t("柱状丢包")}
                          </span>
                        </span>
                      </h4>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={showLoss}
                          onClick={() => setShowLoss((s) => !s)}
                          data-tip={t("显示或隐藏右侧副坐标轴丢包率柱状图")}
                          className={`inline-flex min-h-8 items-center gap-2 rounded-md px-1 text-xs text-muted-foreground hover:text-foreground sm:min-h-6 ${RING}`}
                        >
                          <span
                            aria-hidden
                            className={`relative h-4 w-7 rounded-full transition-colors ${showLoss ? "bg-primary" : "bg-muted ring-1 ring-border ring-inset"}`}
                          >
                            <span
                              className={`absolute top-0.5 left-0.5 size-3 rounded-full shadow-sm transition-transform ${
                                showLoss ? "translate-x-3 bg-primary-foreground" : "bg-muted-foreground/70"
                              }`}
                            />
                          </span>
                          {t("丢包柱状")}
                        </button>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={smooth}
                          onClick={() => setSmooth((s) => !s)}
                          data-tip={t("滤掉偶发的单点尖峰")}
                          className={`inline-flex min-h-8 items-center gap-2 rounded-md px-1 text-xs text-muted-foreground hover:text-foreground sm:min-h-6 ${RING}`}
                        >
                          <span
                            aria-hidden
                            className={`relative h-4 w-7 rounded-full transition-colors ${smooth ? "bg-primary" : "bg-muted ring-1 ring-border ring-inset"}`}
                          >
                            <span
                              className={`absolute top-0.5 left-0.5 size-3 rounded-full shadow-sm transition-transform ${
                                smooth ? "translate-x-3 bg-primary-foreground" : "bg-muted-foreground/70"
                              }`}
                            />
                          </span>
                          {t("削峰")}
                        </button>
                        <span ref={setZoomSlot} className="contents" />
                      </div>
                    </div>

                    {pingSeries.length === 0 ? (
                      <Placeholder className={LATENCY_HEIGHT}>{t("这段时间没有延迟数据")}</Placeholder>
                    ) : (
                      <div className="space-y-3">
                        <div className={`w-full text-muted-foreground ${LATENCY_HEIGHT}`}>
                          {shownProbes.length === 0 ? (
                            <Placeholder className="h-full">{t("没有选中任何探测")}</Placeholder>
                          ) : (
                            <LatencyChart
                              key={`${node.id}:${shownHours}`}
                              rows={pingRows}
                              window={latencyWindow}
                              plot={latencyPlot}
                              narrow={narrow}
                              probes={shownProbes}
                              order={probeOrder}
                              style={style}
                              spread={spread}
                              smooth={smooth}
                              showLoss={showLoss}
                              hours={shownHours}
                              controls={zoomSlot}
                            />
                          )}
                        </div>

                        {(pingSeries.length > 1 ||
                          pingSeries.some((s) => s.loss !== undefined && s.loss > 0) ||
                          pingSeries.some((s) => routeByProbeId.has(s.id))) && (
                          <div className="flex flex-wrap items-center justify-center gap-1.5">
                            {pingSeries.map((s) => {
                              const shown = !hiddenProbes.includes(s.id)
                              const route = routeByProbeId.get(s.id)
                              return (
                                <button
                                  key={s.id}
                                  type="button"
                                  aria-pressed={shown}
                                  onClick={() =>
                                    setHiddenProbes((h) => (shown ? [...h, s.id] : h.filter((id) => id !== s.id)))
                                  }
                                  className={`inline-flex min-h-9 items-center gap-1.5 rounded-md border px-2 text-xs transition-opacity sm:min-h-7 ${RING} ${
                                    shown ? "" : "opacity-40"
                                  }`}
                                >
                                  <Swatch color={style(s.id).stroke} />
                                  {s.name}
                                  {route && <RouteBadge route={route} compact />}
                                  {s.loss !== undefined && s.loss > 0 && (
                                    <span className="tnum opacity-60">
                                      {t("丢")} {pct(s.loss < 1 ? "<1" : Math.round(s.loss))}
                                    </span>
                                  )}
                                </button>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </section>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

const TRAFFIC_MODES: Record<string, string> = { sum: tk("双向"), up: tk("仅上行"), down: tk("仅下行"), max: tk("上下行取大") }
