import { describe, expect, it } from 'vitest'

import type { Node } from './api'
import type { MappedHistory } from './cfsmAdapter'
import { addSample, isLiveRange, liveSample, withLive, type LiveSample } from './liveHistory'

const TEN_MIN = 0.167

const MB = 1024 * 1024

function node(server: Record<string, unknown>, extra: Partial<Node> = {}): Node {
  return {
    online: true,
    metrics: {
      uptime: 0, cpu: 12, load: [0, 0, 0], mem_total: 1024 * MB, mem_used: 256 * MB, swap_total: 0, swap_used: 0,
      disk_total: 0, disk_used: 10 * MB, net_rx: 1000, net_tx: 500, total_rx: 0, total_tx: 0, month_rx: 0, month_tx: 0,
      tcp: 30, udp: 4, procs: 90,
    },
    cfsmServer: { timestamp: 1_700_000_000, last_updated: 1_700_000_005_000, ...server },
    siteConfig: null,
    ...extra,
  } as unknown as Node
}

function sample(ts: number, over: Partial<LiveSample> = {}): LiveSample {
  return { ts, cpu: 10, mem_used: 1, swap_used: 2, disk_used: 3, net_rx: 100, net_tx: 50, tcp: 1, udp: 2, procs: 3, probes: [], ...over }
}

function history(rows: number[], step = 10, over: Partial<MappedHistory> = {}): MappedHistory {
  return {
    metrics: rows.map((ts) => ({ ts, cpu: 1, mem_used: 1, disk_used: 1, net_rx: 1, net_tx: 1, swap_used: 0, tcp: 0, udp: 0, procs: 0 })),
    ping: rows.map((ts) => ({ task_id: 1, ts, latency: 40 })),
    probes: { 1: 'CT' },
    loss: {},
    step,
    rows: [],
    ...over,
  }
}

describe('liveSample', () => {
  it('reads the sample time in ms, and the probes as the history does', () => {
    const s = liveSample(node({ ping_ct: 35, loss_ct: 2, ping_cu: null, ping_cm: false, loss_cm: false, ping_bd: 0 }))!
    expect(s.ts).toBe(1_700_000_000_000)
    expect(s.cpu).toBe(12)
    expect(s.probes).toEqual([
      { id: 1, name: expect.any(String), latency: 35, loss: 2 },
      { id: 2, name: expect.any(String), latency: null, loss: 100, lossInferred: true },
      { id: 4, name: 'BGP', latency: 0, loss: undefined },
    ])
  })

  it('falls back to the arrival time, and draws nothing for an offline node', () => {
    expect(liveSample(node({ timestamp: undefined }))!.ts).toBe(1_700_000_005_000)
    expect(liveSample(node({}, { online: false }))).toBeNull()
    expect(liveSample(node({}, { metrics: null }))).toBeNull()
  })
})

describe('addSample', () => {
  it('replaces a re-read push, drops an older one and keeps an hour and five minutes', () => {
    let list = addSample([], sample(1_000_000))
    list = addSample(list, sample(1_000_000, { cpu: 50 }))
    expect(list).toHaveLength(1)
    expect(list[0].cpu).toBe(50)
    expect(addSample(list, sample(999_000))).toBe(list)
    list = addSample(list, sample(1_000_000 + 64 * 60_000))
    expect(list).toHaveLength(2)
    list = addSample(list, sample(1_000_000 + 66 * 60_000))
    expect(list.map((s) => s.ts)).toEqual([1_000_000 + 64 * 60_000, 1_000_000 + 66 * 60_000])
  })

  it('starts over when the clock goes far back', () => {
    const list = addSample([sample(100 * 60_000)], sample(30 * 60_000))
    expect(list.map((s) => s.ts)).toEqual([30 * 60_000])
  })

  it('drops a replayed report, held or a report behind', () => {
    const m = 60_000
    const list = [sample(10 * m), sample(11 * m), sample(12 * m)]
    expect(addSample(list, sample(11 * m))).toBe(list)
    expect(addSample(list, sample(10 * m))).toBe(list)
    expect(addSample(list, sample(12 * m - 90_000))).toBe(list)
  })

  it('moves on from a clock set a few minutes back rather than standing still', () => {
    const m = 60_000
    // The agent ran five minutes fast, and NTP set it right.
    let list = [sample(10 * m), sample(11 * m), sample(15 * m), sample(16 * m)]
    list = addSample(list, sample(11.5 * m))
    expect(list.map((s) => s.ts / m)).toEqual([10, 11, 11.5])
    list = addSample(list, sample(12.5 * m))
    expect(list.map((s) => s.ts / m)).toEqual([10, 11, 11.5, 12.5])
  })

  it('ignores a node with nothing to draw', () => {
    const list = [sample(1)]
    expect(addSample(list, null)).toBe(list)
  })
})

