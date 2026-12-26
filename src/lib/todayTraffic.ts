import { createContext, useEffect, useRef, useState, type RefObject } from 'react'

import { fetchServerHistory } from '@/lib/cfsmApi'
import { beijingDayStartMs } from '@/lib/format'
import type { HistoryMetricRow } from '@/types/cfsm'

export type DailyTrafficSettings = {
  enabled: boolean
  turnstileEnabled: boolean
}

/**
 * Defaults to disabled so isolated unit tests (e.g. NodeCard.test.tsx) do not
 * trigger background history fetches; App.tsx supplies live site settings.
 */
export const DailyTrafficConfig = createContext<DailyTrafficSettings>({
  enabled: false,
  turnstileEnabled: false,
})

export interface TodayTrafficStat {
  up: number
  down: number
  sampleCount: number
  hasSamples: boolean
  mode: 'exact' | 'estimated'
  counterKind?: 'monthly' | 'total'
  lastCounterUp?: number
  lastCounterDown?: number
}

export interface CurrentTrafficCounters {
  monthTx?: number
  monthRx?: number
  totalTx?: number
  totalRx?: number
}

const HOUR_MS = 3_600_000
const MAX_SAMPLE_SPAN_MS = 10 * 60_000
const MIDNIGHT_INTERP_MAX_GAP_MS = 30 * 60_000
const RESET_DROP_RATIO = 0.8
const OUTLIER_SPEED_FACTOR = 10
const OUTLIER_MIN_SAMPLES = 5
const REFRESH_TTL_MS = 10 * 60_000
const ERROR_RETRY_MS = 60_000
const MAX_CONCURRENCY = 4
const HISTORY_HOURS_STEPS = [1, 6, 12, 24] as const

export function getTodayTrafficHours(startMs: number, endMs: number): 1 | 6 | 12 | 24 {
  const elapsedHours = Math.max(1, Math.ceil((endMs - startMs) / HOUR_MS) + 1)
  return HISTORY_HOURS_STEPS.find((h) => h >= elapsedHours) ?? 24
}

function normalizeTsMs(raw: unknown): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return Number.NaN
  return n < 1e12 ? n * 1000 : n
}

function toNonNegativeNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : null
}

function robustSpeedCap(values: number[]): number {
  const positive = values.filter((v) => v > 0).sort((a, b) => a - b)
  if (positive.length < OUTLIER_MIN_SAMPLES) return Number.POSITIVE_INFINITY
  const mid = Math.floor(positive.length / 2)
  const median = positive.length % 2 === 0 ? (positive[mid - 1] + positive[mid]) / 2 : positive[mid]
  return median > 0 ? median * OUTLIER_SPEED_FACTOR : Number.POSITIVE_INFINITY
}

type CounterPoint = { timeMs: number; value: number }

function diffCounterSeries(
  points: readonly CounterPoint[],
  startMs: number,
  endMs: number,
): { delta: number; sampleCount: number; lastCounter: number } | null {
  let before: CounterPoint | null = null
  const inRange: CounterPoint[] = []

  for (const pt of points) {
    if (pt.timeMs > endMs) continue
    if (pt.timeMs <= startMs) {
      before = pt
    } else {
      inRange.push(pt)
    }
  }

  if (inRange.length === 0) {
    if (before && before.timeMs === startMs) {
      return { delta: 0, sampleCount: 1, lastCounter: before.value }
    }
    return null
  }

  let delta = 0
  const first = inRange[0]
  if (before) {
    if (before.timeMs === startMs) {
      if (first.value >= before.value) {
        delta += first.value - before.value
      } else if (first.value < before.value * RESET_DROP_RATIO) {
        delta += first.value
      }
    } else if (first.timeMs - before.timeMs <= MIDNIGHT_INTERP_MAX_GAP_MS) {
      if (first.value >= before.value) {
        const ratio = (startMs - before.timeMs) / (first.timeMs - before.timeMs)
        const midnightVal = before.value + (first.value - before.value) * ratio
        delta += Math.max(0, first.value - midnightVal)
      } else if (first.value < before.value * RESET_DROP_RATIO) {
        delta += first.value
      }
    }
  }

  for (let i = 1; i < inRange.length; i += 1) {
    const prev = inRange[i - 1].value
    const curr = inRange[i].value
    if (curr >= prev) {
      delta += curr - prev
    } else if (curr < prev * RESET_DROP_RATIO) {
      delta += curr
    }
  }

  return {
    delta,
    sampleCount: inRange.length + (before && before.timeMs === startMs ? 1 : 0),
    lastCounter: inRange[inRange.length - 1].value,
  }
}

