import type {
  DiskIoMetrics,
  GpuItem,
  HistoryMetricRow,
  LatencyWindowPoint,
  Server,
  SiteConfig,
  SysConfig
} from '@/types/cfsm'
import type { Node } from './api'
import { t } from './i18n'
import { carrierName, extractServerRoutes } from './routeType'
import { parseUnlock } from './unlock'

const MB = 1024 * 1024
export const ONLINE_THRESHOLD_MS = 5 * 60 * 1000

export function parseTrafficLimitBytes(limitStr?: string): number {
  if (!limitStr) return 0
  const raw = String(limitStr).trim()
  if (!raw || raw === '0') return 0
  if (/^[\d.]+$/.test(raw)) {
    return parseFloat(raw) * 1024 * 1024 * 1024
  }
  const m = raw.match(/^([\d.]+)\s*(TB|GB|MB|KB|T|G|M|K)?$/i)
  if (!m) return 0
  const num = parseFloat(m[1])
  if (!Number.isFinite(num) || num <= 0) return 0
  const unit = (m[2] || 'GB').toUpperCase()
  if (unit.startsWith('T')) return num * 1024 * 1024 * 1024 * 1024
  if (unit.startsWith('G')) return num * 1024 * 1024 * 1024
  if (unit.startsWith('M')) return num * 1024 * 1024
  return num * 1024
}

// The hub stores a currency as the symbol its admin panel offers
// (`CURRENCY_OPTIONS` in `src/utils/serverBilling.js`), not an ISO code.
// `kr` is left as it is: the hub uses it for SEK, NOK and DKK alike.
const CURRENCY_SYMBOLS: Record<string, string> = {
  '$': 'USD', '¥': 'CNY', '￥': 'CNY', '€': 'EUR', '£': 'GBP', '¥JPY': 'JPY', 'HK$': 'HKD', 'A$': 'AUD',
  'C$': 'CAD', 'S$': 'SGD', 'NZ$': 'NZD', '₣': 'CHF', '₩': 'KRW', '₹': 'INR', '฿': 'THB', '₫': 'VND',
  '₱': 'PHP', 'Rp': 'IDR', 'RM': 'MYR', '₺': 'TRY', '₪': 'ILS', '৳': 'BDT', '₨': 'PKR', '₮': 'MNT',
  '₽': 'RUB', 'R$': 'BRL', 'zł': 'PLN', '₴': 'UAH', '₸': 'KZT', 'R': 'ZAR', '₦': 'NGN', 'د.إ': 'AED',
  '﷼': 'SAR', 'Q': 'GTQ', 'NT$': 'TWD', 'TW$': 'TWD', 'RMB': 'CNY',
}

/** The hub's currency (a symbol, or an ISO code from older or hand-edited rows) as an ISO code where one is known. */
export function normalizeCurrencyCode(raw?: string): string {
  const s = String(raw || '').trim()
  if (!s) return 'CNY'
  const code = CURRENCY_SYMBOLS[s] ?? CURRENCY_SYMBOLS[s.toUpperCase()]
  if (code) return code
  return /^[a-z]{3}$/i.test(s) ? s.toUpperCase() : s
}

// The hub's cycles (`BILLING_CYCLES` in `src/utils/serverBilling.js`) to the
// names `cycleMonths` and `cycle` read.
const HUB_CYCLES: Record<string, string> = {
  month: 'monthly', quarter: 'quarterly', half_year: 'semiannual', 'half-year': 'semiannual', year: 'yearly',
  annual: 'yearly', two_years: 'biennial', three_years: 'triennial', four_years: '48m', five_years: '60m',
}

export function normalizeBillingCycle(raw?: string): string {
  const c = String(raw || '').trim().toLowerCase()
  if (!c) return 'monthly'
  return HUB_CYCLES[c] ?? c
}

/**
 * The hub's `traffic_calc_type` (`total` / `ul` / `dl` / `max`, see its
 * `getTrafficUsageBytes` in `src/utils/traffic.js`) as `sum` / `up` / `down` / `max`.
 */
