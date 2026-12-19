// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CfsmWsManager, mergeServerMetrics, type WsManagerCallbacks } from './cfsmWs'
import type { Server } from '@/types/cfsm'

class FakeSocket {
  static all: FakeSocket[] = []
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((ev: { data: string }) => void) | null = null
  onclose: ((ev: { code: number }) => void) | null = null
  onerror: (() => void) | null = null
  sent: string[] = []
  constructor(public url: string) {
    FakeSocket.all.push(this)
  }
  send(data: string) {
    this.sent.push(data)
  }
  close() {
    this.readyState = 3
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  drop(code = 1006) {
    this.readyState = 3
    this.onclose?.({ code })
  }
}

const latest = () => FakeSocket.all[FakeSocket.all.length - 1]
const target = { baseUrl: '', scope: 'all' as const, ids: ['a'] }

function manager(extra: Partial<WsManagerCallbacks> = {}) {
  const status: boolean[] = []
  const ticks = vi.fn()
  const reconnected = vi.fn()
  const m = new CfsmWsManager({
    onBatchFlush: () => {},
    onTimeoutReached: () => {},
    onVisibilityRestored: () => {},
    onStatusChange: (down) => status.push(down),
    onLiveTick: ticks,
    onReconnected: reconnected,
    ...extra,
  })
  return { m, status, ticks, reconnected }
}

describe('CfsmWsManager liveness', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    FakeSocket.all = []
    vi.stubGlobal('WebSocket', FakeSocket)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('reports down until the socket opens, and again when it drops', () => {
    const { m, status } = manager()
    m.start([target])
    expect(status).toEqual([true])
    latest().open()
    expect(status).toEqual([true, false])
    latest().drop()
    expect(status).toEqual([true, false, true])
    m.stop()
    expect(status.at(-1)).toBe(false)
  })

  it('ticks only while a socket is open', () => {
    const { m, ticks } = manager()
    m.start([target])
    vi.advanceTimersByTime(3000)
    expect(ticks).not.toHaveBeenCalled()
    latest().open()
    vi.advanceTimersByTime(3000)
    expect(ticks).toHaveBeenCalledTimes(3)
    latest().drop()
    vi.advanceTimersByTime(500)
    expect(ticks).toHaveBeenCalledTimes(3)
    m.stop()
  })

  it('keeps retrying slowly once the fast attempts run out', () => {
    const { m } = manager()
    m.start([target])
    for (let i = 0; i < 10; i++) {
      latest().drop()
      vi.advanceTimersByTime(30_000)
    }
    const before = FakeSocket.all.length
    latest().drop()
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.all.length).toBe(before)
    vi.advanceTimersByTime(5 * 60_000)
    expect(FakeSocket.all.length).toBe(before + 1)
    m.stop()
  })

  it('retries at once when the browser comes back online, without doubling an open socket', () => {
    const { m } = manager()
    m.start([target])
    latest().drop()
    const before = FakeSocket.all.length
    window.dispatchEvent(new Event('online'))
    expect(FakeSocket.all.length).toBe(before + 1)
    window.dispatchEvent(new Event('online'))
    expect(FakeSocket.all.length).toBe(before + 1)
    m.stop()
  })

  it('asks for a fresh snapshot only after a gap, not a blip', () => {
    const { m, reconnected } = manager()
    m.start([target])
    latest().open()
    latest().drop()
    vi.advanceTimersByTime(1000)
    latest().open()
    expect(reconnected).not.toHaveBeenCalled()
    latest().drop()
    vi.advanceTimersByTime(15_000)
    latest().open()
    expect(reconnected).toHaveBeenCalledTimes(1)
    m.stop()
  })

  it('ignores the close of a socket a retry already replaced', () => {
    const { m, status, reconnected } = manager()
    m.start([target])
    const old = latest()
    old.open()
    old.readyState = 2 // closing
    m.reconnectNow()
    const fresh = latest()
    expect(fresh).not.toBe(old)
    fresh.open()
    old.drop()
    expect(status.at(-1)).toBe(false)
    // Had the stale close been counted, this later blip would be measured from it
    // and read as a long gap.
    vi.advanceTimersByTime(60_000)
    fresh.drop()
    vi.advanceTimersByTime(1000)
    latest().open()
    expect(reconnected).not.toHaveBeenCalled()
    m.stop()
  })