function applyLiveCounter(baseDelta: number, lastCounter: number | undefined, liveCounter: number | undefined): number {
  if (lastCounter === undefined || liveCounter === undefined || !Number.isFinite(liveCounter) || liveCounter < 0) {
    return baseDelta
  }
  if (liveCounter > lastCounter) return baseDelta + (liveCounter - lastCounter)
  if (liveCounter < lastCounter * RESET_DROP_RATIO) return baseDelta + liveCounter
  // Ignore small backward lag caused by `/api/servers` ~2 min cache behind `/api/history/all`.
  return baseDelta
}

function clampToMonthlyCap(stat: TodayTrafficStat, current?: CurrentTrafficCounters): TodayTrafficStat {
  if (!current) return stat
  let up = stat.up
  let down = stat.down
  if (typeof current.monthTx === 'number' && Number.isFinite(current.monthTx) && current.monthTx > 0) {
    up = Math.min(up, current.monthTx)
  }
  if (typeof current.monthRx === 'number' && Number.isFinite(current.monthRx) && current.monthRx > 0) {
    down = Math.min(down, current.monthRx)
  }
  return up === stat.up && down === stat.down ? stat : { ...stat, up, down }
}

/**
 * Computes today's outbound/inbound traffic using cumulative counters returned by
 * `/api/history/all` (`exact` mode), falling back to trapezoidal rate integration
 * (`estimated` mode) when cumulative columns are absent on unpatched backends.
 */
export function summarizeTodayTraffic(
  rows: readonly HistoryMetricRow[],
  startMs: number,
  endMs: number,
  current?: CurrentTrafficCounters,
): TodayTrafficStat {
  const sorted = rows
    .map((row) => ({ row, timeMs: normalizeTsMs(row.timestamp) }))
    .filter(({ timeMs }) => Number.isFinite(timeMs) && timeMs <= endMs)
    .sort((a, b) => a.timeMs - b.timeMs)

  const monthlyUpPts: CounterPoint[] = []
  const monthlyDownPts: CounterPoint[] = []
  const totalUpPts: CounterPoint[] = []
  const totalDownPts: CounterPoint[] = []

  for (const { row, timeMs } of sorted) {
    const mtx = toNonNegativeNumber(row.net_tx_monthly)
    const mrx = toNonNegativeNumber(row.net_rx_monthly)
    const ttx = toNonNegativeNumber(row.net_tx)
    const trx = toNonNegativeNumber(row.net_rx)
    if (mtx !== null) monthlyUpPts.push({ timeMs, value: mtx })
    if (mrx !== null) monthlyDownPts.push({ timeMs, value: mrx })
    if (ttx !== null) totalUpPts.push({ timeMs, value: ttx })
    if (trx !== null) totalDownPts.push({ timeMs, value: trx })
  }

  const hasMonthlyCols = monthlyUpPts.length > 0 || monthlyDownPts.length > 0
  const hasTotalCols = totalUpPts.length > 0 || totalDownPts.length > 0
  const monthlyHasPositive =
    monthlyUpPts.some((p) => p.value > 0) ||
    monthlyDownPts.some((p) => p.value > 0) ||
    (current?.monthTx ?? 0) > 0 ||
    (current?.monthRx ?? 0) > 0
  const totalHasPositive =
    totalUpPts.some((p) => p.value > 0) ||
    totalDownPts.some((p) => p.value > 0) ||
    (current?.totalTx ?? 0) > 0 ||
    (current?.totalRx ?? 0) > 0

  const counterKind: 'monthly' | 'total' | null =
    hasMonthlyCols && (monthlyHasPositive || !totalHasPositive)
      ? 'monthly'
      : hasTotalCols
        ? 'total'
        : null

  if (counterKind !== null) {
    const upPts = counterKind === 'monthly' ? monthlyUpPts : totalUpPts
    const downPts = counterKind === 'monthly' ? monthlyDownPts : totalDownPts
    const upRes = diffCounterSeries(upPts, startMs, endMs)
    const downRes = diffCounterSeries(downPts, startMs, endMs)

    if (upRes || downRes) {
      return {
        up: upRes?.delta ?? 0,
        down: downRes?.delta ?? 0,
        sampleCount: Math.max(upRes?.sampleCount ?? 0, downRes?.sampleCount ?? 0),
        hasSamples: true,
        mode: 'exact',
        counterKind,
        lastCounterUp: upRes?.lastCounter,
        lastCounterDown: downRes?.lastCounter,
      }
    }

    return { up: 0, down: 0, sampleCount: 0, hasSamples: false, mode: 'exact', counterKind }
  }

  const stat: TodayTrafficStat = { up: 0, down: 0, sampleCount: 0, hasSamples: false, mode: 'estimated' }
  const rawUp = (r: HistoryMetricRow) => (Number.isFinite(Number(r.net_out_speed)) ? Math.max(0, Number(r.net_out_speed)) : 0)
  const rawDown = (r: HistoryMetricRow) => (Number.isFinite(Number(r.net_in_speed)) ? Math.max(0, Number(r.net_in_speed)) : 0)

  const inRange = sorted.filter(({ timeMs }) => timeMs >= startMs)
  const capUp = robustSpeedCap(inRange.map(({ row }) => rawUp(row)))
  const capDown = robustSpeedCap(inRange.map(({ row }) => rawDown(row)))

  let prevTimeMs: number | null = null
  let prevInRange = false
  let prevUp = 0
  let prevDown = 0

  for (const { row, timeMs } of sorted) {
    const up = Math.min(rawUp(row), capUp)
    const down = Math.min(rawDown(row), capDown)

    if (timeMs < startMs) {
      prevTimeMs = timeMs
      prevInRange = false
      prevUp = up
      prevDown = down
      continue
    }

    stat.hasSamples = true
    stat.sampleCount += 1

    if (prevTimeMs !== null) {
      const spanMs = Math.min(MAX_SAMPLE_SPAN_MS, Math.max(0, timeMs - prevTimeMs))
      const upRate = prevInRange ? (prevUp + up) / 2 : up
      const downRate = prevInRange ? (prevDown + down) / 2 : down
      stat.up += (upRate * spanMs) / 1000
      stat.down += (downRate * spanMs) / 1000
    }

    prevTimeMs = timeMs
    prevInRange = true
    prevUp = up
    prevDown = down
  }

  return clampToMonthlyCap(stat, current)
}