export function normalizeTrafficMode(raw?: string): string {
  const t = String(raw || '').trim().toLowerCase()
  if (t === 'ul' || t === 'out' || t === 'up') return 'up'
  if (t === 'dl' || t === 'in' || t === 'down') return 'down'
  if (t === 'max') return 'max'
  return 'sum'
}

export function getMonthlyTrafficUsed(s: Pick<Server, 'net_rx_monthly' | 'net_tx_monthly' | 'traffic_calc_type'>): number {
  const rx = Math.max(0, Number(s.net_rx_monthly || 0))
  const tx = Math.max(0, Number(s.net_tx_monthly || 0))
  const mode = normalizeTrafficMode(s.traffic_calc_type)
  if (mode === 'max') return Math.max(rx, tx)
  if (mode === 'up') return tx
  if (mode === 'down') return rx
  return rx + tx
}

export function parseLoadAvg(raw?: string): [number, number, number] {
  if (!raw) return [0, 0, 0]
  const nums = String(raw)
    .split(/[\s,]+/)
    .map(v => parseFloat(v))
    .map(v => (Number.isFinite(v) && v >= 0 ? v : 0))
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0]
}

export function computeUptimeSeconds(bootTime?: string | number): number {
  const bt = Number(bootTime || 0)
  if (!Number.isFinite(bt) || bt <= 0) return 0
  const bootMs = bt < 1e12 ? bt * 1000 : bt
  return Math.max(0, Math.floor((Date.now() - bootMs) / 1000))
}

export function isServerOnline(server: Pick<Server, 'last_updated' | 'is_online'>): boolean {
  const ts = Number(server.last_updated || 0)
  if (ts > 0) return Date.now() - ts < ONLINE_THRESHOLD_MS
  if (typeof server.is_online === 'boolean') return server.is_online
  return false
}

export function parseGpuInfo(gpuInfo?: Server['gpu_info']): GpuItem[] {
  if (!gpuInfo) return []
  if (Array.isArray(gpuInfo)) return gpuInfo.filter(Boolean)
  if (typeof gpuInfo === 'string') {
    try {
      const parsed = JSON.parse(gpuInfo)
      return Array.isArray(parsed) ? parsed.filter(Boolean) : []
    } catch {
      return []
    }
  }
  return []
}

export function hasValidDiskIo(disk?: DiskIoMetrics | null): disk is DiskIoMetrics {
  if (!disk || typeof disk !== 'object') return false
  return (
    Number(disk.read_bps || 0) > 0 ||
    Number(disk.write_bps || 0) > 0 ||
    Number(disk.read_iops || 0) > 0 ||
    Number(disk.write_iops || 0) > 0 ||
    Number(disk.await_ms || 0) > 0 ||
    Number(disk.util || 0) > 0
  )
}

export function normalizeExpireDate(raw?: string | null): string | null {
  if (!raw) return null
  const s = String(raw).trim()
  if (!s) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s)
  if (m) return m[1]
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) return null
  return d.toISOString().slice(0, 10)
}

export function parseTags(tags?: string): string[] {
  if (!tags) return []
  return String(tags)
    .split(/[,，]/)
    .map(t => t.trim())
    .filter(Boolean)
}

/**
 * Tri-state resolution per theme-develop.md:
 * - false / undefined -> hidden (not configured / not sampled)
 * - null -> timeout (must keep visible in legend as Timeout!)
 * - 0+ -> valid numeric reading
 */
export function isProbeHiddenValue(v: number | string | null | false | undefined): v is false | 'false' | '' | undefined {
  return v === false || v === undefined || v === 'false' || v === ''
}

export interface CfsmCarrierMeta {
  key: 'ct' | 'cu' | 'cm' | 'bd' | 'node_1' | 'node_2' | 'node_3' | 'node_4'
  id: number
  pingField: keyof Server
  lossField: keyof Server
  windowKey?: keyof LatencyWindowPoint
  name: string
}

