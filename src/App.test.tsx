// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { resetSiteConfigCache } from '@/lib/cfsmApi'
import { resetApiBasesCache } from '@/lib/cfsmConfig'
import { resetTodayTrafficStoreForTest } from '@/lib/todayTraffic'

const makeConfig = (title = 'Test Monitor') => ({
  version: '1.0.0',
  is_public: true,
  authorization: false,
  turnstile_enabled: false,
  turnstile_site_key: '',
  site_title: title,
  default_language: 'zh',
  theme_options: {
    pond: false,
    show_globe: false,
    show_daily_traffic: false,
  },
  verified: true,
  turnstile_verified: null,
  frontend_ws_timeout_minutes: 0,
  long_history_points: 120,
})

const makeServer = (id: string, name: string, now = Date.now()) => ({
  id,
  name,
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
  cpu: 12,
  load_avg: '0.1 0.1 0.1',
  net_in_speed: 1024,
  net_out_speed: 2048,
  net_rx: 10_000,
  net_tx: 20_000,
  net_rx_monthly: 100_000,
  net_tx_monthly: 200_000,
  processes: 40,
  tcp_conn: 12,
  udp_conn: 2,
  ping_ct: 35,
  ping_cu: false,
  ping_cm: false,
  ping_bd: false,
  loss_ct: 0,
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
  gpu_info: '',
  arch: 'x86_64',
  os: 'Debian 12',
  kernel_version: '6.1',
  region: 'JP',
  ip_v4: '1',
  ip_v6: '0',
  boot_time: String(Math.floor(now / 1000) - 3600),
  last_updated: now,
  timestamp: now,
  is_online: true,
})

