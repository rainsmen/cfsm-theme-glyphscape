// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { CardPing, PingConfig } from '@/components/CardPing'
import { serverToNode } from '@/lib/cfsmAdapter'
import { mergeServerMetrics } from '@/lib/cfsmWs'
import type { Server } from '@/types/cfsm'

const baseServer: Server = {
  id: 's1',
  name: 'Tokyo',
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
  net_in_speed: 100,
  net_out_speed: 200,
  net_rx: 1000,
  net_tx: 2000,
  net_rx_monthly: 500,
  net_tx_monthly: 800,
  processes: 50,
  tcp_conn: 10,
  udp_conn: 2,
  ping_ct: 35,
  ping_cu: 48,
  ping_cm: false,
  ping_bd: false,
  loss_ct: 0,
  loss_cu: 5.5,
  loss_cm: false,
  loss_bd: false,
  ram_total: 1024,
  ram_used: 256,
  swap_total: 0,
  swap_used: 0,
  disk_total: 10240,
  disk_used: 2048,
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
  last_updated: Date.now(),
  timestamp: Date.now(),
  is_online: true,
}

describe('CardPing two-column latency and loss blocks', () => {
  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  })
  afterAll(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('renders left latency column and right loss column per probe in blocks mode', () => {
    const now = Date.now()
    const node = serverToNode({
      ...baseServer,
      ping: [{ ts: now - 60_000, ct: 34, cu: 45 }, { ts: now, ct: 35, cu: 48 }],
      loss: [{ ts: now - 60_000, ct: 0, cu: 2 }, { ts: now, ct: 0, cu: 5.5 }],
      sysConfig: { show_three_net_details: true },
    })

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => {
      root.render(
        <PingConfig.Provider value={{ show: true, probes: '', layout: 'rows', style: 'blocks', emptyMode: 'compact' }}>
          <CardPing node={node} />
        </PingConfig.Provider>,
      )
    })

    const pairs = [...host.querySelectorAll('[data-probe-pair]')]
    expect(pairs).toHaveLength(2)
    expect(pairs[0].textContent).toContain('35 ms')
    expect(pairs[0].textContent).toContain('0.0%')
    expect(pairs[1].textContent).toContain('48 ms')
    // 2-hour window average for CU: (2 + 5.5) / 2 = 3.75 -> 3.8%
    expect(pairs[1].textContent).toContain('3.8%')
    // Both latency and loss 20-slot bars render inside each pair
    expect(pairs[0].querySelectorAll('[role="img"]')).toHaveLength(2)
    act(() => root.unmount())
  })

  it('displays 2h average loss on the card header while preserving >=10% red blocks for 16% spikes', () => {
    const now = Date.now()
    const ping = Array.from({ length: 20 }, (_, i) => ({ ts: now - (19 - i) * 360_000, ct: 40 }))
    const loss = Array.from({ length: 20 }, (_, i) => ({ ts: now - (19 - i) * 360_000, ct: i === 19 ? 16 : 0 }))
    const node = serverToNode({
      ...baseServer,
      ping_ct: 40,
      loss_ct: 16,
      ping,
      loss,
      sysConfig: { show_three_net_details: true },
    })

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => {
      root.render(
        <PingConfig.Provider value={{ show: true, probes: '', layout: 'rows', style: 'blocks', emptyMode: 'compact' }}>
          <CardPing node={node} />
        </PingConfig.Provider>,
      )
    })

    const ctPair = host.querySelector('[data-probe-pair="ct"]')!
    // 1 / 20 slots at 16% -> 0.8% average over 2 hours
    expect(ctPair.textContent).toContain('0.8%')
    const lossHeader = ctPair.querySelector('[data-tip*="平均丢包"]')
    expect(lossHeader?.getAttribute('data-tip')).toContain('近 2 小时平均丢包 0.8%')
    expect(lossHeader?.getAttribute('data-tip')).toContain('实时 16.0%')
    expect(ctPair.innerHTML).toContain('bg-hot/85')
    act(() => root.unmount())
  })

  it('accumulates live WS loss samples into the right-hand blocks when window details are disabled', () => {
    const t0 = Date.now() - 10_000
    const initial: Server = {
      ...baseServer,
      ping: [],
      loss: [],
      last_updated: t0,
      timestamp: t0,
      sysConfig: { show_three_net_details: false },
    }
    const updated = mergeServerMetrics(initial, { ping_ct: 40, loss_ct: 12.5, timestamp: t0 + 5_000 })
    const node = serverToNode(updated)

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => {
      root.render(
        <PingConfig.Provider value={{ show: true, probes: '', layout: 'rows', style: 'blocks', emptyMode: 'compact' }}>
          <CardPing node={node} />
        </PingConfig.Provider>,
      )
    })

    const ctPair = host.querySelector('[data-probe-pair="ct"]')!
    expect(ctPair.textContent).toContain('40 ms')
    expect(ctPair.textContent).toContain('12.5%')
    expect(ctPair.innerHTML).toContain('bg-hot/85')
    act(() => root.unmount())
  })
})