/** A custom probe node's name; the hub fills an unset one with `Node <n>`, shown here in the UI language. */
function probeNodeName(n: number, configured?: string): string {
  const name = String(configured ?? '').trim()
  return !name || name === `Node ${n}` ? t('节点 {n}', { n }) : name
}

export function getCfsmCarriers(config?: Partial<SiteConfig> | null): CfsmCarrierMeta[] {
  return [
    { key: 'ct', id: 1, pingField: 'ping_ct', lossField: 'loss_ct', windowKey: 'ct', name: carrierName('ct', config?.custom_ct_name) },
    { key: 'cu', id: 2, pingField: 'ping_cu', lossField: 'loss_cu', windowKey: 'cu', name: carrierName('cu', config?.custom_cu_name) },
    { key: 'cm', id: 3, pingField: 'ping_cm', lossField: 'loss_cm', windowKey: 'cm', name: carrierName('cm', config?.custom_cm_name) },
    { key: 'bd', id: 4, pingField: 'ping_bd', lossField: 'loss_bd', windowKey: 'bd', name: config?.custom_bd_name || 'BGP' },
    { key: 'node_1', id: 5, pingField: 'ping_node_1', lossField: 'loss_node_1', windowKey: 'node_1', name: probeNodeName(1, config?.node_1_name) },
    { key: 'node_2', id: 6, pingField: 'ping_node_2', lossField: 'loss_node_2', windowKey: 'node_2', name: probeNodeName(2, config?.node_2_name) },
    { key: 'node_3', id: 7, pingField: 'ping_node_3', lossField: 'loss_node_3', windowKey: 'node_3', name: probeNodeName(3, config?.node_3_name) },
    { key: 'node_4', id: 8, pingField: 'ping_node_4', lossField: 'loss_node_4', windowKey: 'node_4', name: probeNodeName(4, config?.node_4_name) }
  ]
}

