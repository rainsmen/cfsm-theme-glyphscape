import { describe, expect, it } from 'vitest'

import { beijingDayStartMs } from './format'
import { getTodayTrafficHours, summarizeTodayTraffic } from './todayTraffic'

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
      // At 00:01: 1 MB/s up, 2 MB/s down -> span 120s * current rate = 120 MB up, 240 MB down
      { timestamp: start + 60_000, net_out_speed: 1_000_000, net_in_speed: 2_000_000 },
      // At 00:02: 3 MB/s up, 4 MB/s down -> trapezoid avg (2 MB/s up, 3 MB/s down) * 60s = 120 MB up, 180 MB down
      { timestamp: start + 120_000, net_out_speed: 3_000_000, net_in_speed: 4_000_000 },
    ]
    const stat = summarizeTodayTraffic(rows, start, start + 180_000)
    expect(stat.hasSamples).toBe(true)
    expect(stat.sampleCount).toBe(2)
    expect(stat.up).toBe(240_000_000)
    expect(stat.down).toBe(420_000_000)
  })

  it('caps offline sample gaps at 10 minutes and handles second-precision timestamps', () => {
    const startSec = Math.floor(start / 1000)
    const rows = [
      { timestamp: startSec + 60, net_out_speed: 1_000, net_in_speed: 2_000 },
      // 1 hour gap later -> capped to 600s
      { timestamp: startSec + 3660, net_out_speed: 1_000, net_in_speed: 2_000 },
    ]
    const stat = summarizeTodayTraffic(rows, start, start + 4000_000)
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
    expect(stat.up).toBe(510_000)
    expect(stat.down).toBe(240_000)
  })
})
