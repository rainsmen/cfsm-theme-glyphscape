import { createContext, memo, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"

import { InIcon, OutIcon } from "@/components/icons"
import { RouteBadge, RouteStrip } from "@/components/RouteBadge"
import { evenGrain, nodeThroughput, SPEED_GAP, type Node } from "@/lib/api"
import { getCfsmCarriers, isProbeHiddenValue } from "@/lib/cfsmAdapter"
import { rate } from "@/lib/format"
import { t } from "@/lib/i18n"
import { blockTier, MID_MS, SLOW_MS } from "@/lib/latency"
import { carrierName, routeText, type RouteEntry } from "@/lib/routeType"
import { openInNewTab } from "@/lib/route"
import { cn } from "@/lib/utils"

export type PingStyle = "blocks" | "chart" | "compact"
export type EmptyPingMode = "compact" | "info" | "placeholder"
/** `rows`: one carrier per line (1 × 4). `grid`: two carriers per line (2 × 2). */
export type PingLayout = "rows" | "grid"
export type PingSettings = {
  show: boolean
  probes: string
  layout: PingLayout
  hours?: number
  style: PingStyle
  /** Resolved mode: the setting's `auto` is decided upstream from whether any node has latency. */
  emptyMode: EmptyPingMode
  /** Lines the empty fill is sized to: the most any card draws (`maxProbeLines`). */
  ghostLines?: number
}
export const PingConfig = createContext<PingSettings>({
  show: true,
  probes: "",
  layout: "rows",
  hours: 2,
  style: "blocks",
  emptyMode: "compact",
})

export type ProbeSeriesPoint = { ts: number; value: number | null }

export type ProbeLine = {
  id: number
  key: string
  name: string
  route?: RouteEntry
  /** Latest round trip in ms, null for a timeout, undefined when no samples exist. */
  latest: number | null | undefined
  /** Latest packet loss percentage, null for timeout, undefined if unavailable. */
  loss: number | null | undefined
  /** Average packet loss percentage across the 2h window slots, when available. */
  avgLoss?: number | null | undefined
  slots: (number | null | undefined)[]
  slotTimes: (number | undefined)[]
  lossSlots?: (number | null | undefined)[]
  lossSlotTimes?: (number | undefined)[]
  /** Real chronological samples (from backend 2h window or live WS accumulation), excluding hidden probes. */
  series: ProbeSeriesPoint[]
  lossSeries?: ProbeSeriesPoint[]
  typical: number | null
}

const median = (xs: number[]) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  return s.length % 2 ? s[s.length >> 1] : (s[(s.length >> 1) - 1] + s[s.length >> 1]) / 2
}

const toMetricNumber = (v: unknown): number | null | undefined => {
  if (v === null) return null
  if (isProbeHiddenValue(v as number | string | null | false | undefined)) return undefined
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(0, n) : undefined
}

/** `false` (or `'false'` / `''`): the probe is not configured. Unlike `isProbeHiddenValue`, a missing value is not. */
const isProbeOff = (v: unknown) => v === false || v === "false" || v === ""

/**
 * Whether the admin has turned this probe off for the node (its target cleared, or
 * set to 0), so it leaves the card on the next report rather than once its last old
 * point has left the 2-hour window. Like the hub's own dashboard
 * (`isDisabledByLatestLoss` in its `useServerCardData.js`) it reads the live values
 * first and, when the REST snapshot has dropped them, the window's last point. It
 * asks more than the hub, though: ping and loss must both read `false` (a loss of 0
 * is a valid 0 %, a ping of `null` a timeout). The hub can go by the loss alone
 * because it puts such probes back to fill its panel; this theme does not, and an
 * agent that reports ping without loss would lose its rows.
 */
function isProbeDisabled(node: Node, c: ReturnType<typeof getCfsmCarriers>[number]) {
  const offOrAbsent = (v: unknown) => v === undefined || isProbeOff(v)
  const server = node.cfsmServer
  const livePing = server[c.pingField] as unknown
  const liveLoss = server[c.lossField] as unknown
  if (livePing !== undefined || liveLoss !== undefined) return offOrAbsent(livePing) && offOrAbsent(liveLoss)
  if (c.windowKey === undefined) return false
  const lastOf = (w: unknown) => (Array.isArray(w) && w.length ? w[w.length - 1]?.[c.windowKey!] : undefined)
  const lastPing = lastOf(node.cfsmPing)
  const lastLoss = lastOf(node.cfsmLoss)
  return (lastPing !== undefined || lastLoss !== undefined) && offOrAbsent(lastPing) && offOrAbsent(lastLoss)
}

/**
 * The carriers a node actually reports (live ping/loss or a visible window point),
 * in backend order, less those the admin has turned off.
 */
function probeCandidates(node: Node) {
  const allowWindowBlocks = node.sysConfig?.show_three_net_details !== false
  const server = node.cfsmServer
  const pingWindow = allowWindowBlocks && Array.isArray(node.cfsmPing) ? node.cfsmPing : []
  return getCfsmCarriers(node.siteConfig).filter((c) => {
    if (isProbeDisabled(node, c)) return false
    const livePing = server[c.pingField] as number | null | false | undefined
    const liveLoss = server[c.lossField] as number | null | false | undefined
    const winHas =
      allowWindowBlocks &&
      c.windowKey !== undefined &&
      pingWindow.some((pt) => !isProbeHiddenValue(pt[c.windowKey!]))
    return !isProbeHiddenValue(livePing) || !isProbeHiddenValue(liveLoss) || winHas
  })
}


/**
 * A probe filter written with the admin panel's seeded name (`电信`) still finds
 * that carrier once the UI shows it as `CT`.
 */
const seededMatch = (key: string, name: string, term: string) =>
  (key === "ct" || key === "cu" || key === "cm") && carrierName(key, term) === name

/**
 * In `ping_probes`, every probe a node reports, those added later included. Keys
 * listed with it come first in their order (`bd,ct,*`), the rest after them.
 */
export const ALL_PROBES = "*"
/** How many probes a card draws while the visitor has chosen none. */
export const AUTO_PROBES = 4
/** The most the table's latency column names; the rest show as "+N". */
export const TABLE_PROBES = 4

const PROBE_KEYS = new Set<string>(getCfsmCarriers().map((c) => c.key))
/** Whether a `ping_probes` term is a probe key (`ct`, `node_1`), as the settings panel writes. */
export const isProbeKey = (term: string) => PROBE_KEYS.has(term.toLowerCase())

