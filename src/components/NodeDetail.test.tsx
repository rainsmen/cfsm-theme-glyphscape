// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { serverToNode } from '@/lib/cfsmAdapter'
import type { HistoryMetricRow, Server } from '@/types/cfsm'
import type { Node } from '@/lib/api'

const makeServer = (id = 'n1', over: Partial<Server> = {}): Server => ({
  id,
  name: `Node ${id}`,
  server_group: '',
  tags: '',
  price: '',
  billing_cycle: '',
  auto_renewal: '0',
  currency: '',
  expire_date: '',
  traffic_limit: '1TB',
  traffic_calc_type: 'both',
  reset_day: 9,
  is_hidden: '0',
  sort_order: 0,
  cpu: 20,
  load_avg: '0.1 0.1 0.1',
  net_in_speed: 1000,
  net_out_speed: 2000,
  net_rx: 10_000,
  net_tx: 20_000,
  net_rx_monthly: 5_000,
  net_tx_monthly: 8_000,
  processes: 30,
  tcp_conn: 10,
  udp_conn: 2,
  ping_ct: 20,
  ping_cu: 40,
  ping_cm: false,
  ping_bd: false,
  loss_ct: 10,
  loss_cu: false,
  loss_cm: false,
  loss_bd: false,
  ram_total: 2048,
  ram_used: 512,
  swap_total: 0,
  swap_used: 0,
  disk_total: 20480,
  disk_used: 4096,
  cpu_cores: 2,
  cpu_info: 'x86_64',
  gpu_info: '[]',
  arch: 'x86_64',
  os: 'Debian 12',
  kernel_version: '6.1',
  region: 'JP',
  ip_v4: '1',
  ip_v6: '0',
  boot_time: String(Math.floor(Date.now() / 1000) - 3600),
  last_updated: Date.now(),
  timestamp: Date.now(),
  is_online: true,
  ...over,
})