/**
 * Merges live WebSocket/snapshot counters onto a cached daily traffic baseline
 * while protecting against `/api/servers` ~2-minute cache lag.
 */
export function withLiveTodayTraffic(
  stat: TodayTrafficStat | null,
  current: CurrentTrafficCounters,
): TodayTrafficStat | null {
  if (!stat || !stat.hasSamples) return stat
  if (stat.mode === 'exact') {
    const liveUp = stat.counterKind === 'total' ? current.totalTx : current.monthTx
    const liveDown = stat.counterKind === 'total' ? current.totalRx : current.monthRx
    return {
      ...stat,
      up: applyLiveCounter(stat.up, stat.lastCounterUp, liveUp),
      down: applyLiveCounter(stat.down, stat.lastCounterDown, liveDown),
    }
  }
  return clampToMonthlyCap(stat, current)
}

type CacheEntry = {
  stat: TodayTrafficStat | null
  fetchedAt: number
  dayKey: number
  failed: boolean
}

type QueueTarget = {
  key: string
  rawId: string
  apiBase: string
  turnstileEnabled: boolean
}

const cache = new Map<string, CacheEntry>()
const listeners = new Map<string, Set<() => void>>()
const activeTargets = new Map<string, QueueTarget>()
const queuedKeys: string[] = []
const inflightKeys = new Set<string>()
let activeCount = 0
let refreshTimer: ReturnType<typeof setTimeout> | undefined
let visibilityWired = false

function notify(key: string) {
  listeners.get(key)?.forEach((fn) => fn())
}

function isHidden(): boolean {
  return typeof document !== 'undefined' && Boolean(document.hidden)
}

function ensureVisibilityListener() {
  if (visibilityWired || typeof document === 'undefined') return
  visibilityWired = true
  document.addEventListener('visibilitychange', () => {
    if (isHidden()) {
      clearTimeout(refreshTimer)
      refreshTimer = undefined
      return
    }
    const now = Date.now()
    const dayKey = beijingDayStartMs(now)
    for (const [key, target] of activeTargets) {
      const entry = cache.get(key)
      const ttl = entry?.failed ? ERROR_RETRY_MS : REFRESH_TTL_MS
      if (!entry || entry.dayKey !== dayKey || now - entry.fetchedAt >= ttl) {
        enqueue(target)
      }
    }
    scheduleRefresh()
  })
}

