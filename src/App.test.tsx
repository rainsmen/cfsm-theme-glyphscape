// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

describe('App mount and config transition', () => {
  beforeAll(() => {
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
  })

  afterAll(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('transitions from loading state to rendered node cards without React hook errors', async () => {
    const now = Date.now()
    const siteConfig = {
      version: '1.0.0',
      is_public: true,
      authorization: false,
      turnstile_enabled: false,
      turnstile_site_key: '',
      site_title: 'Test Monitor',
      default_language: 'zh',
      theme_options: {
        pond: false,
        show_globe: false,
      },
      verified: true,
      turnstile_verified: null,
      frontend_ws_timeout_minutes: 0,
      long_history_points: 120,
    }
    const serversPayload = {
      servers: [
        {
          id: 'n1',
          name: 'Tokyo-1',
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
        },
      ],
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
        if (url.includes('/api/config')) {
          return new Response(JSON.stringify(siteConfig), { status: 200 })
        }
        if (url.includes('/api/servers')) {
          return new Response(JSON.stringify(serversPayload), { status: 200 })
        }
        if (url.includes('/api/history/all')) {
          return new Response(JSON.stringify(historyPayload), { status: 200 })
        }
        return new Response('{}', { status: 200 })
      }),
    )

    const { default: App } = await import('@/App')
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    await act(async () => {
      root.render(<App />)
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30))
    })

    expect(host.textContent).toContain('Tokyo-1')
    expect(host.textContent).toContain('本周期出站')
    expect(host.textContent).toContain('当日出站')
    expect(host.textContent).toContain('丢包')
    act(() => root.unmount())
  })
})