/** The terms of a `ping_probes` value: probe keys from the settings panel, or names written by hand. */
export function probeTerms(wanted: string): string[] {
  return wanted
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * The carriers a card draws, in order: the ones `wanted` names (a comma list of
 * keys or names) in its order, followed by every other one when it holds `*`;
 * the first four when it is empty. A choice made in the panel names keys only,
 * so a node reporting none of them draws none; a hand-written list that names
 * nothing it reports falls back to the first three.
 */
function selectProbes(node: Node, wanted: string) {
  const candidates = probeCandidates(node)
  if (!candidates.length) return candidates

  const terms = probeTerms(wanted)
  if (!terms.length) return candidates.slice(0, AUTO_PROBES)

  const listed = terms.filter((n) => n !== ALL_PROBES)
  const matched = [
    ...new Set(
      listed.flatMap((n) => {
        const byKey = candidates.find((c) => c.key === n.toLowerCase())
        if (byKey) return [byKey]
        return candidates.filter((c) => c.name === n || c.name.includes(n) || seededMatch(c.key, c.name, n)).slice(0, 1)
      }),
    ),
  ]
  if (listed.length < terms.length) return [...matched, ...candidates.filter((c) => !matched.includes(c))]
  if (matched.length) return matched
  return terms.every(isProbeKey) ? [] : candidates.slice(0, 3)
}

/** Every probe any of `nodes` reports, in the backend's order: what the settings panel offers. */
export function availableProbes(nodes: readonly Node[]): { key: string; name: string }[] {
  const seen = new Map<string, { key: string; name: string; id: number }>()
  for (const n of nodes) {
    for (const c of probeCandidates(n)) if (!seen.has(c.key)) seen.set(c.key, { key: c.key, name: c.name, id: c.id })
  }
  return [...seen.values()].sort((a, b) => a.id - b.id).map(({ key, name }) => ({ key, name }))
}

/**
 * The most latency lines any of `nodes` draws: what a card without latency sizes
 * its fill to, so it lines up with the cards that have some.
 */
export function maxProbeLines(nodes: readonly Node[], wanted: string): number {
  let most = 0
  for (const n of nodes) most = Math.max(most, selectProbes(n, wanted).length)
  return most
}

export function buildNodeProbeLines(node: Node, wanted: string): ProbeLine[] {
  const allowWindowBlocks = node.sysConfig?.show_three_net_details !== false
  const server = node.cfsmServer
  const rawPingWindow = Array.isArray(node.cfsmPing) ? node.cfsmPing : []
  const rawLossWindow = Array.isArray(node.cfsmLoss) ? node.cfsmLoss : []
  const pingWindow = allowWindowBlocks ? rawPingWindow : []
  const lossWindow = allowWindowBlocks ? rawLossWindow : []

  const selected = selectProbes(node, wanted)
  if (!selected.length) return []

  const routeByKey = new Map(node.routes.map((r) => [r.key, r]))

  return selected.map((c) => {
    const livePing = server[c.pingField] as number | null | false | undefined
    const liveLoss = server[c.lossField] as number | null | false | undefined

    let slots: (number | null | undefined)[] = []
    let slotTimes: (number | undefined)[] = []
    let lossSlots: (number | null | undefined)[] = []
    let lossSlotTimes: (number | undefined)[] = []

    if (allowWindowBlocks && c.windowKey && pingWindow.length > 0) {
      const slice = pingWindow.slice(-20)
      const pad = Math.max(0, 20 - slice.length)
      slots = [
        ...Array<undefined>(pad).fill(undefined),
        ...slice.map((pt) => toMetricNumber(pt[c.windowKey!])),
      ]
      slotTimes = [
        ...Array<undefined>(pad).fill(undefined),
        ...slice.map((pt) => (Number.isFinite(pt.ts) ? Number(pt.ts) : undefined)),
      ]
    }

    if (allowWindowBlocks && c.windowKey && lossWindow.length > 0) {
      const slice = lossWindow.slice(-20)
      const pad = Math.max(0, 20 - slice.length)
      lossSlots = [
        ...Array<undefined>(pad).fill(undefined),
        ...slice.map((pt) => toMetricNumber(pt[c.windowKey!])),
      ]
      lossSlotTimes = [
        ...Array<undefined>(pad).fill(undefined),
        ...slice.map((pt) => (Number.isFinite(pt.ts) ? Number(pt.ts) : undefined)),
      ]
    }

    const series: ProbeSeriesPoint[] = []
    if (c.windowKey && rawPingWindow.length > 0) {
      for (const pt of rawPingWindow) {
        const val = toMetricNumber(pt[c.windowKey])
        if (val === undefined) continue
        const rawTs = Number(pt.ts)
        if (!Number.isFinite(rawTs) || rawTs <= 0) continue
        series.push({ ts: rawTs < 1e12 ? rawTs * 1000 : rawTs, value: val })
      }
      series.sort((a, b) => a.ts - b.ts)
    }

    const lossSeries: ProbeSeriesPoint[] = []
    if (c.windowKey && rawLossWindow.length > 0) {
      for (const pt of rawLossWindow) {
        const val = toMetricNumber(pt[c.windowKey])
        if (val === undefined) continue
        const rawTs = Number(pt.ts)
        if (!Number.isFinite(rawTs) || rawTs <= 0) continue
        lossSeries.push({ ts: rawTs < 1e12 ? rawTs * 1000 : rawTs, value: val })
      }
      lossSeries.sort((a, b) => a.ts - b.ts)
    }

    // Determine latest reading (prefer explicit livePing when not false/undefined, else last window point)
    let latest: number | null | undefined = toMetricNumber(livePing)
    if (latest === undefined && allowWindowBlocks && c.windowKey && pingWindow.length > 0) {
      latest = toMetricNumber(pingWindow[pingWindow.length - 1]?.[c.windowKey])
    }

    let loss: number | null | undefined = toMetricNumber(liveLoss)
    if (loss === undefined && allowWindowBlocks && c.windowKey && lossWindow.length > 0) {
      const vals = lossWindow
        .map((pt) => toMetricNumber(pt[c.windowKey!]))
        .filter((v): v is number => typeof v === "number")
      if (vals.length > 0) {
        loss = vals[vals.length - 1]
      }
    }

    let avgLoss: number | null | undefined = loss
    if (allowWindowBlocks && lossSlots.length > 0) {
      const numericLoss = lossSlots.filter((v): v is number => typeof v === "number" && Number.isFinite(v))
      if (numericLoss.length > 0) {
        avgLoss = numericLoss.reduce((sum, v) => sum + v, 0) / numericLoss.length
      } else if (lossSlots.some((v) => v === null)) {
        avgLoss = null
      }
    }

    const answered = slots.filter((v): v is number => typeof v === "number" && Number.isFinite(v))

    return {
      id: c.id,
      key: c.key,
      name: c.name,
      route: c.key === 'ct' || c.key === 'cu' || c.key === 'cm' ? routeByKey.get(c.key) : undefined,
      latest,
      loss,
      avgLoss,
      slots,
      slotTimes,
      lossSlots,
      lossSlotTimes,
      series,
      lossSeries,
      typical: median(answered),
    }
  })
}

export function usePingRanks(
  nodes: Node[],
  active: boolean,
  settings: PingSettings
): ReadonlyMap<string, number | null> {
  const { show, probes } = settings
  return useMemo(() => {
    const map = new Map<string, number | null>()
    if (!active || !show) return map
    for (const n of nodes) {
      const lines = buildNodeProbeLines(n, probes)
      if (!lines.length) continue
      const answered = lines.map((l) => l.latest).filter((v): v is number => typeof v === "number")
      const timeouts = lines.filter((l) => l.latest === null).length
      if (answered.length) {
        const mean = answered.reduce((sum, v) => sum + v, 0) / answered.length
        map.set(n.id, timeouts * 10_000 + mean)
      } else if (timeouts > 0) {
        map.set(n.id, Infinity)
      }
    }
    return map
  }, [nodes, active, show, probes])
}

const TONES = {
  ok: ["bg-online/60", "bg-online/85", "bg-online"],
  warn: ["bg-warn/60", "bg-warn/85", "bg-warn"],
  hot: ["bg-hot/65", "bg-hot/85", "bg-hot"],
  timeout: ["bg-hot", "bg-hot", "bg-hot"],
  none: ["bg-foreground/10", "bg-foreground/10", "bg-foreground/10"],
} as const

function shade(v: number | null | undefined, typical: number | null): string {
  const { tone, depth } = blockTier(v, typical)
  return TONES[tone][depth]
}

function latencyTone(v: number | null | undefined): string {
  if (v === undefined) return "text-muted-foreground"
  if (v === null || v >= SLOW_MS) return "text-hot"
  if (v >= MID_MS) return "text-warn"
  return "[color:color-mix(in_srgb,var(--online)_80%,var(--foreground))]"
}

function lossTone(loss: number): string {
  if (loss >= 10) return "text-hot"
  if (loss >= 3) return "text-warn"
  return "text-muted-foreground"
}

function lossValueTone(loss: number | null | undefined): string {
  if (loss === undefined) return "text-muted-foreground"
  if (loss === null || loss >= 10) return "text-hot"
  if (loss >= 3) return "text-orange-500 dark:text-orange-400"
  if (loss > 0) return "text-warn"
  return "[color:color-mix(in_srgb,var(--online)_80%,var(--foreground))]"
}

function lossShade(v: number | null | undefined): string {
  if (v === undefined) return "bg-foreground/10"
  if (v === null || v >= 10) return "bg-hot/85"
  if (v >= 3) return "bg-orange-500/80"
  if (v > 0) return "bg-warn/80"
  return "bg-online/75"
}

function formatLossValue(loss: number | null | undefined): string {
  if (loss === undefined) return "—"
  if (loss === null) return t("超时")
  return loss >= 100 ? "100%" : `${loss.toFixed(1)}%`
}

const ms = (v: number | null | undefined, tight = false) =>
  v === undefined ? "—" : v === null ? t("超时") : `${Math.round(v)}${tight ? "" : " "}ms`

function hhmm(tsMs: number | undefined, withSeconds = false): string {
  if (!tsMs) return t("近期")
  const normalized = tsMs < 1e12 ? tsMs * 1000 : tsMs
  const d = new Date(normalized)
  const base = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
  return withSeconds ? `${base}:${String(d.getSeconds()).padStart(2, "0")}` : base
}

const CHART_COLORS = [
  "var(--color-chart-1)",
  "var(--color-chart-2)",
  "var(--color-chart-3)",
  "var(--color-chart-4)",
  "var(--color-chart-5)",
  "var(--color-chart-6)",
  "var(--color-chart-7)",
  "var(--color-chart-8)",
] as const

const SPARK_W = 240
const SPARK_H = 52
const SPARK_PAD_X = 2
const SPARK_PAD_Y = 6

function SparkPingChart({
  lines,
  hours,
  realtimeOnly,
  grid,
}: {
  lines: ProbeLine[]
  hours: number
  realtimeOnly: boolean
  grid: boolean
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  const model = useMemo(() => {
    const timeSet = new Set<number>()
    const numericVals: number[] = []
    for (const line of lines) {
      for (const pt of line.series) {
        timeSet.add(pt.ts)
        if (typeof pt.value === "number" && Number.isFinite(pt.value)) {
          numericVals.push(pt.value)
        }
      }
    }
    const times = [...timeSet].sort((a, b) => a - b)
    if (times.length < 2) {
      return { times, paths: [] as { key: string; color: string; segments: string[]; dots: { xp: number; yp: number }[]; timeouts: { xp: number }[]; byTs: Map<number, number | null> }[], minVal: null as number | null, maxVal: null as number | null, lo: 0, hi: 100, tMin: 0, tSpan: 1 }
    }

    const tMin = times[0]
    const tSpan = Math.max(1, times[times.length - 1] - tMin)
    const minVal = numericVals.length ? Math.min(...numericVals) : null
    const maxVal = numericVals.length ? Math.max(...numericVals) : null

    let lo = 0
    let hi = 100
    if (minVal !== null && maxVal !== null) {
      if (maxVal - minVal < 2) {
        lo = Math.max(0, minVal - 2)
        hi = maxVal + 2
      } else {
        const pad = (maxVal - minVal) * 0.1
        lo = Math.max(0, minVal - pad)
        hi = maxVal + pad
      }
    }
    const ySpan = Math.max(1, hi - lo)
    const xOf = (t: number) => SPARK_PAD_X + ((t - tMin) / tSpan) * (SPARK_W - SPARK_PAD_X * 2)
    const yOf = (v: number) => SPARK_H - SPARK_PAD_Y - ((v - lo) / ySpan) * (SPARK_H - SPARK_PAD_Y * 2)

    const paths = lines.map((line, i) => {
      const color = CHART_COLORS[i % CHART_COLORS.length]
      const byTs = new Map<number, number | null>()
      for (const pt of line.series) byTs.set(pt.ts, pt.value)

      const segments: string[] = []
      const dots: { xp: number; yp: number }[] = []
      const timeouts: { xp: number }[] = []
      let run: { x: number; y: number }[] = []

      const flushRun = () => {
        if (run.length >= 2) {
          segments.push(
            run.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" "),
          )
        } else if (run.length === 1) {
          dots.push({ xp: (run[0].x / SPARK_W) * 100, yp: (run[0].y / SPARK_H) * 100 })
        }
        run = []
      }

      for (const t of times) {
        if (!byTs.has(t)) {
          flushRun()
          continue
        }
        const v = byTs.get(t) ?? null
        const x = xOf(t)
        if (v === null) {
          flushRun()
          timeouts.push({ xp: (x / SPARK_W) * 100 })
        } else {
          run.push({ x, y: yOf(v) })
        }
      }
      flushRun()

      return { key: line.key, color, segments, dots, timeouts, byTs }
    })

    return { times, paths, minVal, maxVal, lo, hi, tMin, tSpan }
  }, [lines])

  const activeIdx =
    hoverIdx !== null && model.times.length >= 2 ? Math.min(hoverIdx, model.times.length - 1) : null
  const activeTs = activeIdx !== null ? model.times[activeIdx] : null
  const showSeconds = model.tSpan < 15 * 60_000

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (model.times.length < 2) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    const targetTs = model.tMin + ratio * model.tSpan
    let best = 0
    let bestDist = Infinity
    for (let i = 0; i < model.times.length; i++) {
      const dist = Math.abs(model.times[i] - targetTs)
      if (dist < bestDist) {
        bestDist = dist
        best = i
      }
    }
    setHoverIdx(best)
  }

  return (
    <div>
      <div className={cn("text-xs", grid ? cn(GRID_CLS, "gap-y-1") : "space-y-1")}>
        {lines.map((line, i) => {
          const color = CHART_COLORS[i % CHART_COLORS.length]
          const hoveredVal = activeTs !== null ? model.paths[i]?.byTs.get(activeTs) : undefined
          const shownVal = activeTs !== null ? hoveredVal : line.latest
          return (
            <div key={line.key} className={cn("flex min-h-[1.125rem] min-w-0 items-center", grid ? "gap-1" : "gap-1.5")}>
              <span
                className={cn("text-muted-foreground transition-colors group-hover/ping:text-foreground", grid ? GRID_LABEL_CLS : "flex min-w-0 items-center gap-1.5")}
                // A badge that does not fit drops out of the grid cell whole; the route stays here.
                data-tip={grid && line.route ? `${line.name} (${routeText(line.route)})` : undefined}
              >
                {/* In the 2 × 2 grid the name itself takes the line colour, saving the dot's width. */}
                {!grid && <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden />}
                <ProbeLabel line={line} grid={grid} color={grid ? color : undefined} />
              </span>
              <span aria-hidden className="min-w-0 flex-1 border-b border-dotted border-border/55" />
              <span className={cn("tnum shrink-0 whitespace-nowrap", latencyTone(shownVal))}>
                <LatestValue line={line} value={shownVal} showLoss={activeTs === null} tight={grid} />
              </span>
            </div>
          )
        })}
      </div>

      {model.times.length >= 2 ? (
        <div
          className="mt-1.5 select-none"
          onPointerMove={handlePointerMove}
          onPointerLeave={() => setHoverIdx(null)}
        >
          <div className="relative h-13 w-full">
            <svg
              viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
              preserveAspectRatio="none"
              className="h-full w-full overflow-visible"
              role="img"
              aria-label={t("三网延迟迷你折线图")}
            >
              <line
                x1={SPARK_PAD_X}
                y1={SPARK_PAD_Y}
                x2={SPARK_W - SPARK_PAD_X}
                y2={SPARK_PAD_Y}
                stroke="var(--border)"
                strokeDasharray="2 3"
                vectorEffect="non-scaling-stroke"
              />
              <line
                x1={SPARK_PAD_X}
                y1={SPARK_H - SPARK_PAD_Y}
                x2={SPARK_W - SPARK_PAD_X}
                y2={SPARK_H - SPARK_PAD_Y}
                stroke="var(--border)"
                strokeDasharray="2 3"
                vectorEffect="non-scaling-stroke"
              />
              {model.paths.map((p) =>
                p.segments.map((d, segIdx) => (
                  <path
                    key={`${p.key}-${segIdx}`}
                    d={d}
                    fill="none"
                    stroke={p.color}
                    strokeWidth={1.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                  />
                )),
              )}
            </svg>

            {model.paths.map((p) => (
              <span key={p.key} className="pointer-events-none contents">
                {p.dots.map((dot, idx) => (
                  <span
                    key={`d-${idx}`}
                    className="pointer-events-none absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
                    style={{ left: `${dot.xp}%`, top: `${dot.yp}%`, backgroundColor: p.color }}
                  />
                ))}
                {p.timeouts.map((to, idx) => (
                  <span
                    key={`t-${idx}`}
                    className="pointer-events-none absolute bottom-1 h-1.5 w-[2px] -translate-x-1/2 rounded-full bg-hot"
                    style={{ left: `${to.xp}%` }}
                  />
                ))}
              </span>
            ))}

            {activeTs !== null && (
              <>
                <span
                  aria-hidden
                  className="pointer-events-none absolute top-1 bottom-1 w-px -translate-x-1/2 bg-foreground/30"
                  style={{
                    left: `${((SPARK_PAD_X + ((activeTs - model.tMin) / model.tSpan) * (SPARK_W - SPARK_PAD_X * 2)) / SPARK_W) * 100}%`,
                  }}
                />
                {model.paths.map((p) => {
                  const val = p.byTs.get(activeTs)
                  if (typeof val !== "number") return null
                  const xp =
                    ((SPARK_PAD_X + ((activeTs - model.tMin) / model.tSpan) * (SPARK_W - SPARK_PAD_X * 2)) / SPARK_W) *
                    100
                  const ySpan = Math.max(1, model.hi - model.lo)
                  const yPx = SPARK_H - SPARK_PAD_Y - ((val - model.lo) / ySpan) * (SPARK_H - SPARK_PAD_Y * 2)
                  const yp = (yPx / SPARK_H) * 100
                  return (
                    <span
                      key={`cur-${p.key}`}
                      aria-hidden
                      className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-card"
                      style={{ left: `${xp}%`, top: `${yp}%`, backgroundColor: p.color }}
                    />
                  )
                })}
              </>
            )}
          </div>

          <div className="tnum mt-1 flex items-center justify-between gap-2 text-[10px] text-muted-foreground/80">
            <span>{activeTs !== null ? hhmm(activeTs, showSeconds) : realtimeOnly ? t("实时采样") : t("近 {n} 小时", { n: hours })}</span>
            <span>
              {model.minVal !== null && model.maxVal !== null
                ? Math.round(model.minVal) === Math.round(model.maxVal)
                  ? `${Math.round(model.minVal)} ms`
                  : `${Math.round(model.minVal)}–${Math.round(model.maxVal)} ms`
                : t("超时")}
            </span>
          </div>
        </div>
      ) : (
        <div
          className="mt-1.5 flex h-9 items-center justify-center rounded-md border border-dashed border-border/70 bg-secondary/20 px-2 text-[11px] text-muted-foreground"
          data-tip={
            realtimeOnly
              ? t("后台已关闭三网详情窗口，当前通过 WebSocket 实时累积采样点后绘制曲线")
              : t("等待下一次采样到达后绘制延迟曲线")
          }
        >
          {t("等待实时采样绘制曲线…")}
        </div>
      )}
    </div>
  )
}

const TRAFFIC_W = 100
const TRAFFIC_H = 40
const TRAFFIC_PAD = 3

type TrafficPoint = { at: number; rx: number; tx: number }

/** `近 N 分钟` for a span of samples, seconds below a minute. */
function spanLabel(ms: number): string {
  const sec = Math.max(1, Math.round(ms / 1000))
  return sec < 60 ? t("近 {n} 秒", { n: sec }) : t("近 {n} 分钟", { n: Math.round(sec / 60) })
}

/** Line and area paths per unbroken run: a stretch longer than `SPEED_GAP` splits the line. */
export function trafficPaths(history: TrafficPoint[], pick: (p: TrafficPoint) => number, top: number) {
  if (history.length < 2) return { lines: [] as string[], areas: [] as string[] }
  const t0 = history[0].at
  const span = Math.max(1, history[history.length - 1].at - t0)
  const x = (at: number) => ((at - t0) / span) * TRAFFIC_W
  const y = (v: number) => TRAFFIC_H - TRAFFIC_PAD - (Math.max(0, v) / top) * (TRAFFIC_H - TRAFFIC_PAD * 2)
  const runs: TrafficPoint[][] = []
  for (const p of history) {
    const run = runs[runs.length - 1]
    if (run && p.at - run[run.length - 1].at <= SPEED_GAP) run.push(p)
    else runs.push([p])
  }
  const lines: string[] = []
  const areas: string[] = []
  for (const run of runs) {
    const pts = run.map((p) => `${x(p.at).toFixed(2)},${y(pick(p)).toFixed(2)}`)
    // A lone sample still gets a short tick so it is visible.
    const d = run.length === 1 ? `M${pts[0]} h0.6` : `M${pts.join(" L")}`
    lines.push(d)
    if (run.length > 1) areas.push(`${d} L${x(run[run.length - 1].at).toFixed(2)},${TRAFFIC_H} L${x(run[0].at).toFixed(2)},${TRAFFIC_H} Z`)
  }
  return { lines, areas }
}

const ROW_H = 18
/** Below this the fill drops its footer (time span and legend): the coloured arrows carry the legend. */
const FOOTER_MIN_H = 84

/**
 * Height (px) of a card's latency block for `lines` carriers in the given style
 * and layout, mirroring the classes of ProbeRow / ProbeCell / CompactPingGrid /
 * SparkPingChart. The no-latency fill takes this height so a row of mixed cards
 * lines up instead of leaving a gap under the shorter ones.
 */
export function pingBlockHeight(style: PingStyle, layout: PingLayout, lines: number): number {
  const n = Math.max(1, lines)
  if (style === "blocks") return n * (ROW_H + 4 + 8) + (n - 1) * 8
  const rows = layout === "grid" && n > 1 ? Math.ceil(n / 2) : n
  if (style === "chart") return rows * ROW_H + (rows - 1) * 4 + 6 + 52 + 4 + 15
  return rows * ROW_H + (rows - 1) * 6
}

/**
 * Fill for a card with no latency probes: the node's own up/down throughput over
 * the last minutes, accumulated in memory from the WebSocket feed (the same
 * samples as the hero chart). No extra request is made for it.
 */
function TrafficFill({ node, height }: { node: Node; height: number }) {
  const footer = height >= FOOTER_MIN_H
  const chartMin = Math.max(16, height - ROW_H - 6 - (footer ? 19 : 0))
  // A gradient id inside `url(#…)` must not carry useId's punctuation.
  const gid = `tf${useId().replace(/[^\w-]/g, "")}`
  const [hover, setHover] = useState<number | null>(null)
  // `node` changes whenever its metrics do, which is also when a new sample lands.
  const history = useMemo(() => (node.online ? evenGrain(nodeThroughput(node.id)) : []), [node])
  const model = useMemo(() => {
    if (history.length < 2) return null
    const peakRx = Math.max(...history.map((p) => p.rx))
    const peakTx = Math.max(...history.map((p) => p.tx))
    const top = Math.max(peakRx, peakTx, 1024) * 1.12
    return {
      peakRx,
      peakTx,
      rx: trafficPaths(history, (p) => p.rx, top),
      tx: trafficPaths(history, (p) => p.tx, top),
      t0: history[0].at,
      span: Math.max(1, history[history.length - 1].at - history[0].at),
    }
  }, [history])

  const active = model && hover !== null ? history[Math.min(hover, history.length - 1)] : null
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!model) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const target = model.t0 + Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * model.span
    let best = 0
    for (let i = 1; i < history.length; i++) {
      if (Math.abs(history[i].at - target) < Math.abs(history[best].at - target)) best = i
    }
    setHover(best)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col pt-1 text-xs">
      <div className="flex min-h-[1.125rem] items-center justify-between gap-1.5">
        <span className="tnum shrink-0 text-muted-foreground">
          {active && !footer ? hhmm(active.at, true) : t("实时流量")}
        </span>
        {model && (
          <span className="tnum inline-flex min-w-0 items-center gap-1.5 truncate text-[11px]">
            {!active && <span className="text-muted-foreground">{t("峰值")}</span>}
            <span className="inline-flex items-center gap-0.5">
              <InIcon className="size-3 text-rx" />
              {rate(active ? active.rx : model.peakRx)}
            </span>
            <span className="inline-flex items-center gap-0.5">
              <OutIcon className="size-3 text-tx" />
              {rate(active ? active.tx : model.peakTx)}
            </span>
          </span>
        )}
      </div>

      {model ? (
        <>
          <div
            className="relative mt-1.5 flex-1 select-none"
            style={{ minHeight: chartMin }}
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
            role="img"
            aria-label={t("实时流量曲线，{span}，下行峰值 {rx}，上行峰值 {tx}", { span: spanLabel(model.span), rx: rate(model.peakRx), tx: rate(model.peakTx) })}
          >
            <svg
              viewBox={`0 0 ${TRAFFIC_W} ${TRAFFIC_H}`}
              preserveAspectRatio="none"
              className="absolute inset-0 h-full w-full overflow-visible"
              aria-hidden
            >
              <defs>
                <linearGradient id={`${gid}rx`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="var(--rx)" stopOpacity="0.26" />
                  <stop offset="1" stopColor="var(--rx)" stopOpacity="0" />
                </linearGradient>
              </defs>
              <line x1="0" y1={TRAFFIC_H - 0.5} x2={TRAFFIC_W} y2={TRAFFIC_H - 0.5} stroke="var(--border)" vectorEffect="non-scaling-stroke" />
              {model.rx.areas.map((d, i) => <path key={`a${i}`} d={d} fill={`url(#${gid}rx)`} />)}
              {model.rx.lines.map((d, i) => (
                <path key={`r${i}`} d={d} fill="none" stroke="var(--rx)" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              ))}
              {model.tx.lines.map((d, i) => (
                <path key={`t${i}`} d={d} fill="none" stroke="var(--tx)" strokeWidth={1.5} strokeDasharray="4 3" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              ))}
            </svg>
            {active && (
              <span
                aria-hidden
                className="pointer-events-none absolute inset-y-0 w-px -translate-x-1/2 bg-foreground/30"
                style={{ left: `${((active.at - model.t0) / model.span) * 100}%` }}
              />
            )}
          </div>
          {footer && (
            <div className="tnum mt-1 flex h-[15px] items-center justify-between gap-2 text-[10px] text-muted-foreground/80">
              <span>{active ? hhmm(active.at, true) : spanLabel(model.span)}</span>
              <span className="inline-flex items-center gap-2.5">
                <span className="inline-flex items-center gap-1"><span className="h-0.5 w-2.5 rounded-full bg-rx" />{t("下行")}</span>
                <span className="inline-flex items-center gap-1"><span className="h-0 w-2.5 border-t-[1.5px] border-dashed border-tx" />{t("上行")}</span>
              </span>
            </div>
          )}
        </>
      ) : (
        <div className="mt-1.5 flex flex-1 flex-col justify-end" style={{ minHeight: chartMin + (footer ? 19 : 0) }}>
          <div className="border-t border-dashed border-muted-foreground/40" />
          <div className="mt-1 h-[15px] text-[10px] text-muted-foreground/80">
            {node.online ? t("正在记录实时流量…") : t("离线，暂无实时流量")}
          </div>
        </div>
      )}
    </div>
  )
}

