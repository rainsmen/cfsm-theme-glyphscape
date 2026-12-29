import { describe, expect, it } from 'vitest'

import { beijingDayStartMs } from './format'
import { getTodayTrafficHours, summarizeTodayTraffic, withLiveTodayTraffic } from './todayTraffic'

describe('beijingDayStartMs', () => {
  it('computes 00:00 Beijing Time (UTC+8) in epoch milliseconds', () => {
    // 2026-12-17 00:30:00 Beijing Time = 2026-12-16T16:30:00Z
    expect(beijingDayStartMs(Date.parse('2026-12-16T16:30:00Z'))).toBe(Date.parse('2026-12-16T16:00:00Z'))
    // 2026-12-16 23:30:00 Beijing Time = 2026-12-16T15:30:00Z
    expect(beijingDayStartMs(Date.parse('2026-12-16T15:30:00Z'))).toBe(Date.parse('2026-12-15T16:00:00Z'))
  })
})

describe('getTodayTrafficHours', () => {
  it('picks the smallest allowed history step >= elapsed + 1h and caps at 24h', () => {
    const start = Date.parse('2026-12-16T16:00:00Z')
    expect(getTodayTrafficHours(start, start + 10 * 60_000)).toBe(6)
    expect(getTodayTrafficHours(start, start + 4 * 3_600_000)).toBe(6)
    expect(getTodayTrafficHours(start, start + 6 * 3_600_000)).toBe(12)
    expect(getTodayTrafficHours(start, start + 12 * 3_600_000)).toBe(24)
    expect(getTodayTrafficHours(start, start + 23.9 * 3_600_000)).toBe(24)
  })
})

