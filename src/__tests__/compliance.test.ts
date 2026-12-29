// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { alignProbeLineForBlocks, buildNodeProbeLines, maxProbeLines, trafficPaths } from '@/components/CardPing'
import { flagFile } from '@/components/Flag'
import { countryName } from '@/lib/countries'
import { osIconFile } from '@/lib/osIcon'
import { evenGrain, nodeThroughput, sample, SPEED_GAP, speedHistory } from '@/lib/api'
import {
  getCfsmCarriers,
  getMonthlyTrafficUsed,
  mapHistoryToGlyphscape,
  normalizeBillingCycle,
  normalizeCurrencyCode,
  normalizeTrafficMode,
  parseTrafficLimitBytes,
  serverToNode
} from '@/lib/cfsmAdapter'
import {
  ALLOWED_HISTORY_HOURS,
  fetchServerHistory,
  isAllowedHours,
  loadSiteConfigsOnce,
  resetSiteConfigCache,
  saveThemeOptions
} from '@/lib/cfsmApi'
import { resetApiBasesCache } from '@/lib/cfsmConfig'
import {
  clearJwtToken,
  clearTurnstileCache,
  parseAndHandleResponse,
  STORAGE_KEYS
} from '@/lib/cfsmHttp'
import { mergeServerMetrics, preserveLiveLatencyWindow } from '@/lib/cfsmWs'
import { DEFAULTS, hydrateConfig, persistConfigToServer, sanitizeConfig } from '@/lib/config'
import {
  FALLBACK_ICON_ATTR,
  getInitialInjectedLogo,
  normalizeLogoHref,
  resetInitialInjectedLogoCache,
  resolveCustomSiteLogo,
  resolveSiteLogo,
  syncDocumentFavicon
} from '@/lib/siteLogo'
import type { Server, SiteConfig } from '@/types/cfsm'

const baseServer: Server = {
  id: 'srv-1',
  name: 'Tokyo Edge',
  server_group: 'Asia',
  tags: 'CN2,GIA',
  price: '120',
  billing_cycle: 'year',
  auto_renewal: '1',
  currency: '¥',
  expire_date: '2027-01-01',
  traffic_limit: '1TB',
  traffic_calc_type: 'both',
  reset_day: 1,
  is_hidden: '0',
  sort_order: 1,
  cpu: 25,
  load_avg: '0.15 0.22 0.30',
  net_in_speed: 1024,
  net_out_speed: 2048,
  net_rx: 10_000_000,
  net_tx: 20_000_000,
  net_rx_monthly: 5_000_000,
  net_tx_monthly: 8_000_000,
  processes: 92,
  tcp_conn: 14,
  udp_conn: 3,
  ping_ct: 45,
  ping_cu: null,
  ping_cm: false,
  ping_bd: 0,
  loss_ct: 0,
  loss_cu: 100,
  loss_cm: false,
  loss_bd: 0,
  ram_total: 2048,
  ram_used: 1024,
  swap_total: 512,
  swap_used: 0,
  disk_total: 40960,
  disk_used: 10240,
  cpu_cores: 2,
  cpu_info: 'AMD EPYC 7763',
  gpu_info: '[]',
  arch: 'x86_64',
  os: 'Debian GNU/Linux 12 (bookworm)',
  kernel_version: '6.1.0',
  region: 'jp',
  ip_v4: '1',
  ip_v6: '0',
  boot_time: String(Math.floor(Date.now() / 1000) - 3600),
  last_updated: Date.now(),
  timestamp: Date.now(),
  is_online: true
}