/** A dim label bar standing in for a carrier name. */
const GhostLabel = () => <span className="h-2 w-8 shrink-0 rounded-sm bg-foreground/10" />
const GhostValue = () => <span className="tnum shrink-0 text-muted-foreground/60">—</span>
const GhostBlocks = ({ className }: { className: string }) => (
  <span className={cn("-mr-px flex min-w-0", className)}>
    {Array.from({ length: 20 }, (_, i) => (
      <span key={i} className="h-full min-w-0 flex-1 pr-px">
        <span className="block h-full w-full rounded-[1px] bg-foreground/[0.07]" />
      </span>
    ))}
  </span>
)

/**
 * Placeholder for a card with no latency probes: an empty outline of the latency
 * block in the current style and layout, so it lines up with its neighbours.
 */
function PingSkeleton({ lines, style, layout, routes }: { lines: number; style: PingStyle; layout: PingLayout; routes?: ReactNode }) {
  const grid = layout === "grid" && lines > 1
  const rows = Array.from({ length: lines }, (_, i) => i)
  const leaderRow = (i: number) => (
    <div key={i} className="flex min-h-[1.125rem] min-w-0 items-center gap-1.5">
      {style === "chart" && <span className="size-1.5 shrink-0 rounded-full bg-foreground/15" />}
      <GhostLabel />
      <span className="min-w-0 flex-1 border-b border-dotted border-border/55" />
      <GhostValue />
    </div>
  )
  let body
  if (style === "blocks") {
    body = (
      <div className="space-y-2">
        {rows.map((i) => (
          <div key={i} className="grid grid-cols-2 gap-x-3 text-xs">
            <div className="min-w-0 space-y-1">
              <div className="flex min-h-[1.125rem] items-center justify-between gap-1.5">
                <GhostLabel />
                <GhostValue />
              </div>
              <GhostBlocks className="h-2" />
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex min-h-[1.125rem] items-center justify-between gap-1.5">
                <GhostLabel />
                <GhostValue />
              </div>
              <GhostBlocks className="h-2" />
            </div>
          </div>
        ))}
      </div>
    )
  } else {
    body = (
      <>
        <div className={grid ? cn(GRID_CLS, style === "chart" ? "gap-y-1" : "gap-y-1.5") : style === "chart" ? "space-y-1" : "space-y-1.5"}>
          {rows.map(leaderRow)}
        </div>
        {style === "chart" && (
          <div className="mt-1.5">
            <div className="flex h-13 flex-col justify-between py-1.5">
              <div className="border-t border-dashed border-border" />
              <div className="border-t border-dashed border-border" />
            </div>
            <div className="mt-1 h-[15px]" />
          </div>
        )}
      </>
    )
  }
  return (
    <div className="relative pt-1 text-xs select-none">
      <div aria-hidden className="opacity-70">{body}</div>
      {/* The route badges sit here too, under the notice, so they add no height above the outline. */}
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5">
        <span className="rounded-full border bg-card px-2.5 py-0.5 text-[11px] text-muted-foreground shadow-xs">
          {t("未配置三网监测")}
        </span>
        {routes && <div className="flex max-w-full justify-center rounded-md bg-card/90 px-1 py-0.5">{routes}</div>}
      </div>
    </div>
  )
}

