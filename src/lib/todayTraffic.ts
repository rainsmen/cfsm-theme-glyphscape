import { createContext, useEffect, useState, type RefObject } from 'react'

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
}

const HOUR_MS = 3_600_000
const MAX_SAMPLE_SPAN_MS = 10 * 60_000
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

function robustSpeedCap(values: number[]): number {
  const positive = values.filter((v) => v > 0).sort((a, b) => a - b)
  if (positive.length < OUTLIER_MIN_SAMPLES) return Number.POSITIVE_INFINITY
  const mid = Math.floor(positive.length / 2)
  const median = positive.length % 2 === 0 ? (positive[mid - 1] + positive[mid]) / 2 : positive[mid]
  return median > 0 ? median * OUTLIER_SPEED_FACTOR : Number.POSITIVE_INFINITY
}

/**
 * Estimates today's outbound/inbound traffic from `/api/history/all` instantaneous
 * rate rows using trapezoidal integration and 10x median outlier clamping.
 */
export function summarizeTodayTraffic(
  rows: readonly HistoryMetricRow[],
  startMs: number,
  endMs: number,
): TodayTrafficStat {
  const stat: TodayTrafficStat = { up: 0, down: 0, sampleCount: 0, hasSamples: false }
  const sorted = rows
    .map((row) => ({ row, timeMs: normalizeTsMs(row.timestamp) }))
    .filter(({ timeMs }) => Number.isFinite(timeMs) && timeMs <= endMs)
    .sort((a, b) => a.timeMs - b.timeMs)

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

  return stat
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