describe('App mount, error handling, routing and multi-site resilience', () => {
  let App: typeof import('@/App').default

  beforeAll(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    vi.stubGlobal(
      'WebSocket',
      class {
        static OPEN = 1
        readyState = 0
        addEventListener() {}
        removeEventListener() {}
        send() {}
        close() {}
      },
    )
    ;({ default: App } = await import('@/App'))
  }, 15000)

  afterEach(() => {
    document.body.innerHTML = ''
    document.querySelector('meta[name="apiBase"]')?.remove()
    location.hash = ''
    resetSiteConfigCache()
    resetApiBasesCache()
    resetTodayTrafficStoreForTest()
    vi.restoreAllMocks()
  })

  afterAll(() => {
    vi.unstubAllGlobals()
  })

  const flush = async (ms = 20) => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, ms))
    })
  }

  it('transitions from loading state to rendered node cards without React hook errors', async () => {
    const now = Date.now()
    const siteConfig = {
      ...makeConfig(),
      theme_options: { pond: false, show_globe: false },
    }
    const serversPayload = {
      servers: [makeServer('n1', 'Tokyo-1', now)],
      stats: { total: 1, online: 1, offline: 0, globalSpeedIn: 1024, globalSpeedOut: 2048, globalNetTx: 20000, globalNetRx: 10000 },
    }
    const historyPayload = [
      { timestamp: now - 60_000, net_in_speed: 1000, net_out_speed: 2000 },
      { timestamp: now, net_in_speed: 1000, net_out_speed: 2000 },
    ]

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/api/config')) return new Response(JSON.stringify(siteConfig), { status: 200 })
        if (url.includes('/api/servers')) return new Response(JSON.stringify(serversPayload), { status: 200 })
        if (url.includes('/api/history/all')) return new Response(JSON.stringify(historyPayload), { status: 200 })
        return new Response('{}', { status: 200 })
      }),
    )

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    await act(async () => {
      root.render(<App />)
    })
    await flush(30)

    expect(host.textContent).toContain('Tokyo-1')
    expect(host.textContent).toContain('本周期出站')
    expect(host.textContent).toContain('当日出站')
    expect(host.textContent).toContain('丢包')
    act(() => root.unmount())
  })

  it('distinguishes HTTP 200 HTML error response from a genuine empty servers array', async () => {
    const cfg = makeConfig()
    let mode: 'html' | 'empty' = 'html'

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/api/config')) return new Response(JSON.stringify(cfg), { status: 200 })
        if (url.includes('/api/servers')) {
          return mode === 'html'
            ? new Response('<html><body>Bad Gateway</body></html>', { status: 200 })
            : new Response(JSON.stringify({ servers: [], stats: {} }), { status: 200 })
        }
        return new Response('{}', { status: 200 })
      }),
    )

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    await act(async () => {
      root.render(<App />)
    })
    await flush(30)

    expect(host.textContent).toContain('加载节点列表失败')
    expect(host.textContent).toContain('响应格式异常')
    expect(host.textContent).not.toContain('还没有节点')

    mode = 'empty'
    const retryBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === '重试')!
    await act(async () => {
      retryBtn.click()
    })
    await flush(30)

    expect(host.textContent).toContain('还没有节点')
    act(() => root.unmount())
  })

  it('shows per-site failure banner, allows single-site retry, and keeps stale nodes out of live totals', async () => {
    const meta = document.createElement('meta')
    meta.name = 'apiBase'
    meta.content = 'https://a.example.com,https://b.example.com'
    document.head.append(meta)
    resetApiBasesCache()

    const cfg = makeConfig()
    let bState: 'fail' | 'ok' = 'fail'
    const now = Date.now()

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/api/config')) return new Response(JSON.stringify(cfg), { status: 200 })
        if (url.startsWith('https://a.example.com/api/servers')) {
          return new Response(JSON.stringify({ servers: [makeServer('a1', 'SiteA-1', now)] }), { status: 200 })
        }
        if (url.startsWith('https://b.example.com/api/servers')) {
          if (bState === 'fail') return new Response('Service Unavailable', { status: 503 })
          return new Response(JSON.stringify({ servers: [makeServer('b1', 'SiteB-1', now)] }), { status: 200 })
        }
        return new Response('{}', { status: 200 })
      }),
    )

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    await act(async () => {
      root.render(<App />)
    })
    await flush(30)

    expect(host.textContent).toContain('已获取 1/2 个站点')
    expect(host.textContent).toContain('b.example.com')
    expect(host.textContent).toContain('SiteA-1')
    expect(host.textContent).toContain('1 / 1 台在线')

    bState = 'ok'
    const retrySiteBtn = [...host.querySelectorAll('[role="status"] button')].find((b) => b.textContent === '重试') as HTMLButtonElement
    await act(async () => {
      retrySiteBtn.click()
    })
    await flush(30)

    expect(host.textContent).not.toContain('已获取 1/2 个站点')
    expect(host.textContent).toContain('SiteB-1')
    expect(host.textContent).toContain('2 / 2 台在线')

    // Now simulate B failing on visibility reload: B stays visible with 已过期, excluded from live 1/1 online
    bState = 'fail'
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await flush(30)

    expect(host.textContent).toContain('SiteB-1')
    expect(host.textContent).toContain('已过期')
    expect(host.textContent).toContain('保留上次数据，已移出实时汇总')
    expect(host.textContent).toContain('1 / 1 台在线')

    act(() => root.unmount())
  })

  it('guards malformed percent-encoded URLs, supports Chinese/special IDs, and fetches /api/server on direct cold-start link', async () => {
    const cfg = makeConfig()
    const now = Date.now()
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/config')) return new Response(JSON.stringify(cfg), { status: 200 })
      if (url.includes('/api/servers')) {
        return new Response(JSON.stringify({ servers: [makeServer('节点-1', '测试节点', now)] }), { status: 200 })
      }
      if (url.includes('/api/server?id=')) {
        return new Response(JSON.stringify(makeServer('节点-1', '测试节点', now)), { status: 200 })
      }
      if (url.includes('/api/history/all')) return new Response(JSON.stringify([]), { status: 200 })
      return new Response('{}', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    // Issue 10: malformed hash URL renders 链接无效 without crashing
    location.hash = '#/server/%'
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    await act(async () => {
      root.render(<App />)
    })
    await flush(30)

    expect(host.textContent).toContain('链接无效')
    expect(host.textContent).toContain('返回全部节点')

    const backBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('返回全部节点'))!
    await act(async () => {
      backBtn.click()
    })
    await flush(30)

    expect(host.textContent).toContain('测试节点')
    act(() => root.unmount())

    // Issue 09 part 1 + Issue 10 Chinese encoded ID on cold start -> invokes /api/server once
    fetchMock.mockClear()
    resetSiteConfigCache()
    location.hash = `#/server/${encodeURIComponent('节点-1')}`
    const root2 = createRoot(host)
    await act(async () => {
      root2.render(<App />)
    })
    await flush(40)

    expect(host.textContent).toContain('测试节点')
    const detailCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/server?id='))
    expect(detailCalls).toHaveLength(1)
    expect(String(detailCalls[0][0])).toContain(encodeURIComponent('节点-1'))

    act(() => root2.unmount())
  })
})