/** What a card with no latency lines shows in their place, under any route badges. */
function EmptyPingSlot({ node, mode, ghostLines, style, layout }: {
  node: Node
  mode: EmptyPingMode
  ghostLines: number
  style: PingStyle
  layout: PingLayout
}) {
  const routes = node.routes.length > 0 ? <RouteStrip routes={node.routes} compact /> : null
  // The strip above the traffic fill comes out of the fill's height, so the card
  // still ends level with neighbours whose routes sit inside their latency rows.
  const stripRef = useRef<HTMLDivElement>(null)
  const [stripH, setStripH] = useState(0)
  useLayoutEffect(() => {
    const el = stripRef.current
    setStripH(el ? el.offsetHeight + 4 : 0) // + mb-1
  }, [node.routes, mode])
  if (mode === "compact") {
    return routes && <div className="mt-3 border-t pt-2.5">{routes}</div>
  }
  return (
    // Same top padding as the latency block (pt-2 here, pt-1 inside), so both start level.
    <div className="mt-3 flex flex-1 flex-col border-t pt-2">
      {mode === "info" ? (
        <>
          {routes && <div ref={stripRef} className="mb-1 pt-0.5">{routes}</div>}
          <TrafficFill node={node} height={Math.max(ROW_H * 2, pingBlockHeight(style, layout, ghostLines) - stripH)} />
        </>
      ) : (
        <PingSkeleton lines={ghostLines} style={style} layout={layout} routes={routes} />
      )}
    </div>
  )
}