describe('summarizeTodayTraffic', () => {
  const start = Date.parse('2026-12-16T16:00:00Z')

  it('uses pre-midnight sample as time anchor only and trapezoidal integration in-range', () => {
    const rows = [
      // Pre-midnight anchor (100 MB/s must NOT bleed into today)
      { timestamp: start - 60_000, net_out_speed: 100_000_000, net_in_speed: 50_000_000 },
      // At 00:01: 1 MB/s up, 2 MB/s down -> span 60s (since 00:00) * current rate = 60 MB up, 120 MB down
      { timestamp: start + 60_000, net_out_speed: 1_000_000, net_in_speed: 2_000_000 },
      // At 00:02: 3 MB/s up, 4 MB/s down -> trapezoid avg (2 MB/s up, 3 MB/s down) * 60s = 120 MB up, 180 MB down
      { timestamp: start + 120_000, net_out_speed: 3_000_000, net_in_speed: 4_000_000 },
    ]
    const stat = summarizeTodayTraffic(rows, start, start + 180_000)
    expect(stat.mode).toBe('estimated')
    expect(stat.hasSamples).toBe(true)
    expect(stat.sampleCount).toBe(2)
    expect(stat.up).toBe(180_000_000)
    expect(stat.down).toBe(300_000_000)
  })

  it('caps offline sample gaps at 10 minutes and handles second-precision timestamps', () => {
    const startSec = Math.floor(start / 1000)
    const rows = [
      { timestamp: startSec + 60, net_out_speed: 1_000, net_in_speed: 2_000 },
      // 1 hour gap later -> capped to 600s
      { timestamp: startSec + 3660, net_out_speed: 1_000, net_in_speed: 2_000 },
    ]
    const stat = summarizeTodayTraffic(rows, start, start + 4000_000)
    expect(stat.mode).toBe('estimated')
    expect(stat.up).toBe(600_000)
    expect(stat.down).toBe(1_200_000)
  })

  it('clamps single-point high-speed outliers to 10x the median', () => {
    const rows = [
      { timestamp: start + 60_000, net_out_speed: 1_000, net_in_speed: 1_000 },
      { timestamp: start + 120_000, net_out_speed: 1_000, net_in_speed: 1_000 },
      { timestamp: start + 180_000, net_out_speed: 1_000, net_in_speed: 1_000 },
      { timestamp: start + 240_000, net_out_speed: 1_000, net_in_speed: 1_000 },
      { timestamp: start + 300_000, net_out_speed: 500_000, net_in_speed: 1_000 },
    ]
    // Median up = 1000 -> cap = 10_000; interval 4..5 averages (1000 + 10_000)/2 = 5_500 * 60 = 330_000
    // Intervals 1..2, 2..3, 3..4 each = 1000 * 60 = 60_000 -> total 180_000 + 330_000 = 510_000
    const stat = summarizeTodayTraffic(rows, start, start + 360_000)
    expect(stat.mode).toBe('estimated')
    expect(stat.up).toBe(510_000)
    expect(stat.down).toBe(240_000)
  })

  it('caps estimated mode traffic by current monthly usage on unpatched backends', () => {
    const rows = [
      { timestamp: start + 60_000, net_out_speed: 100_000_000, net_in_speed: 200_000_000 },
      { timestamp: start + 660_000, net_out_speed: 100_000_000, net_in_speed: 200_000_000 },
    ]
    const stat = summarizeTodayTraffic(rows, start, start + 700_000, {
      monthTx: 30_000_000,
      monthRx: 50_000_000,
    })
    expect(stat.mode).toBe('estimated')
    expect(stat.up).toBe(30_000_000)
    expect(stat.down).toBe(50_000_000)
  })

  it('computes exact monthly counter diffs invariant to sparse sampling', () => {
    const denseRows = [
      { timestamp: start, net_tx_monthly: 10_000, net_rx_monthly: 20_000, net_out_speed: 999_999 },
      { timestamp: start + 5 * 60_000, net_tx_monthly: 40_000, net_rx_monthly: 25_000, net_out_speed: 50_000 },
      { timestamp: start + 10 * 60_000, net_tx_monthly: 45_000, net_rx_monthly: 60_000, net_out_speed: 0 },
      { timestamp: start + 25 * 60_000, net_tx_monthly: 90_000, net_rx_monthly: 80_000, net_out_speed: 90_000 },
    ]
    const sparseRows = [denseRows[0], denseRows[3]]

    const dense = summarizeTodayTraffic(denseRows, start, start + 30 * 60_000)
    const sparse = summarizeTodayTraffic(sparseRows, start, start + 30 * 60_000)

    expect(dense).toEqual({
      up: 80_000,
      down: 60_000,
      sampleCount: 4,
      hasSamples: true,
      mode: 'exact',
      counterKind: 'monthly',
      upCounterKind: 'monthly',
      downCounterKind: 'monthly',
      hasUp: true,
      hasDown: true,
      lastCounterUp: 90_000,
      lastCounterDown: 80_000,
      lastCounterUpTimeMs: start + 25 * 60_000,
      lastCounterDownTimeMs: start + 25 * 60_000,
    })
    expect(sparse.mode).toBe('exact')
    expect(sparse.up).toBe(dense.up)
    expect(sparse.down).toBe(dense.down)
  })

  it('linearly interpolates across midnight when gap <= 30m and starts at first sample when gap > 30m', () => {
    const interpRows = [
      { timestamp: start - 10 * 60_000, net_tx_monthly: 1_000, net_rx_monthly: 2_000 },
      { timestamp: start + 10 * 60_000, net_tx_monthly: 1_400, net_rx_monthly: 2_600 },
    ]
    const interp = summarizeTodayTraffic(interpRows, start, start + 15 * 60_000)
    expect(interp.mode).toBe('exact')
    expect(interp.up).toBe(200)
    expect(interp.down).toBe(300)

    const gappedRows = [
      { timestamp: start - 40 * 60_000, net_tx_monthly: 1_000, net_rx_monthly: 2_000 },
      { timestamp: start + 10 * 60_000, net_tx_monthly: 1_400, net_rx_monthly: 2_600 },
      { timestamp: start + 20 * 60_000, net_tx_monthly: 1_900, net_rx_monthly: 3_000 },
    ]
    const gapped = summarizeTodayTraffic(gappedRows, start, start + 25 * 60_000)
    expect(gapped.up).toBe(500)
    expect(gapped.down).toBe(400)
  })

  it('handles mid-day and across-midnight counter resets without inflating', () => {
    const midDayResetRows = [
      { timestamp: start, net_tx_monthly: 1_000, net_rx_monthly: 500 },
      { timestamp: start + 5 * 60_000, net_tx_monthly: 1_500, net_rx_monthly: 900 },
      { timestamp: start + 10 * 60_000, net_tx_monthly: 200, net_rx_monthly: 100 },
      { timestamp: start + 15 * 60_000, net_tx_monthly: 500, net_rx_monthly: 350 },
    ]
    const midDay = summarizeTodayTraffic(midDayResetRows, start, start + 20 * 60_000)
    expect(midDay.up).toBe(1_000)
    expect(midDay.down).toBe(750)

    const midnightResetRows = [
      { timestamp: start - 5 * 60_000, net_tx_monthly: 10_000, net_rx_monthly: 10_000 },
      { timestamp: start + 5 * 60_000, net_tx_monthly: 300, net_rx_monthly: 450 },
    ]
    const midnight = summarizeTodayTraffic(midnightResetRows, start, start + 10 * 60_000)
    expect(midnight.up).toBe(300)
    expect(midnight.down).toBe(450)
  })

  it('falls back to total net_tx/net_rx counters when monthly counters are absent or zero', () => {
    const rows = [
      { timestamp: start, net_tx: 5_000, net_rx: 8_000, net_tx_monthly: 0, net_rx_monthly: 0 },
      { timestamp: start + 10 * 60_000, net_tx: 6_500, net_rx: 9_200, net_tx_monthly: 0, net_rx_monthly: 0 },
    ]
    const stat = summarizeTodayTraffic(rows, start, start + 15 * 60_000)
    expect(stat.mode).toBe('exact')
    expect(stat.counterKind).toBe('total')
    expect(stat.up).toBe(1_500)
    expect(stat.down).toBe(1_200)
  })
})