describe('CF-Server-Monitor Glyphscape compliance', () => {
  beforeEach(() => {
    localStorage.clear()
    resetSiteConfigCache()
    resetApiBasesCache()
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('supports all 4 combinations of is_public x turnstile_enabled via /api/config', async () => {
    const combos = [
      { is_public: true, authorization: false, turnstile_enabled: false, verified: false },
      { is_public: true, authorization: false, turnstile_enabled: true, verified: false },
      { is_public: false, authorization: false, turnstile_enabled: false, verified: false },
      { is_public: false, authorization: true, turnstile_enabled: true, verified: true }
    ]

    for (const c of combos) {
      resetSiteConfigCache()
      const cfg: SiteConfig = {
        version: '1.0.0',
        ...c,
        turnstile_site_key: '1x00000000000000000000AA',
        site_title: 'Glyphscape Monitor',
        theme_options: {},
        turnstile_verified: c.verified ? 'tv-token' : null,
        frontend_ws_timeout_minutes: 0,
        long_history_points: 600
      }
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(cfg), { status: 200 })))
      const entries = await loadSiteConfigsOnce()
      expect(entries[0]?.config?.is_public).toBe(c.is_public)
      expect(entries[0]?.config?.turnstile_enabled).toBe(c.turnstile_enabled)
    }
  })

  it('clears jwt_token on 401 and clears turnstile cache on 403 without reload loops', async () => {
    localStorage.setItem(STORAGE_KEYS.JWT_TOKEN, 'stale-jwt')
    localStorage.setItem(STORAGE_KEYS.TURNSTILE_TOKEN, 'ts-tok')
    localStorage.setItem(STORAGE_KEYS.TURNSTILE_VERIFIED, 'ts-ver')

    const onUnauthorized = vi.fn()
    const onForbidden = vi.fn()

    const r401 = await parseAndHandleResponse(new Response('Unauthorized', { status: 401 }), '', { onUnauthorized })
    expect(r401.status).toBe(401)
    expect(localStorage.getItem(STORAGE_KEYS.JWT_TOKEN)).toBeNull()
    expect(onUnauthorized).toHaveBeenCalledTimes(1)

    const r403 = await parseAndHandleResponse(new Response('Forbidden', { status: 403 }), '', { onForbidden })
    expect(r403.status).toBe(403)
    expect(localStorage.getItem(STORAGE_KEYS.TURNSTILE_TOKEN)).toBeNull()
    expect(localStorage.getItem(STORAGE_KEYS.TURNSTILE_VERIFIED)).toBeNull()
    expect(onForbidden).toHaveBeenCalledTimes(1)

    clearJwtToken()
    clearTurnstileCache()
  })

  it('enforces ping & loss tri-state semantics (false hidden, null timeout, 0 valid)', () => {
    const node = serverToNode(baseServer, { custom_ct_name: '电信', custom_cu_name: '联通', custom_cm_name: '移动', custom_bd_name: 'BGP' })
    const lines = buildNodeProbeLines(node, '')
    // cm is false -> hidden; ct=45, cu=null (Timeout!), bd=0 (valid 0ms!) -> 3 lines
    expect(lines.map((l) => l.name)).toEqual(['电信', '联通', 'BGP'])
    expect(lines[0].latest).toBe(45)
    expect(lines[1].latest).toBeNull() // Timeout kept in legend
    expect(lines[1].loss).toBe(100)
    expect(lines[2].latest).toBe(0) // 0ms valid measurement
    expect(lines[2].loss).toBe(0)
  })

  it('keeps live tri-state latency scalars when show_three_net_details === false without fabricating 20-block windows', () => {
    const hiddenWindowNode = serverToNode({
      ...baseServer,
      ping: [{ ts: Date.now(), ct: 45, cu: null, cm: false, bd: 0 }],
      sysConfig: { show_three_net_details: false }
    })
    const scalarLines = buildNodeProbeLines(hiddenWindowNode, '')
    expect(scalarLines.map((l) => l.name)).toEqual(['电信', '联通', 'BGP'])
    expect(scalarLines.every((l) => l.slots.length === 0)).toBe(true)
    expect(scalarLines[0].latest).toBe(45)
    expect(scalarLines[1].latest).toBeNull()
    expect(scalarLines[2].latest).toBe(0)

    const alignedScalarOnly = alignProbeLineForBlocks(
      { ...scalarLines[0], series: [] },
      hiddenWindowNode.last_seen,
    )
    expect(alignedScalarOnly.slots).toHaveLength(20)
    expect(alignedScalarOnly.slots.slice(0, 19).every((v) => v === undefined)).toBe(true)
    expect(alignedScalarOnly.slots[19]).toBe(45)

    const enabledWindowNode = serverToNode({
      ...baseServer,
      ping: [{ ts: Date.now(), ct: 45, cu: null, cm: false, bd: 0 }],
      sysConfig: { show_three_net_details: true }
    })
    const blockLines = buildNodeProbeLines(enabledWindowNode, '')
    expect(blockLines[0].slots).toHaveLength(20)
    expect(blockLines[0].slots.at(-1)).toBe(45)
  })

  it('merges partial batchUpdate WS samples incrementally and slides 20-point latency window', () => {
    const merged = mergeServerMetrics(baseServer, {
      cpu: 55.2,
      net_in_speed: 4096,
      ping_ct: 38,
      timestamp: Date.now()
    })
    expect(merged.cpu).toBe(55.2)
    expect(merged.net_in_speed).toBe(4096)
    expect(merged.ram_total).toBe(2048)
    expect(merged.disk_total).toBe(40960)
    expect(merged.ping?.at(-1)?.ct).toBe(38)

    // A live push counts from when it arrived: the agent's own clock, here six
    // minutes slow, must not mark a streaming node offline.
    const slowAgent = Date.now() - 6 * 60_000
    const pushed = mergeServerMetrics(baseServer, { cpu: 12, ping_ct: 40, last_updated: slowAgent, timestamp: slowAgent }, Date.now())
    expect(serverToNode(pushed).online).toBe(true)
    expect(pushed.ping?.at(-1)?.ts).toBe(slowAgent)
    // Without a receive time (a /api/server detail merge) a second-precision stamp is read as seconds.
    const secs = mergeServerMetrics({ ...baseServer, last_updated: 0 }, { timestamp: Math.floor(Date.now() / 1000) })
    expect(Math.abs(secs.last_updated - Date.now())).toBeLessThan(2000)

    // `/api/server` brings a `sysConfig` of its own holding only long_history_points.
    const site = { ...baseServer, sysConfig: { show_price: false, show_tf: false } }
    const detailed = mergeServerMetrics(site, { sysConfig: { long_history_points: 600 }, latestReportUpdates: [] } as Partial<typeof baseServer>)
    expect(detailed.sysConfig).toEqual({ show_price: false, show_tf: false, long_history_points: 600 })
    expect('latestReportUpdates' in detailed).toBe(false)

    // A report-level sample without `disk` means the disk I/O stopped; a high-frequency one says nothing about it.
    const io = { read_bps: 10, write_bps: 0, read_iops: 1, write_iops: 0, await_ms: 0, util: 1 }
    const withIo = { ...baseServer, disk: io }
    expect(mergeServerMetrics(withIo, { cpu: 5 }, Date.now()).disk).toEqual(io)
    expect(mergeServerMetrics(withIo, { cpu: 5, disk_used: 100 }, Date.now()).disk).toBeUndefined()
  })

  it('reads the hub traffic modes, unset prices and default probe node names', () => {
    expect(['total', 'ul', 'dl', 'max'].map(normalizeTrafficMode)).toEqual(['sum', 'up', 'down', 'max'])
    const traffic = { net_rx_monthly: 100, net_tx_monthly: 30 }
    expect(getMonthlyTrafficUsed({ ...traffic, traffic_calc_type: 'ul' })).toBe(30)
    expect(getMonthlyTrafficUsed({ ...traffic, traffic_calc_type: 'dl' })).toBe(100)
    expect(getMonthlyTrafficUsed({ ...traffic, traffic_calc_type: 'total' })).toBe(130)

    const priced = (price: string) => {
      const node = serverToNode({ ...baseServer, price })
      return [node.priced, node.price]
    }
    expect(['', 'abc', '-5', '-1', '0.00', '12.50'].map(priced)).toEqual([
      [false, 0], [false, 0], [false, 0], [true, 0], [true, 0], [true, 12.5],
    ])

    const names = getCfsmCarriers({ node_1_name: 'Node 1', node_2_name: 'Osaka' }).map((c) => c.name)
    expect(names.slice(4)).toEqual(['节点 1', 'Osaka', '节点 3', '节点 4'])

    // TW: the CN flag, as the hub's own frontend shows it, and the theme's own name.
    expect(['TW', 'tw', 'HK', 'JP'].map(flagFile)).toEqual(['cn', 'cn', 'hk', 'jp'])
    expect(countryName('TW')).toBe('中国台湾')
    expect(countryName('tw')).toBe('中国台湾')

    // OS logos: the hub's /os-icons files, picked by the hub's keyword table.
    expect([
      'Alibaba Cloud Linux 3.2104 U12 (OpenAnolis Edition)',
      'Anolis OS 8.8',
      'Debian GNU/Linux 12 (bookworm)',
      'Red Hat Enterprise Linux 9.4 (Plow)',
      'SUSE Linux Enterprise Server 15 SP5',
      'Windows Server 2022',
      'Oracle Linux Server 9.4',
      'OpenCloudOS 9.2',
      'Raspbian GNU/Linux 11 (bullseye)',
      'Plan 9',
      '',
    ].map(osIconFile)).toEqual([
      'os-alibaba.svg', 'os-alibaba.svg', 'os-debian.svg', 'os-redhat.svg', 'os-openSUSE.svg',
      'os-windows.svg', 'os-oracle.svg', 'os-opencloud.svg', 'os-debian.svg', 'os-unknown.svg', 'os-unknown.svg',
    ])
  })

  it('enforces allowed /api/history/all hours whitelist', async () => {
    for (const h of ALLOWED_HISTORY_HOURS) {
      expect(isAllowedHours(h)).toBe(true)
    }
    expect(isAllowedHours(2)).toBe(false)
    await expect(fetchServerHistory('srv-1', 2, '', false)).rejects.toThrow(/Invalid history hours/)
  })

  it('validates /api/theme_options payload and converts MB units, currency & billing cycle', async () => {
    await expect(saveThemeOptions([] as unknown as Record<string, unknown>, false)).rejects.toThrow(
      'invalidThemeOptionsFormat'
    )

    expect(normalizeCurrencyCode('¥')).toBe('CNY')
    expect(normalizeCurrencyCode('$')).toBe('USD')
    expect(normalizeBillingCycle('year')).toBe('yearly')
    // Every symbol the hub's admin panel offers with an ISO code, and its cycles.
    expect(['¥JPY', 'HK$', 'A$', 'C$', 'S$', 'NZ$', '₩', '₹', '฿', 'R$', 'RM', 'Rp', 'zł', 'R', 'د.إ'].map(normalizeCurrencyCode))
      .toEqual(['JPY', 'HKD', 'AUD', 'CAD', 'SGD', 'NZD', 'KRW', 'INR', 'THB', 'BRL', 'MYR', 'IDR', 'PLN', 'ZAR', 'AED'])
    expect(['rmb', 'cnyx', 'eur', 'kr'].map(normalizeCurrencyCode)).toEqual(['CNY', 'cnyx', 'EUR', 'kr'])
    expect(['month', 'half_year', 'two_years', 'three_years', 'four_years', 'five_years', 'once'].map(normalizeBillingCycle))
      .toEqual(['monthly', 'semiannual', 'biennial', 'triennial', '48m', '60m', 'once'])
    expect(parseTrafficLimitBytes('1TB')).toBe(1024 ** 4)

    const node = serverToNode(baseServer)
    expect(node.mem_total).toBe(2048 * 1024 * 1024)
    expect(node.disk_total).toBe(40960 * 1024 * 1024)
    expect(node.country).toBe('JP')
    expect(node.currency).toBe('CNY')
    expect(node.billing_cycle).toBe('yearly')

    const mapped = mapHistoryToGlyphscape(
      [
        { timestamp: 1700000000000, cpu: 20, ram_used: 1000, disk_used: 5000, net_in_speed: 100, net_out_speed: 200, ping_ct: 40, ping_cu: null, ping_cm: false, ping_bd: 0 },
        { timestamp: 1700000060000, cpu: 22, ram_used: 1100, disk_used: 5000, net_in_speed: 150, net_out_speed: 250, ping_ct: 42, ping_cu: 90, ping_cm: false, ping_bd: 0 }
      ],
      node,
      { custom_ct_name: '电信', custom_cu_name: '联通', custom_bd_name: 'BGP' }
    )
    expect(mapped.metrics[0].mem_used).toBe(1000 * 1024 * 1024)
    expect(Object.values(mapped.probes)).toEqual(['电信', '联通', 'BGP'])

    // Missing packet loss (false/undefined) must NOT be counted as 0% in average or chart points
    const lossSampled = mapHistoryToGlyphscape(
      [
        { timestamp: 1700000000000, ping_ct: 20, loss_ct: 10 },
        { timestamp: 1700000060000, ping_ct: 22, loss_ct: false }
      ],
      node,
      { custom_ct_name: '电信' }
    )
    expect(lossSampled.loss?.[1]).toBe(10)
    expect(lossSampled.ping.map((p) => p.loss)).toEqual([10, undefined])

    // Explicit 0% loss IS preserved and counted in average
    const lossWithZero = mapHistoryToGlyphscape(
      [
        { timestamp: 1700000000000, ping_ct: 20, loss_ct: 10 },
        { timestamp: 1700000060000, ping_ct: 22, loss_ct: 0 }
      ],
      node,
      { custom_ct_name: '电信' }
    )
    expect(lossWithZero.loss?.[1]).toBe(5)
    expect(lossWithZero.ping.map((p) => p.loss)).toEqual([10, 0])
  })

  it('captures Worker-injected logo and resolves custom favicon with fallback', () => {
    document.head.innerHTML = ''
    resetInitialInjectedLogoCache()

    const injected = document.createElement('link')
    injected.rel = 'icon'
    injected.href = 'data:image/png;base64,abc'
    document.head.appendChild(injected)

    expect(getInitialInjectedLogo()).toBe('data:image/png;base64,abc')

    const resolvedFromDom = resolveSiteLogo(null, 'fallback://koi', false)
    expect(resolvedFromDom).toEqual({ src: 'data:image/png;base64,abc', isCustom: true })

    syncDocumentFavicon('data:image/png;base64,abc', true)
    expect(injected.getAttribute('href')).toBe('data:image/png;base64,abc')
    expect(injected.hasAttribute(FALLBACK_ICON_ATTR)).toBe(false)

    const resolvedExplicit = resolveSiteLogo({ favicon: 'https://cdn.example.com/logo.png' }, 'fallback://koi', false)
    expect(resolvedExplicit).toEqual({ src: 'https://cdn.example.com/logo.png', isCustom: true })

    syncDocumentFavicon('https://cdn.example.com/logo.png', true)
    expect(injected.getAttribute('href')).toBe('https://cdn.example.com/logo.png')
    expect(injected.hasAttribute(FALLBACK_ICON_ATTR)).toBe(false)

    const resolvedFailed = resolveSiteLogo({ favicon: 'https://cdn.example.com/logo.png' }, 'fallback://koi', true)
    expect(resolvedFailed).toEqual({ src: 'fallback://koi', isCustom: false })

    document.head.innerHTML = ''
    resetInitialInjectedLogoCache()
    const fallbackEl = document.createElement('link')
    fallbackEl.rel = 'icon'
    fallbackEl.setAttribute(FALLBACK_ICON_ATTR, '1')
    fallbackEl.href = 'fallback://koi'
    document.head.appendChild(fallbackEl)

    expect(getInitialInjectedLogo()).toBeNull()
    expect(resolveSiteLogo(null, 'fallback://koi', false)).toEqual({ src: 'fallback://koi', isCustom: false })

    syncDocumentFavicon('fallback://wraith', false)
    expect(fallbackEl.getAttribute('href')).toBe('fallback://wraith')
    expect(fallbackEl.getAttribute(FALLBACK_ICON_ATTR)).toBe('1')

    expect(normalizeLogoHref('data:application/octet-stream;base64,AAABAAE=')).toBe(
      'data:image/x-icon;base64,AAABAAE='
    )
    expect(normalizeLogoHref('data:;base64,AAABAAE=')).toBe('data:image/x-icon;base64,AAABAAE=')

    document.head.innerHTML = ''
    resetInitialInjectedLogoCache()
    const apple = document.createElement('link')
    apple.setAttribute('rel', 'Apple-Touch-Icon')
    apple.setAttribute('href', 'https://cdn.example.com/apple.png')
    const shortcut = document.createElement('link')
    shortcut.setAttribute('rel', 'Shortcut Icon')
    shortcut.setAttribute('href', 'data:application/octet-stream;base64,AAABAAE=')
    document.head.append(apple, shortcut)

    expect(getInitialInjectedLogo()).toBe('data:image/x-icon;base64,AAABAAE=')
    expect(resolveCustomSiteLogo(null)).toBe('data:image/x-icon;base64,AAABAAE=')
    expect(resolveSiteLogo(null, 'fallback://koi', true)).toEqual({ src: 'fallback://koi', isCustom: false })

    syncDocumentFavicon('data:image/x-icon;base64,AAABAAE=', true)
    expect(shortcut.getAttribute('href')).toBe('data:image/x-icon;base64,AAABAAE=')
    expect(shortcut.hasAttribute(FALLBACK_ICON_ATTR)).toBe(false)
  })

  it('hydrates and persists default scene (pond / wraith / off) via theme_options', async () => {
    const wraithCfg = hydrateConfig({
      version: '1.0.0',
      is_public: true,
      authorization: true,
      turnstile_enabled: false,
      turnstile_site_key: '',
      site_title: 'Test',
      theme_options: { pond: true, scene: 'wraith' },
      verified: true,
      turnstile_verified: null,
      frontend_ws_timeout_minutes: 0,
      long_history_points: 120
    })
    expect(wraithCfg.pond).toBe(true)
    expect(wraithCfg.scene).toBe('wraith')

    const offCfg = hydrateConfig({
      version: '1.0.0',
      is_public: true,
      authorization: true,
      turnstile_enabled: false,
      turnstile_site_key: '',
      site_title: 'Test',
      theme_options: { pond: false, scene: 'pond', show_groups: false },
      verified: true,
      turnstile_verified: null,
      frontend_ws_timeout_minutes: 0,
      long_history_points: 120
    })
    expect(offCfg.pond).toBe(false)
    expect(offCfg.scene).toBe('pond')
    expect(offCfg.show_groups).toBe(false)

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: true, theme_options: wraithCfg, message: 'updateSuccess' }), {
        status: 200
      })
    )
    vi.stubGlobal('fetch', fetchMock)

    await persistConfigToServer(sanitizeConfig({ ...DEFAULTS, pond: true, scene: 'wraith', show_groups: false }), null, '')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    const body = JSON.parse(String(init.body))
    expect(body.theme_options.pond).toBe(true)
    expect(body.theme_options.scene).toBe('wraith')
    expect(body.theme_options.show_groups).toBe(false)
  })

  it('validates ping_style & empty_ping_mode and accumulates live WS curve points cleanly', () => {
    const hydrated = hydrateConfig({
      version: '1.0.0',
      is_public: true,
      authorization: false,
      turnstile_enabled: false,
      turnstile_site_key: '',
      site_title: 'Test',
      theme_options: {
        ping_style: 'chart',
        empty_ping_mode: 'info',
        hero_peak: 'mem',
      },
      verified: true,
      turnstile_verified: null,
      frontend_ws_timeout_minutes: 0,
      long_history_points: 120,
    })
    expect(hydrated.ping_style).toBe('chart')
    expect(hydrated.empty_ping_mode).toBe('info')
    expect(hydrated.hero_peak).toBe('mem')

    const fallback = sanitizeConfig({
      ping_style: 'invalid-style',
      empty_ping_mode: 'unknown-mode',
      hero_peak: 'disk',
    })
    expect(fallback.ping_style).toBe('blocks')
    expect(fallback.empty_ping_mode).toBe('auto')
    expect(DEFAULTS.empty_ping_mode).toBe('auto')
    expect(sanitizeConfig({ empty_ping_mode: 'placeholder' }).empty_ping_mode).toBe('placeholder')
    expect(fallback.hero_peak).toBe('cpu')
    expect(sanitizeConfig({ hero_peak: 'net' }).hero_peak).toBe('net')

    const t0 = Date.now() - 10_000
    const initialHiddenWindow: Server = {
      ...baseServer,
      last_updated: t0,
      timestamp: t0,
      ping: [],
      loss: [],
      sysConfig: { show_three_net_details: false },
    }

    const t1 = t0 + 5_000
    const afterWs = mergeServerMetrics(initialHiddenWindow, {
      ping_ct: 42,
      ping_cu: null,
      ping_bd: 1,
      timestamp: t1,
    })
    expect(afterWs.ping).toHaveLength(2)
    expect(afterWs.ping?.[0]).toMatchObject({ ts: t0, ct: 45, cu: null, bd: 0 })
    expect(afterWs.ping?.[1]).toMatchObject({ ts: t1, ct: 42, cu: null, bd: 1 })

    const linesHidden = buildNodeProbeLines(serverToNode(afterWs), '')
    expect(linesHidden.every((l) => l.slots.length === 0)).toBe(true)
    expect(linesHidden[0].series).toEqual([
      { ts: t0, value: 45 },
      { ts: t1, value: 42 },
    ])
    expect(linesHidden[1].series).toEqual([
      { ts: t0, value: null },
      { ts: t1, value: null },
    ])

    const t2 = t1 + 5_000
    const freshSnapshot: Server = {
      ...baseServer,
      ping_ct: 49,
      last_updated: t2,
      timestamp: t2,
      ping: [],
      loss: [],
      sysConfig: { show_three_net_details: false },
    }
    const preserved = preserveLiveLatencyWindow(afterWs, freshSnapshot)
    expect(preserved.ping).toHaveLength(3)
    expect(preserved.ping?.[2]).toMatchObject({ ts: t2, ct: 49 })

    // Normalizes second-precision WS timestamps alongside millisecond last_updated
    const t3Sec = Math.floor((t2 + 5_000) / 1000)
    const afterSecWs = mergeServerMetrics(preserved, {
      ping_ct: 51,
      timestamp: t3Sec,
    })
    expect(afterSecWs.ping).toHaveLength(4)
    expect(afterSecWs.ping?.[3].ts).toBe(t3Sec * 1000)

    const linesWithLiveSeries = buildNodeProbeLines(serverToNode(afterSecWs), '')
    const alignedLiveBlocks = alignProbeLineForBlocks(linesWithLiveSeries[0], Math.floor(t3Sec))
    expect(alignedLiveBlocks.slots).toHaveLength(20)
    expect(alignedLiveBlocks.slots.slice(0, 16).every((v) => v === undefined)).toBe(true)
    expect(alignedLiveBlocks.slots.slice(16)).toEqual([45, 42, 49, 51])
  })

  it('drops a probe the admin turned off at once, as the hub does, without waiting out the window', () => {
    const now = Date.now()
    const point = (i: number, bd: number | false) => ({ ts: now - (20 - i) * 360_000, ct: 40, cu: null, cm: false as const, bd })
    // 18 old points still carry BGP; the probe was then cleared, so the last two read false.
    const ping = [...Array.from({ length: 18 }, (_, i) => point(i, 20)), point(18, false), point(19, false)]
    const loss = [...Array.from({ length: 18 }, (_, i) => point(i, 0)), point(18, false), point(19, false)]
    const keys = (s: Server) => buildNodeProbeLines(serverToNode(s), '').map((l) => l.key)

    // The live loss reads false: off on the next report, old points or not.
    expect(keys({ ...baseServer, ping_bd: false, loss_bd: false, ping, loss })).not.toContain('bd')
    // REST omits ping/loss when the loss has no sample: the last loss point decides.
    const { ping_bd: _ping, loss_bd: _loss, ...noLiveBd } = baseServer
    expect(keys({ ...noLiveBd, ping, loss } as Server)).not.toContain('bd')
    expect(keys({ ...noLiveBd, ping, loss: loss.slice(0, 18) } as Server)).toContain('bd')
    // A 0 % loss is a valid reading, not a probe turned off.
    expect(keys({ ...baseServer, ping_bd: 0, loss_bd: 0 })).toContain('bd')
    // An agent that reports ping without loss keeps its row: both must read false.
    expect(keys({ ...baseServer, ping_bd: 20, loss_bd: false, ping, loss })).toContain('bd')
  })

  it('caps a card at four carriers in backend order and sanitizes ping_layout', () => {
    const fiveProbes = serverToNode({ ...baseServer, ping_cm: 60, ping_node_1: 12 })
    expect(buildNodeProbeLines(fiveProbes, '').map((l) => l.key)).toEqual(['ct', 'cu', 'cm', 'bd'])
    // The empty fill is sized to the lines a card draws, after the probe filter.
    expect(maxProbeLines([fiveProbes], '')).toBe(4)
    expect(maxProbeLines([fiveProbes], '电信,联通')).toBe(2)
    expect(maxProbeLines([fiveProbes], 'nope')).toBe(3)

    expect(sanitizeConfig({ ping_layout: 'grid' }).ping_layout).toBe('grid')
    expect(sanitizeConfig({ ping_layout: 'columns' }).ping_layout).toBe('rows')
    // A carrier order saved by an earlier version is dropped.
    expect(sanitizeConfig({ ping_order: 'cm,ct' })).not.toHaveProperty('ping_order')
  })

  it('preserves return and outbound routes on partial WS batchUpdate and maps routes onto nodes and probe lines', () => {
    const withRoutes: Server = {
      ...baseServer,
      route_ct: 'CN2 GIA',
      route_cu: '9929',
      route_cm: 'CMIN2',
      route_go_ct: 'CN2 GIA',
      route_go_meta: '{"ct":{"route":"CN2 GIA","city":"Shanghai","country":"CN","asn":4134}}',
      unlock_meta: '{"at":1764000000000,"v4":{"netflix":{"s":"yes","r":"JP"}}}',
    }
    const merged = mergeServerMetrics(withRoutes, {
      cpu: 42,
      net_in_speed: 2048,
      route_ct: undefined,
      route_cu: null as unknown as string,
      route_go_ct: null as unknown as string,
      route_go_meta: undefined,
      unlock_meta: null as unknown as string,
      timestamp: Date.now(),
    })
    expect(merged.unlock_meta).toBe(withRoutes.unlock_meta)
    expect(serverToNode(merged, null).unlock?.rows.map((r) => r.key)).toEqual(['netflix'])
    // Upstream hubs send no unlock results: nothing to show.
    expect(serverToNode(baseServer, null).unlock).toBeNull()
    expect(merged.route_ct).toBe('CN2 GIA')
    expect(merged.route_cu).toBe('9929')
    expect(merged.route_cm).toBe('CMIN2')
    expect(merged.route_go_ct).toBe('CN2 GIA')
    expect(merged.route_go_meta).toBe(withRoutes.route_go_meta)

    const node = serverToNode(merged, { custom_ct_name: '电信', custom_cu_name: '联通', custom_cm_name: '移动' })
    expect(node.routes.map((r) => [r.key, r.value, r.tier])).toEqual([
      ['ct', 'CN2 GIA', 'premium'],
      ['cu', '9929', 'premium'],
      ['cm', 'CMIN2', 'premium'],
    ])

    const lines = buildNodeProbeLines(node, '')
    expect(lines.find((l) => l.key === 'ct')?.route?.value).toBe('CN2 GIA')
    expect(lines.find((l) => l.key === 'cu')?.route?.value).toBe('9929')
    expect(lines.find((l) => l.key === 'bd')?.route).toBeUndefined()
  })

  it('builds the no-latency traffic fill from in-memory WS samples only, breaking on gaps', () => {
    speedHistory.length = 0
    const t = Date.now() - 120_000
    const online = { ...serverToNode(baseServer, null), id: 'n1' }
    sample([online], t)
    sample([{ ...online, online: false }], t + 5_000)
    sample([online], t + 10_000)
    // Only the samples that saw the node online count; an offline one is a gap, not a zero.
    expect(nodeThroughput('n1').map((p) => p.at)).toEqual([t, t + 10_000])
    expect(nodeThroughput('missing')).toEqual([])

    const pts = [
      { at: 0, rx: 10, tx: 5 },
      { at: 5_000, rx: 20, tx: 5 },
      { at: 5_000 + SPEED_GAP + 1, rx: 30, tx: 5 },
      { at: 5_000 + SPEED_GAP + 6_000, rx: 40, tx: 5 },
    ]
    const paths = trafficPaths(pts, (p) => p.rx, 40)
    expect(paths.lines).toHaveLength(2)
    expect(paths.areas).toHaveLength(2)
    expect(trafficPaths(pts.slice(0, 1), (p) => p.rx, 40).lines).toEqual([])
    // 1 s samples average into 10 s bins.
    const dense = Array.from({ length: 20 }, (_, i) => ({ at: 1_000_000 + i * 1_000, rx: i, tx: 0 }))
    expect(evenGrain(dense).length).toBeLessThanOrEqual(3)
    speedHistory.length = 0
  })
})