export function alignProbeLineForBlocks(line: ProbeLine, lastSeenSec: number): ProbeLine {
  const alignSeries = (series: ProbeSeriesPoint[] | undefined, fallbackVal: number | null | undefined) => {
    if (series && series.length > 0) {
      const slice = series.slice(-20)
      const pad = Math.max(0, 20 - slice.length)
      return {
        slots: [...Array<undefined>(pad).fill(undefined), ...slice.map((pt) => pt.value)],
        slotTimes: [...Array<undefined>(pad).fill(undefined), ...slice.map((pt) => pt.ts)],
      }
    }
    return {
      slots: [...Array<undefined>(19).fill(undefined), fallbackVal],
      slotTimes: [...Array<undefined>(19).fill(undefined), lastSeenSec > 0 ? lastSeenSec * 1000 : undefined],
    }
  }

  const lossAligned =
    line.lossSlots && line.lossSlots.length > 0
      ? { slots: line.lossSlots, slotTimes: line.lossSlotTimes ?? line.slotTimes }
      : alignSeries(line.lossSeries, line.loss)

  if (line.slots.length > 0) {
    return {
      ...line,
      lossSlots: lossAligned.slots,
      lossSlotTimes: lossAligned.slotTimes,
    }
  }
  const pingAligned = alignSeries(line.series, line.latest)
  const answered = pingAligned.slots.filter((v): v is number => typeof v === "number" && Number.isFinite(v))
  return {
    ...line,
    slots: pingAligned.slots,
    slotTimes: pingAligned.slotTimes,
    lossSlots: lossAligned.slots,
    lossSlotTimes: lossAligned.slotTimes,
    typical: line.series.length > 0 ? median(answered) : typeof line.latest === "number" && Number.isFinite(line.latest) ? line.latest : null,
  }
}