function scheduleRefresh() {
  clearTimeout(refreshTimer)
  refreshTimer = undefined
  if (activeTargets.size === 0 || isHidden()) return

  const now = Date.now()
  let nextDelay = REFRESH_TTL_MS
  for (const key of activeTargets.keys()) {
    const entry = cache.get(key)
    if (!entry) {
      nextDelay = 0
      break
    }
    const ttl = entry.failed ? ERROR_RETRY_MS : REFRESH_TTL_MS
    const dueIn = Math.max(0, entry.fetchedAt + ttl - now)
    if (dueIn < nextDelay) nextDelay = dueIn
  }

  refreshTimer = setTimeout(() => {
    refreshTimer = undefined
    if (isHidden()) return
    const ts = Date.now()
    const dayKey = beijingDayStartMs(ts)
    for (const [key, target] of activeTargets) {
      const entry = cache.get(key)
      const ttl = entry?.failed ? ERROR_RETRY_MS : REFRESH_TTL_MS
      if (!entry || entry.dayKey !== dayKey || ts - entry.fetchedAt >= ttl) {
        enqueue(target)
      }
    }
    scheduleRefresh()
  }, nextDelay)
}

function drainQueue() {
  while (activeCount < MAX_CONCURRENCY && queuedKeys.length > 0) {
    const key = queuedKeys.shift()!
    const target = activeTargets.get(key)
    if (!target || inflightKeys.has(key)) continue
    inflightKeys.add(key)
    activeCount += 1

    const now = Date.now()
    const startMs = beijingDayStartMs(now)
    const hours = getTodayTrafficHours(startMs, now)

    fetchServerHistory(target.rawId, hours, target.apiBase, target.turnstileEnabled)
      .then((res) => {
        if (res.error || !Array.isArray(res.data)) {
          throw new Error(res.error || 'historyError')
        }
        const endMs = Date.now()
        const dayStart = beijingDayStartMs(endMs)
        const stat = summarizeTodayTraffic(res.data, dayStart, endMs)
        cache.set(key, { stat, fetchedAt: endMs, dayKey: dayStart, failed: false })
        notify(key)
      })
      .catch(() => {
        const failedAt = Date.now()
        const prev = cache.get(key)
        cache.set(key, {
          stat: prev?.dayKey === beijingDayStartMs(failedAt) ? prev.stat : null,
          fetchedAt: failedAt,
          dayKey: beijingDayStartMs(failedAt),
          failed: true,
        })
        notify(key)
      })
      .finally(() => {
        inflightKeys.delete(key)
        activeCount -= 1
        drainQueue()
        scheduleRefresh()
      })
  }
}

function enqueue(target: QueueTarget) {
  if (inflightKeys.has(target.key) || queuedKeys.includes(target.key)) return
  queuedKeys.push(target.key)
  drainQueue()
}

export function getCachedTodayTraffic(rawId: string, apiBase: string): TodayTrafficStat | null {
  const key = `${apiBase}::${rawId}`
  const entry = cache.get(key)
  if (!entry || entry.dayKey !== beijingDayStartMs(Date.now())) return null
  return entry.stat
}

/**
 * Lazily tracks viewport visibility for a node card and provides its estimated
 * daily traffic (Beijing Time 00:00 -> now), refreshing at most every 10 minutes
 * while visible in the foreground.
 */
export function useNodeTodayTraffic({
  rawId,
  apiBase,
  enabled,
  turnstileEnabled,
  cardRef,
}: {
  rawId: string
  apiBase: string
  enabled: boolean
  turnstileEnabled: boolean
  cardRef?: RefObject<HTMLElement | null>
}): TodayTrafficStat | null {
  const key = `${apiBase}::${rawId}`
  const [visible, setVisible] = useState(() => !cardRef || typeof IntersectionObserver !== 'function')
  const [, setTick] = useState(0)

  useEffect(() => {
    if (!enabled) return
    if (!cardRef || typeof IntersectionObserver !== 'function') {
      setVisible(true)
      return
    }
    const el = cardRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true)
        }
      },
      { rootMargin: '200px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [enabled, cardRef])

  useEffect(() => {
    if (!enabled || !visible) return
    ensureVisibilityListener()

    const bump = () => setTick((n) => n + 1)
    let set = listeners.get(key)
    if (!set) listeners.set(key, (set = new Set()))
    set.add(bump)

    const target: QueueTarget = { key, rawId, apiBase, turnstileEnabled }
    activeTargets.set(key, target)

    const now = Date.now()
    const dayKey = beijingDayStartMs(now)
    const entry = cache.get(key)
    const ttl = entry?.failed ? ERROR_RETRY_MS : REFRESH_TTL_MS
    if (!entry || entry.dayKey !== dayKey || now - entry.fetchedAt >= ttl) {
      if (!isHidden()) enqueue(target)
    }
    scheduleRefresh()

    return () => {
      set?.delete(bump)
      if (set && set.size === 0) {
        listeners.delete(key)
        activeTargets.delete(key)
        scheduleRefresh()
      }
    }
  }, [enabled, visible, key, rawId, apiBase, turnstileEnabled])

  if (!enabled) return null
  return getCachedTodayTraffic(rawId, apiBase)
}

