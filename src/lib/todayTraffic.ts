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
  upCounterKind?: 'monthly' | 'total'
  downCounterKind?: 'monthly' | 'total'
  hasUp?: boolean
  hasDown?: boolean
  lastCounterUp?: number
  lastCounterDown?: number
  lastCounterUpTimeMs?: number
  lastCounterDownTimeMs?: number
  stale?: boolean
  failed?: boolean
  lastSuccessAt?: number | null
}

export interface CurrentTrafficCounters {
  monthTx?: number
  monthRx?: number
  totalTx?: number
  totalRx?: number
  timestampMs?: number
}

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
const MIDNIGHT_SKEW_MS = 50
const MAX_SAMPLE_SPAN_MS = 10 * 60_000
const MIDNIGHT_INTERP_MAX_GAP_MS = 30 * 60_000
const RESET_DROP_RATIO = 0.8
const OUTLIER_SPEED_FACTOR = 10
const OUTLIER_MIN_SAMPLES = 5
const REFRESH_TTL_MS = 10 * 60_000
const ERROR_RETRY_BASE_MS = 60_000
const ERROR_RETRY_MAX_MS = 10 * 60_000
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

type CounterDiffResult = {
  delta: number
  sampleCount: number
  lastCounter: number
  lastCounterTimeMs: number
}

function diffCounterSeries(
  points: readonly CounterPoint[],
  startMs: number,
  endMs: number,
): CounterDiffResult | null {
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
      return { delta: 0, sampleCount: 1, lastCounter: before.value, lastCounterTimeMs: before.timeMs }
    }
    return null
  }

  let delta = 0
  const first = inRange[0]
  let acceptedVal = first.value
  let lastCounterTimeMs = first.timeMs

  if (before) {
    if (before.timeMs === startMs) {
      if (first.value >= before.value) {
        delta += first.value - before.value
      } else if (first.value < before.value * RESET_DROP_RATIO) {
        delta += first.value
      } else {
        // Ignore small backward dip without lowering the high-water mark.
        acceptedVal = before.value
        lastCounterTimeMs = before.timeMs
      }
    } else if (first.timeMs - before.timeMs <= MIDNIGHT_INTERP_MAX_GAP_MS) {
      if (first.value >= before.value) {
        const ratio = (startMs - before.timeMs) / (first.timeMs - before.timeMs)
        const midnightVal = before.value + (first.value - before.value) * ratio
        delta += Math.max(0, first.value - midnightVal)
      } else if (first.value < before.value * RESET_DROP_RATIO) {
        delta += first.value
      } else {
        acceptedVal = before.value
        lastCounterTimeMs = before.timeMs
      }
    }
  }

  for (let i = 1; i < inRange.length; i += 1) {
    const pt = inRange[i]
    const curr = pt.value
    if (curr >= acceptedVal) {
      delta += curr - acceptedVal
      acceptedVal = curr
      lastCounterTimeMs = pt.timeMs
    } else if (curr < acceptedVal * RESET_DROP_RATIO) {
      delta += curr
      acceptedVal = curr
      lastCounterTimeMs = pt.timeMs
    }
    // Small backward dip (< 20% drop): ignore and keep existing high-water mark.
  }

  return {
    delta,
    sampleCount: inRange.length + (before && before.timeMs === startMs ? 1 : 0),
    lastCounter: acceptedVal,
    lastCounterTimeMs,
  }
}