/** Latest reading plus a loss marker (`丢` for a loss timeout, `n%` from 1 %). */
function LatestValue({ line, value = line.latest, showLoss = true, tight = false }: {
  line: ProbeLine
  value?: number | null
  showLoss?: boolean
  /** `12ms` rather than `12 ms`, for the half-width cells of the 2 × 2 grid. */
  tight?: boolean
}) {
  const lossNum = typeof line.loss === "number" ? line.loss : 0
  return (
    <>
      {ms(value, tight)}
      {showLoss &&
        (line.loss === null ? (
          <span className={cn("text-[10px] text-hot", tight ? "ml-0.5" : "ml-1")}>{t("丢")}</span>
        ) : lossNum >= 1 ? (
          <span className={cn("text-[10px]", tight ? "ml-0.5" : "ml-1", lossTone(lossNum))}>{Math.round(lossNum)}%</span>
        ) : null)}
    </>
  )
}

/**
 * Carrier name with its route badge. In a single column the name keeps a fixed
 * width and the badge sits beside it. In the 2 × 2 grid (inside `GRID_LABEL_CLS`)
 * the badge is shown whole or not at all: when the value and loss leave too little
 * room it wraps onto the clipped second line, and the route stays in the tooltip.
 * A badge with differing outbound and return legs that would not fit whole, in
 * either layout, is drawn shorter instead (see `LEG_FORMS` and `useLegsFit`), so it
 * does not end in "…" or drop out while a shorter form fits.
 */
function ProbeLabel({ line, grid, rowsNameMax = "max-w-[4.5rem]", color }: {
  line: ProbeLine
  grid: boolean
  rowsNameMax?: string
  /** Tints the name, standing in for the chart's colour dot where space is short. */
  color?: string
}) {
  const route = line.route
  const twoLegs = !!route?.go && !!route.back && route.go !== route.back
  const [nameRef, badgeRef, form] = useLegsFit(twoLegs ? `${route.go}|${route.back}` : "")
  return (
    <>
      <span
        ref={nameRef}
        className={cn("truncate", route && (grid ? "min-w-[1.5rem]" : cn("shrink-0", rowsNameMax)))}
        style={color ? { color } : undefined}
      >
        {line.name}
      </span>
      {route && (
        <RouteBadge
          ref={badgeRef}
          route={route}
          form={form}
          compact
          short={grid}
          shortLegs
          className={grid ? "shrink-0" : undefined}
        />
      )}
    </>
  )
}

/**
 * A two-leg badge's forms, longest first: "去X 回Y", "X/Y", the return leg behind a
 * dot that says the outbound differs, then the return leg alone (as before outbound
 * routes), so the dot never costs a cell the badge it showed before.
 */
const LEG_FORMS = [undefined, "bare", "back", "plain"] as const

/**
 * Which form a two-leg badge (`legs` names its legs; '' for any other badge) can
 * be drawn in: the first that fits. Each form's natural width is taken when it is
 * drawn (its text's full width even while truncated, or its width on the clipped
 * second line of a 2 × 2 cell) and kept, so a form not yet measured is drawn once
 * to learn it. The room is what the label has, less the name and its gap: the
 * label's own width when it is a grid track (the single-column row), else the
 * row's width less its non-growing siblings (the value) and the gaps. Rechecked on
 * every render, as the value's width changes with each sample, and on resize.
 * Should even the last form not fit, a 2 × 2 cell drops it whole as before.
 */