describe('withLive', () => {
  it('hands back the history itself when no sample is newer', () => {
    const h = history([100, 110, 120])
    expect(withLive(h, [sample(120_000), sample(119_000)], TEN_MIN)).toBe(h)
  })

  it('draws one point per step after the last row: means of rates, last of the rest', () => {
    const h = history([100, 110, 120])
    const out = withLive(h, [
      sample(122_000, { cpu: 10, net_rx: 100, mem_used: 5 }),
      sample(126_000, { cpu: 30, net_rx: 300, mem_used: 7 }),
      sample(131_000, { cpu: 50, mem_used: 9, probes: [{ id: 1, name: 'CT', latency: null, loss: 100 }] }),
    ], TEN_MIN)
    expect(out.metrics.slice(3).map((m) => [m.ts, m.cpu, m.net_rx, m.mem_used])).toEqual([
      [126, 20, 200, 7],
      [131, 50, 100, 9],
    ])
    // A bucket's probes are its last sample's: the first bucket's had none.
    expect(out.ping.slice(3)).toEqual([{ task_id: 1, ts: 131, latency: null, loss: 100 }])
    expect(h.metrics).toHaveLength(3)
    // Only points with sampled loss count in the denominator; the timeout lost all.
    expect(out.loss).toEqual({ 1: 100 })
  })

  it('reads the loss of a probe the history never had, and of the rows kept', () => {
    const rows = Array.from({ length: 70 }, (_, i) => i * 10)
    const h = history(rows, 10, {
      ping: rows.map((ts) => ({ task_id: 1, ts, latency: 40, loss: ts < 100 ? 100 : undefined })),
      loss: { 1: 1000 / 70 },
    })
    const out = withLive(h, [sample(705_000, { probes: [
      { id: 1, name: 'CT', latency: 40, loss: 0 },
      { id: 2, name: 'CU', latency: null, loss: 100 },
    ] })], TEN_MIN)
    // The ten lossy rows before 100 s fell off the range.
    expect(out.loss?.[1]).toBe(0)
    expect(out.loss?.[2]).toBe(100)
  })

  it('cuts the range to the last hours and a step before', () => {
    const rows = Array.from({ length: 121 }, (_, i) => i * 10)
    const out = withLive(history(rows), [sample(1_205_000)], TEN_MIN)
    const from = 1205 - TEN_MIN * 3600 - 10
    expect(out.metrics[0].ts).toBeGreaterThanOrEqual(from)
    expect(out.metrics[0].ts - 10).toBeLessThan(from)
    expect(out.ping[0].ts).toBe(out.metrics[0].ts)
    expect(out.metrics[out.metrics.length - 1].ts).toBe(1205)
  })

  it('adds no swap or counts to a history without them, and names a new probe', () => {
    const h = history([100], 10, {
      metrics: [{ ts: 100, cpu: 1, mem_used: 1, disk_used: 1, net_rx: 1, net_tx: 1 }],
      probes: {},
      ping: [],
    })
    const out = withLive(h, [sample(105_000, { probes: [{ id: 3, name: 'CM', latency: 0, loss: 0 }] })], TEN_MIN)
    const last = out.metrics[out.metrics.length - 1]
    expect(last).not.toHaveProperty('swap_used')
    expect(last).not.toHaveProperty('tcp')
    expect(out.probes).toEqual({ 3: 'CM' })
    expect(out.ping).toEqual([{ task_id: 3, ts: 105, latency: 0, loss: 0 }])
  })

  it('carries the hour range on and cuts it to the hour', () => {
    const rows = Array.from({ length: 80 }, (_, i) => i * 75)
    const last = rows[rows.length - 1]
    const out = withLive(history(rows, 75), [sample((last + 40) * 1000), sample((last + 80) * 1000)], 1)
    expect(out.metrics.slice(-2).map((m) => m.ts)).toEqual([last + 40, last + 80])
    expect(out.metrics[0].ts).toBeGreaterThanOrEqual(last + 80 - 3600 - 75)
  })

  it('moves the ranges up to an hour, and leaves longer ones as read', () => {
    expect([0.167, 0.5, 1].every(isLiveRange)).toBe(true)
    expect([6, 12, 24, 48, 96, 168].some(isLiveRange)).toBe(false)
  })

  it('joins a hole the hub cache left before the page was listening', () => {
    const h = history([0, 75, 150], 75)
    // History cached 100 s before the page opened; the first sample is the page's first.
    expect(withLive(h, [sample(250_000), sample(260_000)], 1).joined).toEqual([150, 260])
    // A hole no longer than a step needs no joining.
    expect(withLive(h, [sample(200_000)], 1).joined).toBeUndefined()
  })

  it('leaves a gap the page heard, or one longer than the cache', () => {
    const h = history([0, 75, 150], 75)
    // Listening since before the last row, then silence: the node went quiet.
    expect(withLive(h, [sample(140_000), sample(400_000)], 1).joined).toBeUndefined()
    // Ten minutes is no cache: the node came back as the page opened.
    expect(withLive(h, [sample(750_000)], 1).joined).toBeUndefined()
  })

  it('never puts two points at one second', () => {
    const out = withLive(history([100], 10), [sample(110_000), sample(110_600), sample(120_000), sample(120_400)], TEN_MIN)
    const ts = out.metrics.map((m) => m.ts)
    expect(ts).toEqual([100, 110, 120])
  })

  it('starts the chart from the samples when the history is empty', () => {
    const out = withLive(history([], 60, { step: undefined }), [sample(1_000_000), sample(1_030_000), sample(1_061_000)], TEN_MIN)
    expect(out.metrics.map((m) => m.ts)).toEqual([1000, 1030, 1061])
    expect(out.metrics[0]).toHaveProperty('tcp')
  })
})