describe('NodeDetail scroll stability, history TTL cache, and solid latency / broken missing loss', () => {
  let NodeDetail: typeof import('./NodeDetail').NodeDetail
  let scrollIntoViewSpy: ReturnType<typeof vi.fn>
  const fetchServerHistoryMock = vi.fn<
    (id: string, hours: number, baseUrl: string, turnstileEnabled: boolean) => Promise<{ status: number; data?: HistoryMetricRow[]; error?: string }>
  >()

  beforeAll(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private cb: ResizeObserverCallback
        constructor(cb: ResizeObserverCallback) {
          this.cb = cb
        }
        observe(el: Element) {
          Object.defineProperty(el, 'clientWidth', { configurable: true, value: 800 })
          Object.defineProperty(el, 'clientHeight', { configurable: true, value: 300 })
          this.cb([{ target: el } as ResizeObserverEntry], this)
        }
        unobserve() {}
        disconnect() {}
      },
    )
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0)
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})
    vi.doMock('@/lib/cfsmApi', async (importOriginal) => {
      const orig = await importOriginal<typeof import('@/lib/cfsmApi')>()
      return {
        ...orig,
        fetchServerHistory: fetchServerHistoryMock,
      }
    })
    ;({ NodeDetail } = await import('./NodeDetail'))
  })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-17T12:00:00Z'))
    scrollIntoViewSpy = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoViewSpy as unknown as typeof Element.prototype.scrollIntoView
    fetchServerHistoryMock.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  afterAll(() => {
    vi.doUnmock('@/lib/cfsmApi')
    vi.unstubAllGlobals()
  })

  const renderDetail = (
    root: ReturnType<typeof createRoot>,
    node: Node,
    tab: 'resources' | 'latency' = 'resources',
    onTab = () => {},
  ) =>
    root.render(
      <NodeDetail
        node={node}
        allowLongHistory
        price={false}
        rates={{ cny: { CNY: 1, USD: 7 }, date: '', live: false }}
        primary="CNY"
        turnstileEnabled={false}
        onUnauthorized={() => {}}
        onForbidden={() => {}}
        tab={tab}
        onTab={onTab}
      />,
    )

  it('scrolls to latency chart once on tab=latency without re-scrolling on live updates, and scrolls again on click', async () => {
    const now = Date.now()
    fetchServerHistoryMock.mockResolvedValue({
      status: 200,
      data: [
        { timestamp: now - 180_000, cpu: 10, ram_used: 500, disk_used: 1000, net_in_speed: 100, net_out_speed: 200, ping_ct: 20, loss_ct: 10, ping_cu: 40, loss_cu: 0 },
        { timestamp: now - 120_000, cpu: 12, ram_used: 505, disk_used: 1000, net_in_speed: 120, net_out_speed: 220, ping_ct: 22, loss_ct: false, ping_cu: null, loss_cu: false },
        { timestamp: now - 60_000, cpu: 15, ram_used: 510, disk_used: 1000, net_in_speed: 150, net_out_speed: 250, ping_ct: 21, loss_ct: false, ping_cu: 42, loss_cu: 0 },
      ],
    })

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const node1 = serverToNode(makeServer('n1', { timestamp: now, last_updated: now }))

    await act(async () => {
      renderDetail(root, node1, 'latency')
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1)

    // Subsequent live WS update pushes new node object -> must NOT re-trigger scrollIntoView
    const t2 = now + 5_000
    const node2 = serverToNode(makeServer('n1', { cpu: 30, ping_ct: 25, timestamp: t2, last_updated: t2 }))
    await act(async () => {
      renderDetail(root, node2, 'latency')
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1)

    // Explicit click on latency summary still scrolls
    const pingRowBtn = host.querySelector('[data-tip="查看网络延迟图表"]') as HTMLElement | null
    expect(pingRowBtn).toBeTruthy()
    await act(async () => {
      pingRowBtn?.click()
    })
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(2)

    // Verify solid latency lines (no dashed lines) + grouped loss bars rendered behind lines
    const latencySvg = [...host.querySelectorAll('svg.plot')].find((svg) => svg.getAttribute('aria-label') === '延迟与丢包')
    expect(latencySvg).toBeTruthy()
    const bars = [...(latencySvg?.querySelectorAll('[data-series-kind="bar"]') ?? [])]
    expect(bars.map((b) => b.getAttribute('data-series-key'))).toEqual(['l1', 'l2'])
    const clipGroup = bars[0]?.parentElement
    const clipChildren = [...(clipGroup?.children ?? [])]
    const lastBarIndex = Math.max(...bars.map((b) => clipChildren.indexOf(b)))
    const lineGroups = clipChildren.filter((el) => !el.getAttribute('data-series-kind'))
    expect(lineGroups.length).toBeGreaterThanOrEqual(2)
    expect(lastBarIndex).toBeLessThan(clipChildren.indexOf(lineGroups[0]))

    const linePaths = lineGroups.flatMap((g) => [...g.querySelectorAll('path[stroke]')])
    expect(linePaths.length).toBeGreaterThanOrEqual(2)
    expect(linePaths.every((p) => !p.getAttribute('stroke-dasharray'))).toBe(true)

    // Timeout on CU infers 100% loss so right axis scales to 100 %
    const axisTexts = [...(latencySvg?.querySelectorAll('text') ?? [])].map((t) => t.textContent)
    expect(axisTexts.some((t) => /100\s*%/.test(t ?? ''))).toBe(true)

    // Legend shows CT avg loss 10% (missing loss_ct on later points did NOT dilute average)
    expect(host.textContent).toMatch(/丢 10\s*%/)

    // Toggling the loss bar switch hides bars & right axis, and restores them on second click
    const lossSwitch = [...host.querySelectorAll('button[role="switch"]')].find((b) => b.textContent?.includes('丢包柱状'))
    expect(lossSwitch).toBeTruthy()
    await act(async () => {
      lossSwitch?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(latencySvg?.querySelectorAll('[data-series-kind="bar"]')).toHaveLength(0)
    expect([...(latencySvg?.querySelectorAll('text') ?? [])].some((t) => /%/.test(t.textContent ?? ''))).toBe(false)

    await act(async () => {
      lossSwitch?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(latencySvg?.querySelectorAll('[data-series-kind="bar"]').length).toBe(2)

    act(() => root.unmount())
    host.remove()
  })

  it('reuses long-range history within TTL, refetches after TTL expiry, never caches failures, and ignores late old-node responses', async () => {
    const now = Date.now()
    let fail6h = false
    let resolveOldNode: ((res: { status: number; data: HistoryMetricRow[] }) => void) | null = null

    fetchServerHistoryMock.mockImplementation((id, hours) => {
      if (id === 'old-node' && hours === 0.167) {
        return new Promise((resolve) => {
          resolveOldNode = resolve
        })
      }
      if (hours === 6 && fail6h) {
        return Promise.resolve({ status: 500, error: 'Server Error' })
      }
      if (id === 'new-node') {
        return Promise.resolve({
          status: 200,
          data: [
            { timestamp: now - 60_000, cpu: 88, ram_used: 500, disk_used: 1000, net_in_speed: 100, net_out_speed: 200, ping_cu: 40 },
          ],
        })
      }
      return Promise.resolve({
        status: 200,
        data: [
          { timestamp: now - 60_000, cpu: 20, ram_used: 500, disk_used: 1000, net_in_speed: 100, net_out_speed: 200 },
        ],
      })
    })

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const node1 = serverToNode(makeServer('n1', { timestamp: now, last_updated: now }))

    await act(async () => {
      renderDetail(root, node1)
      await Promise.resolve()
      await Promise.resolve()
    })

    const btn = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)!

    // 6h -> 12h -> 6h within TTL: 6h called once
    await act(async () => {
      btn('6 小时').click()
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      btn('12 小时').click()
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      btn('6 小时').click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(fetchServerHistoryMock.mock.calls.filter(([, h]) => h === 6)).toHaveLength(1)

    // Advance past 3 min TTL -> switching 12h -> 6h triggers a fresh 6h request (and failures are not cached)
    await act(async () => {
      vi.advanceTimersByTime(3 * 60_000 + 1_000)
      btn('12 小时').click()
      await Promise.resolve()
      await Promise.resolve()
    })
    fail6h = true
    await act(async () => {
      btn('6 小时').click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(fetchServerHistoryMock.mock.calls.filter(([, h]) => h === 6)).toHaveLength(2)
    expect(host.textContent).toContain('读取历史数据失败')

    // Switch away and back after failure -> retries 6h instead of caching failure
    fail6h = false
    await act(async () => {
      btn('12 小时').click()
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      btn('6 小时').click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(fetchServerHistoryMock.mock.calls.filter(([, h]) => h === 6)).toHaveLength(3)
    expect(host.textContent).not.toContain('读取历史数据失败')

    // Late response for old node must not overwrite new node
    await act(async () => {
      btn('10 分钟').click()
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(50)
    })
    const oldNode = serverToNode(makeServer('old-node', { ping_ct: false, loss_ct: false, ping_cu: false, loss_cu: false, timestamp: now, last_updated: now }))
    const newNode = serverToNode(makeServer('new-node', { cpu_info: 'New EPYC', ping_ct: false, loss_ct: false, ping_cu: 40, loss_cu: 0, timestamp: now, last_updated: now }))
    await act(async () => {
      renderDetail(root, oldNode)
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(50)
    })
    await act(async () => {
      renderDetail(root, newNode)
      await Promise.resolve()
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(50)
    })
    await act(async () => {
      resolveOldNode?.({
        status: 200,
        data: [{ timestamp: now - 60_000, cpu: 11, ram_used: 500, disk_used: 1000, net_in_speed: 100, net_out_speed: 200, ping_ct: 20 }],
      })
      await Promise.resolve()
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(host.textContent).toContain('New EPYC')
    expect(host.textContent).toContain('联通')
    expect(host.textContent).not.toContain('电信')

    act(() => root.unmount())
    host.remove()
  })
})