function useLegsFit(legs: string) {
  const nameRef = useRef<HTMLSpanElement>(null)
  const badgeRef = useRef<HTMLSpanElement>(null)
  const widths = useRef<{ legs: string; of: (number | undefined)[] }>({ legs: "", of: [] })
  const [level, setLevel] = useState(0)
  const [, setTick] = useState(0)
  useLayoutEffect(() => {
    const name = nameRef.current
    const label = name?.parentElement
    const row = label?.parentElement
    if (!legs || !name || !label || !row) {
      if (level) setLevel(0)
      return
    }
    if (widths.current.legs !== legs) {
      widths.current = { legs, of: [] }
      if (level) {
        setLevel(0)
        return
      }
    }
    const badge = badgeRef.current
    if (badge) {
      // Its drawn width and what each truncated part hides: one name in a single
      // badge, a name in each half of a split one.
      let hidden = 0
      for (const text of badge.querySelectorAll<HTMLElement>(".truncate")) hidden += text.scrollWidth - text.clientWidth
      widths.current.of[level] = badge.offsetWidth + hidden
    }
    const gap = (el: Element) => parseFloat(getComputedStyle(el).columnGap) || 0
    let room = label.clientWidth
    if (!getComputedStyle(row).display.includes("grid")) {
      room = row.clientWidth - gap(row) * (row.children.length - 1)
      for (const el of row.children) {
        if (el !== label && !(parseFloat(getComputedStyle(el).flexGrow) > 0)) room -= (el as HTMLElement).offsetWidth
      }
    }
    // A name that may shrink (the 2 × 2 cell) is counted at its full width.
    room -= (getComputedStyle(name).flexShrink === "0" ? name.offsetWidth : name.scrollWidth) + gap(label)
    // A pixel spare: widths are whole pixels while layout is not, and a form judged to fit
    // by a hair would wrap out of a 2 × 2 cell (or truncate) where a shorter one fits.
    const fits = widths.current.of.map((w) => w !== undefined && w <= room - 1)
    let want = LEG_FORMS.length - 1
    for (let i = 0; i < LEG_FORMS.length; i++) {
      if (widths.current.of[i] === undefined || fits[i]) {
        want = i
        break
      }
    }
    if (want !== level) setLevel(want)
  })
  useLayoutEffect(() => {
    const row = nameRef.current?.parentElement?.parentElement
    if (!legs || !row || typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(() => setTick((n) => n + 1))
    ro.observe(row)
    return () => ro.disconnect()
  }, [legs])
  return [nameRef, badgeRef, LEG_FORMS[level]] as const
}

/** The colour key of the latency blocks, for tooltips. */
const toneLegend = () =>
  t("绿 <{mid} ms · 黄 {mid}–{slow} ms · 红 ≥{slow} ms / 超时", { mid: MID_MS, slow: SLOW_MS })

function probeSummary(line: ProbeLine, hours: number, realtimeOnly: boolean) {
  const lossNum = typeof line.loss === "number" ? line.loss : 0
  const lossSuffix =
    line.loss === null ? ` · ${t("丢包 超时")}` : lossNum > 0 ? ` · ${t("丢包 {n} %", { n: lossNum.toFixed(1) })}` : ""
  const windowLabel = realtimeOnly
    ? t("实时采样窗口（后台开启三网详情可看近 {n} 小时历史）", { n: hours })
    : t("近 {n} 小时窗口", { n: hours })
  return `${windowLabel} · ${t("常态 {v}", { v: line.typical === null ? "—" : ms(line.typical) })}${lossSuffix}\n${toneLegend()}`
}

function ProbeBlocks({ line, realtimeOnly, className }: { line: ProbeLine; realtimeOnly: boolean; className?: string }) {
  return (
    <span
      className={cn("-mr-px flex min-w-0", className)}
      role="img"
      aria-label={t("{name} 延迟色块，绿顺畅、黄偏高、红较慢或超时", { name: line.name })}
    >
      {line.slots.map((v, i) => (
        <span
          key={i}
          className="h-full min-w-0 flex-1 pr-px"
          data-tip={`${v === undefined ? t("未采样") : hhmm(line.slotTimes[i], realtimeOnly)} · ${v === undefined ? t("无数据") : ms(v)}`}
        >
          <span className={cn("block h-full w-full rounded-[1px]", shade(v, line.typical))} />
        </span>
      ))}
    </span>
  )
}

function LossBlocks({ line, realtimeOnly, className }: { line: ProbeLine; realtimeOnly: boolean; className?: string }) {
  const slots = line.lossSlots ?? []
  const times = line.lossSlotTimes ?? line.slotTimes
  return (
    <span
      className={cn("-mr-px flex min-w-0", className)}
      role="img"
      aria-label={t("{name} 丢包率色块，绿0%、黄低丢包、橙红高丢包或超时", { name: line.name })}
    >
      {slots.map((v, i) => (
        <span
          key={i}
          className="h-full min-w-0 flex-1 pr-px"
          data-tip={`${v === undefined ? t("未采样") : hhmm(times[i], realtimeOnly)} · ${
            v === undefined ? t("无数据") : v === null ? t("超时") : `${t("丢包")} ${v.toFixed(1)}%`
          }`}
        >
          <span className={cn("block h-full w-full rounded-[1px]", lossShade(v))} />
        </span>
      ))}
    </span>
  )
}

const lossLegend = () => t("绿 0% · 黄 <3% · 橙 3–10% · 红 ≥10% / 超时")

/** One carrier per row, split into two equal columns: latency on the left, packet loss on the right. */
function ProbePairRow({ line, hours, realtimeOnly = false }: { line: ProbeLine; hours: number; realtimeOnly?: boolean }) {
  const summary = probeSummary(line, hours, realtimeOnly)
  const shownLoss = !realtimeOnly && line.avgLoss !== undefined ? line.avgLoss : line.loss
  const lossNum = typeof line.loss === "number" ? line.loss : 0
  let lossHeadline: string
  if (!realtimeOnly && line.avgLoss !== undefined) {
    const avgPart =
      line.avgLoss === null
        ? t("近 {n} 小时平均丢包 超时", { n: hours })
        : t("近 {n} 小时平均丢包 {v}%", { n: hours, v: line.avgLoss.toFixed(1) })
    const livePart =
      line.loss === undefined
        ? ""
        : line.loss === null
          ? ` · ${t("实时 超时")}`
          : ` · ${t("实时 {v}%", { v: lossNum.toFixed(1) })}`
    lossHeadline = `${avgPart}${livePart}`
  } else {
    lossHeadline =
      line.loss === undefined
        ? t("无丢包数据")
        : line.loss === null
          ? t("丢包 超时")
          : `${t("丢包")} ${lossNum.toFixed(1)}%`
  }
  const lossSummary = `${line.name} · ${lossHeadline}\n${lossLegend()}`

  return (
    <div className="grid grid-cols-2 gap-x-3 text-xs" data-probe-pair={line.key}>
      <div className="min-w-0 space-y-1">
        <div className="flex min-h-[1.125rem] min-w-0 items-center gap-1">
          <span
            className="flex min-w-0 items-center gap-1 font-bold text-foreground transition-colors group-hover/ping:text-foreground"
            data-tip={`${line.name}${line.route ? ` (${routeText(line.route)})` : ""} · ${summary}`}
          >
            <ProbeLabel line={line} grid={false} rowsNameMax="max-w-[5rem]" />
          </span>
          <span className={cn("tnum ml-auto shrink-0 font-extrabold whitespace-nowrap", latencyTone(line.latest))} data-tip={summary}>
            <LatestValue line={line} showLoss={false} />
          </span>
        </div>
        <ProbeBlocks line={line} realtimeOnly={realtimeOnly} className="h-2" />
      </div>
      <div className="min-w-0 space-y-1">
        <div className="flex min-h-[1.125rem] min-w-0 items-center justify-between gap-1" data-tip={lossSummary}>
          <span className="truncate text-[11px] font-bold text-muted-foreground">{t("丢包")}</span>
          <span className={cn("tnum shrink-0 font-extrabold whitespace-nowrap", lossValueTone(shownLoss))}>
            {formatLossValue(shownLoss)}
          </span>
        </div>
        <LossBlocks line={line} realtimeOnly={realtimeOnly} className="h-2" />
      </div>
    </div>
  )
}

const GRID_CLS = "grid grid-cols-2 gap-x-4"
/**
 * Name + badge in a 2 × 2 cell: one 16 px line, wrapping hidden below it, so a
 * badge that does not fit beside the name drops out whole instead of truncating.
 */
const GRID_LABEL_CLS = "flex h-4 min-w-0 flex-wrap content-start items-center gap-x-1 overflow-hidden"

function CompactPingGrid({ lines, hours, grid }: { lines: ProbeLine[]; hours: number; grid: boolean }) {
  return (
    <div className={cn("text-xs", grid ? cn(GRID_CLS, "gap-y-1.5") : "space-y-1.5")}>
      {lines.map((line) => {
        const lossNum = typeof line.loss === "number" ? line.loss : 0
        const lossSuffix =
          line.loss === null ? ` · ${t("丢包 超时")}` : lossNum > 0 ? ` · ${t("丢包 {n} %", { n: lossNum.toFixed(1) })}` : ""
        const routeSuffix = line.route ? ` (${routeText(line.route)})` : ""
        const summary = `${line.name}${routeSuffix} · ${t("实时延迟（近 {n} 小时详细曲线请点击查看）", { n: hours })}${lossSuffix}\n${toneLegend()}`
        return (
          <div key={line.key} className={cn("flex min-h-[1.125rem] min-w-0 items-center", grid ? "gap-1" : "gap-1.5")} data-tip={summary}>
            <span className={cn("text-muted-foreground transition-colors group-hover/ping:text-foreground", grid ? GRID_LABEL_CLS : "flex min-w-0 items-center gap-1.5")}>
              <ProbeLabel line={line} grid={grid} />
            </span>
            <span aria-hidden className="min-w-0 flex-1 border-b border-dotted border-border/55" />
            <span className={cn("tnum shrink-0 whitespace-nowrap", latencyTone(line.latest))}>
              <LatestValue line={line} tight={grid} />
            </span>
          </div>
        )
      })}
    </div>
  )
}

export type OpenNode = (id: string, tab?: "resources" | "latency") => void

/**
 * Node card latency block: strictly computed synchronously from /api/servers 20-point
 * sliding window & latest ping/loss fields. Never polls history API from cards.
 * Also displays configured `route_ct/cu/cm` route badges inline or as a compact strip.
 */
export const CardPing = memo(function CardPing({ node, onOpen }: { node: Node; onOpen?: OpenNode }) {
  const { show, probes, layout, hours = 2, style, emptyMode, ghostLines = 3 } = useContext(PingConfig)
  if (!show) {
    if (!node.routes.length) return null
    return (
      <div className="mt-3 border-t pt-2.5">
        <RouteStrip routes={node.routes} compact />
      </div>
    )
  }
  const lines = buildNodeProbeLines(node, probes)
  if (!lines.length) {
    return <EmptyPingSlot node={node} mode={emptyMode} ghostLines={ghostLines} style={style} layout={layout} />
  }
  const clickable = !!onOpen
  const realtimeOnly = node.sysConfig?.show_three_net_details === false
  // A single carrier has nothing to pair with, so it keeps the full-width row.
  const grid = layout === "grid" && lines.length > 1
  const shownKeys = new Set(lines.map((l) => l.key))
  const extraRoutes = node.routes.filter((r) => !shownKeys.has(r.key))

  return (
    <div className="mt-2.5 border-t border-dashed pt-2">
      <div
        role={clickable ? "button" : undefined}
        tabIndex={clickable ? 0 : undefined}
        aria-label={clickable ? t("查看网络延迟图表") : undefined}
        aria-keyshortcuts={clickable ? "Control+Enter Meta+Enter Shift+Enter" : undefined}
        onClick={clickable ? (e) => { e.stopPropagation(); if (!openInNewTab(e, node.id, "latency")) onOpen(node.id, "latency") } : undefined}
        onAuxClick={clickable ? (e) => { e.stopPropagation(); openInNewTab(e, node.id, "latency") } : undefined}
        onKeyDown={clickable ? (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            e.stopPropagation()
            if (!openInNewTab(e, node.id, "latency")) onOpen(node.id, "latency")
          }
        } : undefined}
        className={cn(
          "space-y-1.5 rounded-md pt-1",
          clickable && "group/ping -mx-1.5 -mb-1 cursor-pointer px-1.5 pb-1 transition-colors outline-none hover:bg-secondary/50 focus-visible:ring-[3px] focus-visible:ring-ring/50",
        )}
      >
        {style === "chart" ? (
          <SparkPingChart lines={lines} hours={hours} realtimeOnly={realtimeOnly} grid={grid} />
        ) : style === "compact" ? (
          <CompactPingGrid lines={lines} hours={hours} grid={grid} />
        ) : (
          <div className="space-y-2">
            {lines.map((l) => (
              <ProbePairRow
                key={l.key}
                line={alignProbeLineForBlocks(l, node.last_seen)}
                hours={hours}
                realtimeOnly={realtimeOnly}
              />
            ))}
          </div>
        )}
        {extraRoutes.length > 0 && <RouteStrip routes={extraRoutes} compact className="pt-1" />}
      </div>
    </div>
  )
})