export interface TodayTrafficNodeInput {
  rawId: string
  apiBase: string
  month_tx: number
  month_rx: number
  total_tx: number
  total_rx: number
}

export interface TodayTrafficAggregate {
  up: number
  down: number
  readyCount: number
  totalCount: number
  exactCount: number
  hasAny: boolean
}

const ZERO_AGGREGATE: TodayTrafficAggregate = {
  up: 0,
  down: 0,
  readyCount: 0,
  totalCount: 0,
  exactCount: 0,
  hasAny: false,
}

/**
 * Aggregates today's traffic (Beijing Time 00:00 -> now) across multiple nodes,
 * sharing the same module-level cache, listener registry, and fetch queue as
 * `useNodeTodayTraffic` to avoid duplicate `/api/history/all` requests.
 */
export function useNodesTodayTraffic({
  nodes,
  enabled,
  turnstileEnabled,
}: {
  nodes: readonly TodayTrafficNodeInput[]
  enabled: boolean
  turnstileEnabled: boolean
}): TodayTrafficAggregate {
  const [, setTick] = useState(0)
  const targetsRef = useRef<QueueTarget[]>([])

  let signature = ''
  if (enabled && nodes.length > 0) {
    const unique = new Map<string, QueueTarget>()
    for (const node of nodes) {
      const key = `${node.apiBase}::${node.rawId}`
      if (!unique.has(key)) {
        unique.set(key, { key, rawId: node.rawId, apiBase: node.apiBase, turnstileEnabled })
      }
    }
    const entries = [...unique.values()]
    targetsRef.current = entries
    signature = entries
      .map((t) => t.key)
      .sort()
      .join('\n')
  } else {
    targetsRef.current = []
  }

  useEffect(() => {
    const targets = targetsRef.current
    if (!enabled || targets.length === 0) return
    ensureVisibilityListener()

    const bump = () => setTick((n) => n + 1)
    const now = Date.now()
    const dayKey = beijingDayStartMs(now)

    for (const target of targets) {
      let set = listeners.get(target.key)
      if (!set) listeners.set(target.key, (set = new Set()))
      set.add(bump)

      activeTargets.set(target.key, target)
      const entry = cache.get(target.key)
      const ttl = entry?.failed ? ERROR_RETRY_MS : REFRESH_TTL_MS
      if (!entry || entry.dayKey !== dayKey || now - entry.fetchedAt >= ttl) {
        if (!isHidden()) enqueue(target)
      }
    }
    scheduleRefresh()

    return () => {
      for (const target of targets) {
        const set = listeners.get(target.key)
        set?.delete(bump)
        if (set && set.size === 0) {
          listeners.delete(target.key)
          activeTargets.delete(target.key)
        }
      }
      scheduleRefresh()
    }
  }, [enabled, turnstileEnabled, signature])

  if (!enabled) return ZERO_AGGREGATE

  let up = 0
  let down = 0
  let readyCount = 0
  let exactCount = 0

  for (const node of nodes) {
    const stat = withLiveTodayTraffic(getCachedTodayTraffic(node.rawId, node.apiBase), {
      monthTx: node.month_tx,
      monthRx: node.month_rx,
      totalTx: node.total_tx,
      totalRx: node.total_rx,
    })
    if (stat?.hasSamples) {
      up += stat.up
      down += stat.down
      readyCount += 1
      if (stat.mode === 'exact') exactCount += 1
    }
  }

  return {
    up,
    down,
    readyCount,
    totalCount: nodes.length,
    exactCount,
    hasAny: readyCount > 0,
  }
}

/** Resets module-level daily traffic caches and timers (for isolated unit tests). */
export function resetTodayTrafficStoreForTest() {
  clearTimeout(refreshTimer)
  refreshTimer = undefined
  cache.clear()
  listeners.clear()
  activeTargets.clear()
  queuedKeys.length = 0
  inflightKeys.clear()
  activeCount = 0
}