function applyLiveCounter(
  baseDelta: number,
  lastCounter: number | undefined,
  liveCounter: number | undefined,
  lastCounterTimeMs?: number,
  liveTimeMs?: number,
): number {
  if (lastCounter === undefined || liveCounter === undefined || !Number.isFinite(liveCounter) || liveCounter < 0) {
    return baseDelta
  }
  if (lastCounterTimeMs !== undefined && liveTimeMs !== undefined && liveTimeMs <= lastCounterTimeMs) {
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

function resolveDirectionCounter(
  monthlyPts: readonly CounterPoint[],
  totalPts: readonly CounterPoint[],
  curMonthly: number | undefined,
  curTotal: number | undefined,
  startMs: number,
  endMs: number,
): { kind: 'monthly' | 'total' | null; res: CounterDiffResult | null } {
  const hasMonthlyCols = monthlyPts.length > 0
  const hasTotalCols = totalPts.length > 0
  const monthlyHasPositive = monthlyPts.some((p) => p.value > 0) || (curMonthly ?? 0) > 0
  const totalHasPositive = totalPts.some((p) => p.value > 0) || (curTotal ?? 0) > 0

  const kind: 'monthly' | 'total' | null =
    hasMonthlyCols && (monthlyHasPositive || !totalHasPositive)
      ? 'monthly'
      : hasTotalCols
        ? 'total'
        : null

  if (kind === null) return { kind: null, res: null }
  const pts = kind === 'monthly' ? monthlyPts : totalPts
  return { kind, res: diffCounterSeries(pts, startMs, endMs) }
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

  const upResolved = resolveDirectionCounter(monthlyUpPts, totalUpPts, current?.monthTx, current?.totalTx, startMs, endMs)
  const downResolved = resolveDirectionCounter(monthlyDownPts, totalDownPts, current?.monthRx, current?.totalRx, startMs, endMs)

  if (upResolved.kind !== null || downResolved.kind !== null) {
    const upRes = upResolved.res
    const downRes = downResolved.res

    if (upRes || downRes) {
      const hasUp = Boolean(upRes)
      const hasDown = Boolean(downRes)
      return {
        up: upRes?.delta ?? 0,
        down: downRes?.delta ?? 0,
        sampleCount: Math.max(upRes?.sampleCount ?? 0, downRes?.sampleCount ?? 0),
        hasSamples: true,
        mode: hasUp && hasDown ? 'exact' : 'estimated',
        counterKind: upResolved.kind ?? downResolved.kind ?? undefined,
        ...(upResolved.kind ? { upCounterKind: upResolved.kind } : {}),
        ...(downResolved.kind ? { downCounterKind: downResolved.kind } : {}),
        hasUp,
        hasDown,
        lastCounterUp: upRes?.lastCounter,
        lastCounterDown: downRes?.lastCounter,
        lastCounterUpTimeMs: upRes?.lastCounterTimeMs,
        lastCounterDownTimeMs: downRes?.lastCounterTimeMs,
      }
    }

    return {
      up: 0,
      down: 0,
      sampleCount: 0,
      hasSamples: false,
      mode: 'exact',
      counterKind: upResolved.kind ?? downResolved.kind ?? undefined,
      ...(upResolved.kind ? { upCounterKind: upResolved.kind } : {}),
      ...(downResolved.kind ? { downCounterKind: downResolved.kind } : {}),
      hasUp: false,
      hasDown: false,
    }
  }

  const stat: TodayTrafficStat = {
    up: 0,
    down: 0,
    sampleCount: 0,
    hasSamples: false,
    mode: 'estimated',
    hasUp: true,
    hasDown: true,
  }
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
      const segStartMs = Math.max(prevTimeMs, startMs)
      const spanMs = Math.min(MAX_SAMPLE_SPAN_MS, Math.max(0, timeMs - segStartMs))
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
  if (stat.upCounterKind || stat.downCounterKind || stat.counterKind) {
    const upKind = stat.upCounterKind ?? stat.counterKind
    const downKind = stat.downCounterKind ?? stat.counterKind
    const liveUp = upKind === 'total' ? current.totalTx : current.monthTx
    const liveDown = downKind === 'total' ? current.totalRx : current.monthRx
    return {
      ...stat,
      up:
        stat.hasUp === false
          ? 0
          : applyLiveCounter(stat.up, stat.lastCounterUp, liveUp, stat.lastCounterUpTimeMs, current.timestampMs),
      down:
        stat.hasDown === false
          ? 0
          : applyLiveCounter(stat.down, stat.lastCounterDown, liveDown, stat.lastCounterDownTimeMs, current.timestampMs),
    }
  }
  return clampToMonthlyCap(stat, current)
}

type CacheEntry = {
  stat: TodayTrafficStat | null
  fetchedAt: number
  lastSuccessAt: number | null
  dayKey: number
  failed: boolean
  consecutiveFailures: number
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

function getEntryNextDueMs(entry: CacheEntry, nextMidnightMs: number): number {
  const midnightRefreshAt = nextMidnightMs + MIDNIGHT_SKEW_MS
  if (entry.failed) {
    const backoff = Math.min(ERROR_RETRY_MAX_MS, ERROR_RETRY_BASE_MS * 2 ** Math.max(0, entry.consecutiveFailures - 1))
    return Math.min(entry.fetchedAt + backoff, midnightRefreshAt)
  }
  // Exact counter mode updates continuously via live WS/snapshot counters; only re-anchor at Beijing midnight.
  if (entry.stat?.mode === 'exact' && entry.stat.hasSamples) {
    return midnightRefreshAt
  }
  return Math.min(entry.fetchedAt + REFRESH_TTL_MS, midnightRefreshAt)
}

function isTargetDue(key: string, now: number, dayKey: number, nextMidnightMs: number): boolean {
  if (inflightKeys.has(key) || queuedKeys.includes(key)) return false
  const entry = cache.get(key)
  if (!entry || entry.dayKey !== dayKey) return true
  return now >= getEntryNextDueMs(entry, nextMidnightMs)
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
    const nextMidnightMs = dayKey + DAY_MS
    for (const [key, target] of activeTargets) {
      const entry = cache.get(key)
      if (entry && entry.dayKey !== dayKey) notify(key)
      if (isTargetDue(key, now, dayKey, nextMidnightMs)) {
        enqueue(target)
      }
    }
    drainQueue()
    scheduleRefresh()
  })
}

function scheduleRefresh() {
  clearTimeout(refreshTimer)
  refreshTimer = undefined
  if (activeTargets.size === 0 || isHidden()) return

  const now = Date.now()
  const dayKey = beijingDayStartMs(now)
  const nextMidnightMs = dayKey + DAY_MS
  let nextDelay = Number.POSITIVE_INFINITY

  for (const key of activeTargets.keys()) {
    if (inflightKeys.has(key) || queuedKeys.includes(key)) continue
    const entry = cache.get(key)
    if (!entry || entry.dayKey !== dayKey) {
      nextDelay = 0
      break
    }
    const dueIn = Math.max(0, getEntryNextDueMs(entry, nextMidnightMs) - now)
    if (dueIn < nextDelay) nextDelay = dueIn
  }

  if (!Number.isFinite(nextDelay)) return

  refreshTimer = setTimeout(() => {
    refreshTimer = undefined
    if (isHidden()) return
    const ts = Date.now()
    const tsDayKey = beijingDayStartMs(ts)
    const tsNextMidnight = tsDayKey + DAY_MS
    for (const [key, target] of activeTargets) {
      const entry = cache.get(key)
      if (entry && entry.dayKey !== tsDayKey) notify(key)
      if (isTargetDue(key, ts, tsDayKey, tsNextMidnight)) {
        enqueue(target)
      }
    }
    scheduleRefresh()
  }, nextDelay)
}

function drainQueue() {
  if (isHidden()) return
  while (activeCount < MAX_CONCURRENCY && queuedKeys.length > 0) {
    const key = queuedKeys.shift()!
    const target = activeTargets.get(key)
    if (!target || inflightKeys.has(key)) continue
    inflightKeys.add(key)
    activeCount += 1

    const now = Date.now()
    const requestDayKey = beijingDayStartMs(now)
    const hours = getTodayTrafficHours(requestDayKey, now)
    let requeueAfterMidnight = false

    fetchServerHistory(target.rawId, hours, target.apiBase, target.turnstileEnabled)
      .then((res) => {
        if (res.error || !Array.isArray(res.data)) {
          throw new Error(res.error || 'historyError')
        }
        const endMs = Date.now()
        const endDayKey = beijingDayStartMs(endMs)
        const stat = summarizeTodayTraffic(res.data, endDayKey, endMs)
        if (endDayKey !== requestDayKey && !stat.hasSamples) {
          cache.delete(key)
          requeueAfterMidnight = true
          notify(key)
          return
        }
        cache.set(key, {
          stat,
          fetchedAt: endMs,
          lastSuccessAt: endMs,
          dayKey: endDayKey,
          failed: false,
          consecutiveFailures: 0,
        })
        notify(key)
      })
      .catch(() => {
        const failedAt = Date.now()
        const dayStart = beijingDayStartMs(failedAt)
        const prev = cache.get(key)
        const sameDay = prev?.dayKey === dayStart
        cache.set(key, {
          stat: sameDay ? prev.stat : null,
          fetchedAt: failedAt,
          lastSuccessAt: sameDay ? prev.lastSuccessAt : null,
          dayKey: dayStart,
          failed: true,
          consecutiveFailures: (sameDay && prev.failed ? prev.consecutiveFailures : 0) + 1,
        })
        notify(key)
      })
      .finally(() => {
        inflightKeys.delete(key)
        activeCount -= 1
        if (requeueAfterMidnight && activeTargets.has(key) && !isHidden()) {
          enqueue(target)
        }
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

function unqueue(key: string) {
  const idx = queuedKeys.indexOf(key)
  if (idx >= 0) queuedKeys.splice(idx, 1)
}

export function getCachedTodayTraffic(rawId: string, apiBase: string): TodayTrafficStat | null {
  const key = `${apiBase}::${rawId}`
  const entry = cache.get(key)
  if (!entry || entry.dayKey !== beijingDayStartMs(Date.now()) || !entry.stat) return null
  if (entry.failed) {
    return { ...entry.stat, stale: true, failed: true, lastSuccessAt: entry.lastSuccessAt }
  }
  return { ...entry.stat, lastSuccessAt: entry.lastSuccessAt }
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
        const last = entries[entries.length - 1]
        if (last) setVisible(last.isIntersecting)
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
    const nextMidnightMs = dayKey + DAY_MS
    if (isTargetDue(key, now, dayKey, nextMidnightMs)) {
      if (!isHidden()) enqueue(target)
    }
    scheduleRefresh()

    return () => {
      set?.delete(bump)
      if (set && set.size === 0) {
        listeners.delete(key)
        activeTargets.delete(key)
        unqueue(key)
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
  day_tx?: number
  day_rx?: number
  hasNativeDailyTraffic?: boolean
  counterTimeMs?: number
}

export interface TodayTrafficAggregate {
  up: number
  down: number
  readyCount: number
  totalCount: number
  exactCount: number
  failedCount: number
  pendingCount: number
  staleCount: number
  complete: boolean
  lastSuccessAt: number | null
  hasAny: boolean
}

const ZERO_AGGREGATE: TodayTrafficAggregate = {
  up: 0,
  down: 0,
  readyCount: 0,
  totalCount: 0,
  exactCount: 0,
  failedCount: 0,
  pendingCount: 0,
  staleCount: 0,
  complete: false,
  lastSuccessAt: null,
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
      if (node.hasNativeDailyTraffic) continue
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
    const nextMidnightMs = dayKey + DAY_MS

    for (const target of targets) {
      let set = listeners.get(target.key)
      if (!set) listeners.set(target.key, (set = new Set()))
      set.add(bump)

      activeTargets.set(target.key, target)
      if (isTargetDue(target.key, now, dayKey, nextMidnightMs)) {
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
          unqueue(target.key)
        }
      }
      scheduleRefresh()
    }
  }, [enabled, turnstileEnabled, signature])

  if (!enabled) return ZERO_AGGREGATE

  const dayKey = beijingDayStartMs(Date.now())
  let up = 0
  let down = 0
  let readyCount = 0
  let exactCount = 0
  let failedCount = 0
  let pendingCount = 0
  let staleCount = 0
  let lastSuccessAt: number | null = null

  for (const node of nodes) {
    if (node.hasNativeDailyTraffic) {
      up += Math.max(0, node.day_tx ?? 0)
      down += Math.max(0, node.day_rx ?? 0)
      readyCount += 1
      exactCount += 1
      continue
    }

    const key = `${node.apiBase}::${node.rawId}`
    const rawEntry = cache.get(key)
    const entry = rawEntry && rawEntry.dayKey === dayKey ? rawEntry : undefined
    const isPending = inflightKeys.has(key) || queuedKeys.includes(key)

    if (entry && !entry.failed) {
      if (entry.lastSuccessAt !== null) {
        lastSuccessAt = lastSuccessAt === null ? entry.lastSuccessAt : Math.max(lastSuccessAt, entry.lastSuccessAt)
      }
      if (entry.stat?.hasSamples) {
        const stat = withLiveTodayTraffic(entry.stat, {
          monthTx: node.month_tx,
          monthRx: node.month_rx,
          totalTx: node.total_tx,
          totalRx: node.total_rx,
          timestampMs: node.counterTimeMs,
        })
        if (stat) {
          up += stat.up
          down += stat.down
          readyCount += 1
          if (stat.mode === 'exact') exactCount += 1
        }
      } else if (isPending) {
        pendingCount += 1
      } else {
        readyCount += 1
      }
    } else if (entry && entry.failed) {
      failedCount += 1
      if (entry.lastSuccessAt !== null) {
        lastSuccessAt = lastSuccessAt === null ? entry.lastSuccessAt : Math.max(lastSuccessAt, entry.lastSuccessAt)
      }
      if (entry.stat?.hasSamples) {
        const stat = withLiveTodayTraffic(entry.stat, {
          monthTx: node.month_tx,
          monthRx: node.month_rx,
          totalTx: node.total_tx,
          totalRx: node.total_rx,
          timestampMs: node.counterTimeMs,
        })
        if (stat) {
          up += stat.up
          down += stat.down
          staleCount += 1
        }
      }
    } else {
      pendingCount += 1
    }
  }

  const totalCount = nodes.length
  const complete = totalCount > 0 && failedCount === 0 && pendingCount === 0 && staleCount === 0 && readyCount === totalCount

  return {
    up,
    down,
    readyCount,
    totalCount,
    exactCount,
    failedCount,
    pendingCount,
    staleCount,
    complete,
    lastSuccessAt,
    hasAny: readyCount > 0 || staleCount > 0,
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