export const PingCell = memo(function PingCell({ node, onOpen }: { node: Node; onOpen?: OpenNode }) {
  const { show, probes } = useContext(PingConfig)
  const lines = show ? buildNodeProbeLines(node, probes) : []
  // A table row stays one line high: the rest are counted here and named in the tip.
  const shown = lines.slice(0, TABLE_PROBES)
  const more = lines.length - shown.length
  const clickable = !!onOpen && lines.length > 0
  const cellTip = lines.length
    ? `${lines
        .map((l) => {
          const lossStr =
            l.loss === null ? ` · ${t("丢包 超时")}` : typeof l.loss === "number" && l.loss >= 1 ? ` · ${t("丢包 {n} %", { n: l.loss.toFixed(1) })}` : ""
          const routeStr = l.route ? ` (${routeText(l.route)})` : ""
          return `${l.name}${routeStr} ${ms(l.latest)}${lossStr}`
        })
        .join("\n")}${clickable ? `\n${t("点击查看延迟图表")}` : ""}`
    : undefined

  return (
    <div
      role={clickable ? "button" : undefined}
      tabIndex={clickable ? 0 : undefined}
      aria-label={clickable ? t("查看网络延迟图表") : undefined}
      aria-keyshortcuts={clickable ? "Control+Enter Meta+Enter Shift+Enter" : undefined}
      data-tip={cellTip}
      onClick={clickable ? (e) => { e.stopPropagation(); if (!openInNewTab(e, node.id, "latency")) onOpen(node.id, "latency") } : undefined}
      onAuxClick={clickable ? (e) => { e.stopPropagation(); openInNewTab(e, node.id, "latency") } : undefined}
      onKeyDown={clickable ? (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          e.stopPropagation()
          if (!openInNewTab(e, node.id, "latency")) onOpen(node.id, "latency")
        }
      } : undefined}
      className={cn(
        "tnum min-w-0 text-xs",
        clickable && "group/ping -mx-1.5 cursor-pointer rounded-md px-1.5 py-1 transition-colors outline-none hover:bg-secondary focus-visible:ring-[3px] focus-visible:ring-ring/50",
      )}
    >
      {!show ? null : lines.length ? (
        <>
          <div className="truncate">
            {shown.map((l, i) => (
              <span key={l.key} className={latencyTone(l.latest)}>
                {i > 0 && <span className="text-muted-foreground"> · </span>}
                {l.latest === undefined ? "—" : l.latest === null ? t("超时") : Math.round(l.latest)}
              </span>
            ))}
            {shown.some((l) => typeof l.latest === "number") && <span className="text-muted-foreground"> ms</span>}
            {more > 0 && <span className="text-muted-foreground"> +{more}</span>}
          </div>
          <div className="mt-0.5 truncate text-[11px] text-muted-foreground transition-colors group-hover/ping:text-foreground">
            {shown.map((l) => l.name).join(" · ")}
          </div>
        </>
      ) : (
        <span className="text-muted-foreground">—</span>
      )}
    </div>
  )
})

/**
 * The detail page's latency summary: one carrier per row, name / loss / latency
 * in columns so the figures line up however many carriers are shown and end
 * flush with the other facts' values (loss goes before the latency, so rows
 * without loss leave no gap at the right edge). With the
 * cards' `grid` layout two carriers share a row, in the cards' order (left then
 * right), once the column is wide enough (`@md`, from the `@container` around
 * it); narrower, it stays one per row rather than wrapping mid-pair.
 */
export function PingSummaryLines({ lines, layout = "rows", onClick }: { lines: ProbeLine[]; layout?: PingLayout; onClick?: () => void }) {
  if (!lines.length) return null
  const paired = layout === "grid" && lines.length > 1
  const content = lines.map((l, i) => (
    <span key={l.key} data-probe={l.key} className="contents">
      <span className={cn("min-w-0 pr-3 text-left break-words text-muted-foreground", paired && i % 2 === 1 && "@md:pl-6")}>
        {l.name}
        {l.route && <RouteBadge route={l.route} compact className="ml-1 align-middle" />}
      </span>
      <span className="text-right whitespace-nowrap">
        {l.loss === null ? (
          <span className="pr-1.5 text-[11px] text-hot">({t("丢包超时")})</span>
        ) : typeof l.loss === "number" && l.loss > 0 ? (
          <span className={cn("pr-1.5 text-[11px]", lossTone(l.loss))}>({l.loss.toFixed(1)}%)</span>
        ) : null}
      </span>
      <span className={cn("text-right whitespace-nowrap", latencyTone(l.latest))}>{ms(l.latest)}</span>
    </span>
  ))
  const gridCls = cn(
    "inline-grid grid-cols-[minmax(0,auto)_auto_auto] items-baseline gap-y-1 align-top",
    paired && "@md:grid-cols-[minmax(0,auto)_auto_auto_minmax(0,auto)_auto_auto]",
  )
  if (!onClick) return <span className={gridCls}>{content}</span>
  return (
    <button
      type="button"
      onClick={onClick}
      data-tip={t("查看网络延迟图表")}
      className={cn(
        gridCls,
        "cursor-pointer rounded-sm outline-none hover:underline hover:decoration-border hover:underline-offset-4 focus-visible:ring-[3px] focus-visible:ring-ring/50",
      )}
    >
      {content}
    </button>
  )
}

export function PingSummary({ node, onClick }: { node: Node; onClick?: () => void }) {
  const { show, probes, layout } = useContext(PingConfig)
  const lines = useMemo(() => (show ? buildNodeProbeLines(node, probes) : []), [show, node, probes])
  if (!show || !lines.length) return null
  return <PingSummaryLines lines={lines} layout={layout} onClick={onClick} />
}
