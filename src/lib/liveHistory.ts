import type { Node } from './api'
import { getCfsmCarriers, isProbeHiddenValue, type MappedHistory } from './cfsmAdapter'
import { normalizeTsMs } from './cfsmWs'

/**
 * The longest range the detail page's charts keep moving with the live push. Up
 * to an hour the hub keeps up to 160 rows, each a report as it came in, so a
 * point a report wide (a minute or so) lands among rows like it. Past an hour it
 * keeps one row in each of `long_history_points` slices -- 3 minutes wide at 6
 * hours, 84 at a week -- and a page would have to stay open that long for one
 * new point, so those ranges stay as they were read.
 */
export const LIVE_MAX_HOURS = 1

/** Whether `hours` is a range the live push carries on. */
export const isLiveRange = (hours: number) => hours <= LIVE_MAX_HOURS

/**
 * Samples kept: the longest live range and a margin, for a history read a while
 * ago. About four thousand at one a second.
 */
const KEEP_MS = (LIVE_MAX_HOURS * 60 + 5) * 60_000

export type LiveProbe = { id: number; name: string; latency: number | null; loss: number | undefined; lossInferred?: boolean }

/** One push's worth of what the charts draw, in the units `mapHistoryToGlyphscape` gives them. */
export type LiveSample = {
  /** The sample's own time (ms), on the clock the history's timestamps come from. */
  ts: number
  cpu: number
  mem_used: number
  swap_used: number
  disk_used: number
  net_rx: number
  net_tx: number
  tcp: number
  udp: number
  procs: number
  probes: LiveProbe[]
}

/**
 * What `node` holds now, as a chart sample, or null for a node with nothing
 * current to draw: offline (its figures are the last it sent), or never reported.
 *
 * Placed at the sample's own time rather than when it arrived: the history is
 * stamped by the agent's clock, and an agent running a minute fast would
 * otherwise draw its live points a minute behind its last stored one. Probes
 * follow `mapHistoryToGlyphscape`: a hidden one (`false`) is left out, a timeout
 * (`null`) kept with full loss, and 0 ms is a reading.
 */
export function liveSample(node: Node): LiveSample | null {
  const m = node.metrics
  if (!node.online || !m) return null
  const s = node.cfsmServer
  const ts = normalizeTsMs(s.timestamp) || normalizeTsMs(s.last_updated)
  if (!ts) return null
  const probes = getCfsmCarriers(node.siteConfig ?? null).flatMap((c): LiveProbe[] => {
    const ping = s[c.pingField] as number | string | null | false | undefined
    if (isProbeHiddenValue(ping)) return []
    const latency = ping === null ? null : Math.max(0, Number(ping))
    if (latency !== null && !Number.isFinite(latency)) return []
    const loss = s[c.lossField]
    const hasNumericLoss = typeof loss === 'number' && Number.isFinite(loss)
    const lossNum = hasNumericLoss ? Math.max(0, loss) : latency === null ? 100 : undefined
    const lossInferred = !hasNumericLoss && latency === null
    return [{ id: c.id, name: c.name, latency, loss: lossNum, ...(lossInferred ? { lossInferred: true } : {}) }]
  })
  return {
    ts,
    cpu: m.cpu,
    mem_used: m.mem_used,
    swap_used: m.swap_used,
    disk_used: m.disk_used,
    net_rx: m.net_rx,
    net_tx: m.net_tx,
    tcp: m.tcp,
    udp: m.udp,
    procs: m.procs,
    probes,
  }
}

/**
 * How far behind the last sample a snapshot reload can hand one back: the hub
 * stamps a node with its last report, which the live samples may have passed
 * by a report or so (agents report every minute or two).
 */
const REPLAY_MS = 150_000

/**
 * `samples` with `next` added. A sample at the time of the last replaces it (the
 * same push, re-read: a report's fields landing on its last sample, or the node
 * aged offline). An older one at the time of one held, or less than
 * `REPLAY_MS` behind the last, is a snapshot reload handing back a report the
 * live samples have passed, and is dropped. One older still is the agent's
 * clock set back: the samples after it were on the wrong clock and go, or every
 * later sample would be dropped until the clock caught up again.
 */
export function addSample(samples: LiveSample[], next: LiveSample | null): LiveSample[] {
  if (!next) return samples
  const last = samples[samples.length - 1]
  if (last && next.ts < last.ts) {
    if (next.ts >= last.ts - REPLAY_MS || samples.some((s) => s.ts === next.ts)) return samples
    return [...samples.filter((s) => s.ts < next.ts && s.ts >= next.ts - KEEP_MS), next]
  }
  const kept = last && next.ts === last.ts ? samples.slice(0, -1) : samples
  const from = next.ts - KEEP_MS
  let i = 0
  while (i < kept.length && kept[i].ts < from) i++
  return [...kept.slice(i), next]
}