describe('withLiveTodayTraffic', () => {
  const start = Date.parse('2026-12-16T16:00:00Z')

  it('adds live delta, detects genuine reset, and ignores stale snapshot cache lag', () => {
    const base = summarizeTodayTraffic(
      [
        { timestamp: start, net_tx_monthly: 1_000, net_rx_monthly: 2_000 },
        { timestamp: start + 10 * 60_000, net_tx_monthly: 1_500, net_rx_monthly: 3_000 },
      ],
      start,
      start + 15 * 60_000,
    )

    // Live counters ahead of last history row
    const advanced = withLiveTodayTraffic(base, { monthTx: 1_900, monthRx: 3_400 })
    expect(advanced?.up).toBe(900)
    expect(advanced?.down).toBe(1_400)

    // Stale /api/servers cache slightly behind last history row (>= 80% of lastCounter) -> adds 0, never treats as reset
    const lagged = withLiveTodayTraffic(base, { monthTx: 1_350, monthRx: 2_700 })
    expect(lagged?.up).toBe(500)
    expect(lagged?.down).toBe(1_000)

    // Genuine cycle reset (< 80% of lastCounter) -> adds post-reset live counter
    const reset = withLiveTodayTraffic(base, { monthTx: 250, monthRx: 400 })
    expect(reset?.up).toBe(750)
    expect(reset?.down).toBe(1_400)
  })

  it('caps estimated stats against current monthly counters', () => {
    const est = summarizeTodayTraffic(
      [
        { timestamp: start + 60_000, net_out_speed: 100_000, net_in_speed: 200_000 },
        { timestamp: start + 660_000, net_out_speed: 100_000, net_in_speed: 200_000 },
      ],
      start,
      start + 700_000,
    )
    const capped = withLiveTodayTraffic(est, { monthTx: 12_000, monthRx: 15_000 })
    expect(capped?.up).toBe(12_000)
    expect(capped?.down).toBe(15_000)
  })

  it('keeps cycle high-water mark on small backward counter dips, rejects older snapshots by timestamp, and selects up/down counters independently', () => {
    const start = Date.parse('2026-12-16T16:00:00Z')
    // Case 1: small backward dip (1500 -> 1400 -> 1600) should yield net 600, not 700
    const dipped = summarizeTodayTraffic(
      [
        { timestamp: start + 60_000, net_tx_monthly: 1_000, net_rx_monthly: 1_000 },
        { timestamp: start + 120_000, net_tx_monthly: 1_500, net_rx_monthly: 1_500 },
        { timestamp: start + 180_000, net_tx_monthly: 1_400, net_rx_monthly: 1_400 },
        { timestamp: start + 240_000, net_tx_monthly: 1_600, net_rx_monthly: 1_600 },
      ],
      start,
      start + 300_000,
    )
    expect(dipped.mode).toBe('exact')
    expect(dipped.up).toBe(600)
    expect(dipped.down).toBe(600)

    // Case 2: older snapshot (t + 5m, val 1050) behind history last sample (t + 10m, val 1500) must not trigger reset
    const base = summarizeTodayTraffic(
      [
        { timestamp: start, net_tx_monthly: 1_000, net_rx_monthly: 2_000 },
        { timestamp: start + 10 * 60_000, net_tx_monthly: 1_500, net_rx_monthly: 3_000 },
      ],
      start,
      start + 15 * 60_000,
    )
    const olderSnap = withLiveTodayTraffic(base, {
      monthTx: 1_050,
      monthRx: 2_100,
      timestampMs: start + 5 * 60_000,
    })
    expect(olderSnap?.up).toBe(500)
    expect(olderSnap?.down).toBe(1_000)

    // Genuine reset with newer timestamp still counts post-reset traffic
    const newerReset = withLiveTodayTraffic(base, {
      monthTx: 250,
      monthRx: 400,
      timestampMs: start + 12 * 60_000,
    })
    expect(newerReset?.up).toBe(750)
    expect(newerReset?.down).toBe(1_400)

    // Case 3a: up uses monthly counter (1000->1200) while down uses total counter (3000->4500)
    const mixed = summarizeTodayTraffic(
      [
        { timestamp: start, net_tx_monthly: 1_000, net_rx: 3_000 },
        { timestamp: start + 5 * 60_000, net_tx_monthly: 1_200, net_rx: 4_500 },
      ],
      start,
      start + 10 * 60_000,
    )
    expect(mixed.mode).toBe('exact')
    expect(mixed.up).toBe(200)
    expect(mixed.down).toBe(1_500)
    expect(mixed.upCounterKind).toBe('monthly')
    expect(mixed.downCounterKind).toBe('total')
    const mixedLive = withLiveTodayTraffic(mixed, {
      monthTx: 1_350,
      totalRx: 4_900,
      timestampMs: start + 6 * 60_000,
    })
    expect(mixedLive?.up).toBe(350)
    expect(mixedLive?.down).toBe(1_900)

    // Case 3b: only one direction has counter data -> missing direction stays marked unavailable, not exact
    const oneSided = summarizeTodayTraffic(
      [
        { timestamp: start, net_tx_monthly: 1_000 },
        { timestamp: start + 5 * 60_000, net_tx_monthly: 1_200 },
      ],
      start,
      start + 10 * 60_000,
    )
    expect(oneSided.up).toBe(200)
    expect(oneSided.hasUp).toBe(true)
    expect(oneSided.hasDown).toBe(false)
    expect(oneSided.mode).toBe('estimated')

    // Valid zero counters still report exact 0
    const zeroStat = summarizeTodayTraffic(
      [
        { timestamp: start, net_tx_monthly: 0, net_rx_monthly: 0 },
        { timestamp: start + 5 * 60_000, net_tx_monthly: 0, net_rx_monthly: 0 },
      ],
      start,
      start + 10 * 60_000,
    )
    expect(zeroStat.mode).toBe('exact')
    expect(zeroStat.up).toBe(0)
    expect(zeroStat.down).toBe(0)
    expect(zeroStat.hasSamples).toBe(true)
  })

  it('handles exact-midnight, near-midnight, and no-anchor estimated samples cleanly', () => {
    const start = Date.parse('2026-12-16T16:00:00Z')
    // Sample exactly at midnight + 1 minute later
    const atMidnight = summarizeTodayTraffic(
      [
        { timestamp: start, net_out_speed: 2_000, net_in_speed: 4_000 },
        { timestamp: start + 60_000, net_out_speed: 4_000, net_in_speed: 6_000 },
      ],
      start,
      start + 120_000,
    )
    expect(atMidnight.up).toBe(180_000)
    expect(atMidnight.down).toBe(300_000)

    // No pre-midnight anchor and only 1 sample at 00:01 -> 0 until a second sample forms an interval
    const single = summarizeTodayTraffic(
      [{ timestamp: start + 60_000, net_out_speed: 2_000, net_in_speed: 4_000 }],
      start,
      start + 120_000,
    )
    expect(single.hasSamples).toBe(true)
    expect(single.up).toBe(0)
    expect(single.down).toBe(0)
  })
})