export function serverToNode(s: Server, siteConfig?: Partial<SiteConfig> | null, siteName?: string): Node {
  const ramTotalBytes = Math.max(0, Number(s.ram_total || 0)) * MB
  const ramUsedBytes = Math.max(0, Number(s.ram_used || 0)) * MB
  const swapTotalBytes = Math.max(0, Number(s.swap_total || 0)) * MB
  const swapUsedBytes = Math.max(0, Number(s.swap_used || 0)) * MB
  const diskTotalBytes = Math.max(0, Number(s.disk_total || 0)) * MB
  const diskUsedBytes = Math.max(0, Number(s.disk_used || 0)) * MB
  const lastUpdatedMs = Number(s.last_updated || 0)
  const online = isServerOnline(s)
  const hasReported = Number(s.cpu_cores || 0) > 0 || ramTotalBytes > 0 || diskTotalBytes > 0 || lastUpdatedMs > 0
  const lastSeenSec = lastUpdatedMs > 0 ? Math.floor(lastUpdatedMs / 1000) : 0
  const lastSeenAgo = lastUpdatedMs > 0 ? Math.max(0, Math.floor((Date.now() - lastUpdatedMs) / 1000)) : null
  const rxSpeed = Math.max(0, Number(s.net_in_speed || 0))
  const txSpeed = Math.max(0, Number(s.net_out_speed || 0))
  const totalRx = Math.max(0, Number(s.net_rx || 0))
  const totalTx = Math.max(0, Number(s.net_tx || 0))
  const monthRx = Math.max(0, Number(s.net_rx_monthly || 0))
  const monthTx = Math.max(0, Number(s.net_tx_monthly || 0))
  const hasNativeDailyTraffic = typeof s.net_rx_daily === 'number' || typeof s.net_tx_daily === 'number'
  const dayRx = hasNativeDailyTraffic ? Math.max(0, Number(s.net_rx_daily || 0)) : 0
  const dayTx = hasNativeDailyTraffic ? Math.max(0, Number(s.net_tx_daily || 0)) : 0
  const expiresAt = normalizeExpireDate(s.expire_date)
  // The hub's `normalizePrice` / `isFreePrice`: `-1` and `0` are free, an empty
  // or other negative price is none, and none is shown.
  const rawPrice = parseFloat(String(s.price ?? ''))
  const price = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : 0
  const priced = Number.isFinite(rawPrice) && (rawPrice >= 0 || rawPrice === -1)
  const tagsList = parseTags(s.tags)

  return {
    id: s._uid || s.id,
    rawId: s.id,
    apiBase: s._apiBase || '',
    siteName,
    name: s.name || s.id,
    sort: Number(s.sort_order ?? 0),
    public: s.is_hidden !== '1',
    online,
    country: String(s.region || '').trim().toUpperCase(),
    group: String(s.server_group || '').trim(),
    public_remark: tagsList.join(' · '),
    tagsList,
    last_seen: lastSeenSec,
    last_seen_ago: lastSeenAgo,
    metrics: hasReported
      ? {
          uptime: computeUptimeSeconds(s.boot_time),
          cpu: Math.max(0, Math.min(100, Number(s.cpu || 0))),
          load: parseLoadAvg(s.load_avg),
          mem_total: ramTotalBytes,
          mem_used: ramUsedBytes,
          swap_total: swapTotalBytes,
          swap_used: swapUsedBytes,
          disk_total: diskTotalBytes,
          disk_used: diskUsedBytes,
          net_rx: rxSpeed,
          net_tx: txSpeed,
          total_rx: totalRx,
          total_tx: totalTx,
          month_rx: monthRx,
          month_tx: monthTx,
          tcp: Math.max(0, Number(s.tcp_conn || 0)),
          udp: Math.max(0, Number(s.udp_conn || 0)),
          procs: Math.max(0, Number(s.processes || 0))
        }
      : null,
    os: String(s.os || '').trim(),
    kernel: String(s.kernel_version || '').trim(),
    arch: String(s.arch || '').trim(),
    virt: '',
    cpu_name: String(s.cpu_info || '').trim(),
    cpu_cores: Math.max(0, Number(s.cpu_cores || 0)),
    mem_total: ramTotalBytes,
    swap_total: swapTotalBytes,
    disk_total: diskTotalBytes,
    agent_version: s.agent_version || '',
    price,
    priced,
    currency: normalizeCurrencyCode(s.currency),
    billing_cycle: normalizeBillingCycle(s.billing_cycle),
    expires_at: expiresAt,
    traffic_limit: parseTrafficLimitBytes(s.traffic_limit),
    traffic_mode: normalizeTrafficMode(s.traffic_calc_type),
    traffic_reset_day: Number(s.reset_day || 0),
    total_rx: totalRx,
    total_tx: totalTx,
    month_rx: monthRx,
    month_tx: monthTx,
    month_used: getMonthlyTrafficUsed(s),
    month_start: '',
    day_rx: dayRx,
    day_tx: dayTx,
    hasNativeDailyTraffic,
    ipv4Ok: s.ip_v4 === '1',
    ipv6Ok: s.ip_v6 === '1',
    diskIo: hasValidDiskIo(s.disk) ? s.disk : undefined,
    gpuItems: parseGpuInfo(s.gpu_info),
    cfsmServer: s,
    cfsmPing: s.ping,
    cfsmLoss: s.loss,
    routes: extractServerRoutes(s, siteConfig),
    unlock: parseUnlock(s.unlock_meta),
    siteConfig,
    sysConfig: s.sysConfig as SysConfig | undefined
  }
}

export type MappedHistory = {
  metrics: {
    ts: number
    cpu: number
    mem_used: number
    disk_used: number
    net_rx: number
    net_tx: number
    swap_used?: number
    tcp?: number
    udp?: number
    procs?: number
  }[]
  ping: {
    task_id: number
    ts: number
    latency: number | null
    loss?: number
    lossInferred?: boolean
  }[]
  probes: Record<string, string>
  loss?: Record<string, number>
  step?: number
  rows: HistoryMetricRow[]
}