/**
 * How stale the hub's answer for a range up to an hour can be: it caches one for
 * a minute, or two at the hour (`getCacheDuration`), so its last row can be that
 * much, and a report, older than the page.
 */
const HISTORY_CACHE_S = 120

/**
 * `MappedHistory` with, in `joined`, the last history row's time and the first
 * live point's (seconds) where the hole between them is the hub's cache rather
 * than the node going quiet: drawn on across, and counted as reporting.
 */
export type LiveHistory = MappedHistory & { joined?: [number, number] }

type Metric = MappedHistory['metrics'][number]
type Ping = MappedHistory['ping'][number]

/**
 * `history` carried on by the live samples taken since its last row, and cut to
 * the last `hours`, so the chart moves with the push instead of standing where
 * it was read.
 *
 * Samples arrive every second or two; the history's rows are `step` apart. Each
 * `step` after the last row is one point -- the means of the rates and CPU, the
 * last of the rest, at its last sample's time -- so the live end draws at the
 * history's density, and the point being filled moves with each push until the
 * next begins. A node whose history has no swap or counts gets none here either,
 * so a panel does not appear a minute after the page opened. With no history at
 * all the samples start it. Returns `history` itself when there is nothing to add.
 *
 * The samples begin when the page opened, and the history may end a cache's age
 * before that. A hole there no longer than the cache, which the page was not yet
 * listening through, is `joined`; one it heard as silence, or a longer one --
 * the node came back as the page opened -- stays a gap.
 */
export function withLive(history: MappedHistory, samples: LiveSample[], hours: number): LiveHistory {
  const step = history.step ?? 60
  const anchor = history.metrics.length ? history.metrics[history.metrics.length - 1].ts : undefined
  const fresh = anchor === undefined ? samples : samples.filter((s) => Math.floor(s.ts / 1000) > anchor)
  if (!fresh.length) return history

  // On whole seconds, as the points are placed: a bucket edge within a second
  // would put two points at one time.
  const origin = anchor ?? Math.floor(fresh[0].ts / 1000) - step
  const buckets: LiveSample[][] = []
  let at = -1
  for (const s of fresh) {
    const k = Math.ceil((Math.floor(s.ts / 1000) - origin) / step)
    if (k !== at) {
      buckets.push([])
      at = k
    }
    buckets[buckets.length - 1].push(s)
  }

  const known = history.metrics
  const withSwap = !known.length || known.some((r) => r.swap_used !== undefined)
  const withCounts = !known.length || known.some((r) => r.tcp !== undefined || r.procs !== undefined)
  const mean = (b: LiveSample[], pick: (s: LiveSample) => number) => b.reduce((sum, s) => sum + pick(s), 0) / b.length

  const metrics: Metric[] = []
  const ping: Ping[] = []
  const probes = { ...history.probes }
  for (const b of buckets) {
    const last = b[b.length - 1]
    const ts = Math.floor(last.ts / 1000)
    metrics.push({
      ts,
      cpu: mean(b, (s) => s.cpu),
      mem_used: last.mem_used,
      disk_used: last.disk_used,
      net_rx: mean(b, (s) => s.net_rx),
      net_tx: mean(b, (s) => s.net_tx),
      ...(withSwap ? { swap_used: last.swap_used } : {}),
      ...(withCounts ? { tcp: last.tcp, udp: last.udp, procs: last.procs } : {}),
    })
    for (const p of last.probes) {
      probes[p.id] ??= p.name
      ping.push({
        task_id: p.id,
        ts,
        latency: p.latency,
        ...(p.loss !== undefined ? { loss: p.loss } : {}),
        ...(p.lossInferred ? { lossInferred: true } : {}),
      })
    }
  }

  const first = metrics[0].ts
  const joined: [number, number] | undefined =
    anchor !== undefined &&
    // The page heard nothing up to the last row: it was not yet listening.
    fresh[0] === samples[0] &&
    first - anchor > step &&
    first - anchor <= HISTORY_CACHE_S + 2 * step
      ? [anchor, first]
      : undefined

  const end = metrics[metrics.length - 1].ts
  // A row before the range as well, so the lines run on to the plot's left edge.
  const from = end - hours * 3600 - step
  const kept = [...history.ping.filter((p) => p.ts >= from), ...ping]
  // Each probe's loss over the sampled loss points drawn (missing samples excluded from denominator).
  const sums: Record<string, [number, number]> = {}
  for (const p of kept) {
    if (typeof p.loss !== 'number' || !Number.isFinite(p.loss)) continue
    const sum = (sums[p.task_id] ??= [0, 0])
    sum[0] += p.loss
    sum[1]++
  }
  const loss = { ...history.loss }
  for (const [id, [total, n]] of Object.entries(sums)) loss[id] = total / n
  return {
    ...history,
    metrics: [...known.filter((r) => r.ts >= from), ...metrics],
    ping: kept,
    loss,
    probes,
    ...(joined ? { joined } : {}),
  }
}