  it('pings only a quiet socket, with the frame the hub answers by itself', () => {
    const { m } = manager()
    m.start([target])
    const ws = latest()
    ws.open()
    // A push every 10 s: never quiet long enough for a ping.
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(10_000)
      ws.onmessage?.({ data: JSON.stringify({ type: 'batchUpdate', updates: [] }) })
    }
    expect(ws.sent.filter((d) => d.includes('ping'))).toEqual([])
    vi.advanceTimersByTime(30_000)
    expect(ws.sent.filter((d) => d.includes('ping'))).toEqual(['{"type":"ping"}'])
    m.stop()
  })

  it('takes a socket silent through two pings for dead, and retries', () => {
    const { m, status } = manager()
    m.start([target])
    const ws = latest()
    ws.open()
    vi.advanceTimersByTime(74_000)
    expect(status.at(-1)).toBe(false)
    expect(latest()).toBe(ws)
    vi.advanceTimersByTime(1_000)
    // Still OPEN as far as the browser knows, but replaced and reported down.
    expect(status.at(-1)).toBe(true)
    vi.advanceTimersByTime(1_000)
    expect(latest()).not.toBe(ws)
    m.stop()
  })

  it('reloads the snapshot when the replaced socket reopens, counting the gap from its silence', () => {
    const { m, reconnected } = manager()
    m.start([target])
    latest().open()
    vi.advanceTimersByTime(76_000)
    vi.advanceTimersByTime(1_000)
    latest().open()
    expect(reconnected).toHaveBeenCalledTimes(1)
    m.stop()
  })

  it('keeps a quiet socket that answers its ping', () => {
    const { m, status } = manager()
    m.start([target])
    const ws = latest()
    ws.open()
    vi.advanceTimersByTime(31_000)
    ws.onmessage?.({ data: JSON.stringify({ type: 'pong' }) })
    vi.advanceTimersByTime(60_000)
    expect(status.at(-1)).toBe(false)
    expect(latest()).toBe(ws)
    m.stop()
  })

  it('ticks for the sites whose socket is open, while another is down', () => {
    const { m, ticks } = manager()
    m.start([target, { baseUrl: 'https://b.example', scope: 'all', ids: ['b'] }])
    const [a, b] = FakeSocket.all
    a.open()
    b.drop()
    vi.advanceTimersByTime(1000)
    const live = ticks.mock.calls.at(-1)![0] as (base: string, id: string) => boolean
    expect(live('', 'a')).toBe(true)
    expect(live('https://b.example', 'b')).toBe(false)
    m.stop()
  })

  it('on a node page, ticks only for the node it subscribes to', () => {
    const { m, ticks } = manager()
    m.start([{ baseUrl: '', scope: 'single', ids: ['a'], serverId: 'a' }])
    latest().open()
    vi.advanceTimersByTime(1000)
    const live = ticks.mock.calls.at(-1)![0] as (base: string, id: string) => boolean
    expect(live('', 'a')).toBe(true)
    expect(live('', 'b')).toBe(false)
    m.stop()
  })

  it('does not retry a socket refused by policy until asked', () => {
    const { m } = manager()
    m.start([target])
    latest().drop(1008)
    const before = FakeSocket.all.length
    vi.advanceTimersByTime(10 * 60_000)
    expect(FakeSocket.all.length).toBe(before)
    m.reconnectNow()
    expect(FakeSocket.all.length).toBe(before + 1)
    m.stop()
  })
})

describe('mergeServerMetrics 2h latency/loss bucket alignment', () => {
  const baseTs = 1_766_100_000_000
  const makeServer = (): Server => {
    const ping = Array.from({ length: 20 }, (_, i) => ({
      ts: baseTs + i * 360_000,
      ct: 30 + i,
      cu: 40,
      cm: false as const,
      bd: false as const,
    }))
    const loss = Array.from({ length: 20 }, (_, i) => ({
      ts: baseTs + i * 360_000,
      ct: 0,
      cu: 0,
      cm: false as const,
      bd: false as const,
    }))
    return {
      id: 's1',
      name: 'Node 1',
      server_group: '',
      tags: '',
      price: '',
      billing_cycle: '',
      auto_renewal: '0',
      currency: '',
      expire_date: '',
      traffic_limit: '1TB',
      traffic_calc_type: 'both',
      reset_day: 1,
      is_hidden: '0',
      sort_order: 0,
      cpu: 10,
      load_avg: '0.1 0.1 0.1',
      net_in_speed: 0,
      net_out_speed: 0,
      net_rx: 0,
      net_tx: 0,
      net_rx_monthly: 0,
      net_tx_monthly: 0,
      processes: 10,
      tcp_conn: 1,
      udp_conn: 1,
      ping_ct: 49,
      ping_cu: 40,
      ping_cm: false,
      ping_bd: false,
      loss_ct: 0,
      loss_cu: 0,
      loss_cm: false,
      loss_bd: false,
      ping,
      loss,
      ram_total: 1024,
      ram_used: 256,
      swap_total: 0,
      swap_used: 0,
      disk_total: 10240,
      disk_used: 1024,
      cpu_cores: 1,
      cpu_info: 'x86_64',
      gpu_info: '',
      arch: 'x86_64',
      os: 'Debian 12',
      kernel_version: '6.1',
      region: 'JP',
      ip_v4: '1',
      ip_v6: '0',
      boot_time: '0',
      last_updated: baseTs + 19 * 360_000,
      timestamp: baseTs + 19 * 360_000,
      is_online: true,
      sysConfig: { show_three_net_details: true, latency_window: { points: 20, hours: 2 } },
    }
  }

  it('updates the last bucket in place within the 6-minute window without shifting earlier buckets', () => {
    const server = makeServer()
    const lastBucketTs = baseTs + 19 * 360_000
    const next = mergeServerMetrics(server, {
      ping_ct: 88,
      loss_ct: 16,
      timestamp: lastBucketTs + 60_000,
    })

    expect(next.ping).toHaveLength(20)
    expect(next.loss).toHaveLength(20)
    expect(next.ping?.[0].ts).toBe(baseTs)
    expect(next.ping?.[19]).toMatchObject({ ts: lastBucketTs, ct: 88 })
    expect(next.loss?.[19]).toMatchObject({ ts: lastBucketTs, ct: 16 })
  })

  it('appends a new bucket once the 6-minute interval elapses', () => {
    const server = makeServer()
    const nextBucketTs = baseTs + 20 * 360_000
    const next = mergeServerMetrics(server, {
      ping_ct: 55,
      loss_ct: 0,
      timestamp: nextBucketTs,
    })

    expect(next.ping).toHaveLength(21)
    expect(next.loss).toHaveLength(21)
    expect(next.ping?.[20]).toMatchObject({ ts: nextBucketTs, ct: 55 })
    expect(next.loss?.[20]).toMatchObject({ ts: nextBucketTs, ct: 0 })
  })
})