export function mapHistoryToGlyphscape(
  rows: HistoryMetricRow[],
  node: Node,
  siteConfig?: Partial<SiteConfig> | null
): MappedHistory {
  const sorted = [...rows].sort((a, b) => Number(a.timestamp || 0) - Number(b.timestamp || 0))
  const carriers = getCfsmCarriers(siteConfig ?? node.siteConfig)
  const metrics = sorted.map((r) => ({
    ts: Math.floor(Number(r.timestamp || 0) / 1000),
    cpu: Math.max(0, Number(r.cpu ?? 0)),
    mem_used: Math.max(0, Number(r.ram_used ?? 0)) * MB,
    disk_used: Math.max(0, Number(r.disk_used ?? 0)) * MB,
    net_rx: Math.max(0, Number(r.net_in_speed ?? 0)),
    net_tx: Math.max(0, Number(r.net_out_speed ?? 0)),
    swap_used: r.swap_used !== undefined ? Math.max(0, Number(r.swap_used)) * MB : undefined,
    tcp: r.tcp_conn !== undefined ? Math.max(0, Number(r.tcp_conn)) : undefined,
    udp: r.udp_conn !== undefined ? Math.max(0, Number(r.udp_conn)) : undefined,
    procs: r.processes !== undefined ? Math.max(0, Number(r.processes)) : undefined
  }))

  const activeCarriers = carriers.filter((c) => {
    const liveVal = node.cfsmServer[c.pingField] as number | null | false | undefined
    const rowHas = sorted.some((r) => !isProbeHiddenValue(r[c.pingField] as number | null | false | undefined))
    return !isProbeHiddenValue(liveVal) || rowHas
  })

  const probes: Record<string, string> = {}
  const lossAvg: Record<string, number> = {}
  const ping: MappedHistory['ping'] = []

  for (const c of activeCarriers) {
    probes[c.id] = c.name
    let lossSum = 0
    let lossCount = 0
    for (const r of sorted) {
      const ts = Math.floor(Number(r.timestamp || 0) / 1000)
      const pVal = r[c.pingField] as number | null | false | undefined
      const lVal = r[c.lossField] as number | null | false | undefined
      if (isProbeHiddenValue(pVal)) continue
      const latency = pVal === null ? null : Math.max(0, Number(pVal))
      const hasNumericLoss = typeof lVal === 'number' && Number.isFinite(lVal)
      const lossNum = hasNumericLoss ? Math.max(0, lVal) : latency === null ? 100 : undefined
      const lossInferred = !hasNumericLoss && latency === null
      if (lossNum !== undefined) {
        lossSum += lossNum
        lossCount++
      }
      ping.push({
        task_id: c.id,
        ts,
        latency,
        ...(lossNum !== undefined ? { loss: lossNum } : {}),
        ...(lossInferred ? { lossInferred: true } : {}),
      })
    }
    if (lossCount > 0) {
      lossAvg[c.id] = lossSum / lossCount
    } else {
      const liveLoss = node.cfsmServer[c.lossField] as number | null | false | undefined
      if (typeof liveLoss === 'number' && Number.isFinite(liveLoss)) {
        lossAvg[c.id] = Math.max(0, liveLoss)
      }
    }
  }

  let step = 60
  if (metrics.length >= 2) {
    const diffs: number[] = []
    for (let i = 1; i < metrics.length; i++) {
      const d = metrics[i].ts - metrics[i - 1].ts
      if (d > 0) diffs.push(d)
    }
    if (diffs.length) {
      diffs.sort((a, b) => a - b)
      step = Math.max(10, diffs[(diffs.length - 1) >> 1])
    }
  }

  return {
    metrics,
    ping,
    probes,
    loss: lossAvg,
    step,
    rows: sorted
  }
}
