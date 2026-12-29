export interface DiskIoMetrics {
  read_bps: number
  write_bps: number
  read_iops: number
  write_iops: number
  await_ms: number
  util: number
}

export interface LatencyWindowPoint {
  ts: number
  ct?: number | null | false
  cu?: number | null | false
  cm?: number | null | false
  bd?: number | null | false
  node_1?: number | null | false
  node_2?: number | null | false
  node_3?: number | null | false
  node_4?: number | null | false
}

export interface GpuItem {
  id: string
  name: string
  info: number | null
}

export interface SysConfig {
  show_price?: boolean
  show_expire?: boolean
  show_tf?: boolean
  show_three_net_details?: boolean
  long_history_points?: number
  latency_window?: { points: number; hours: number }
  custom_ct_name?: string
  custom_cu_name?: string
  custom_cm_name?: string
}

export interface Server {
  id: string
  _uid?: string
  _apiBase?: string
  name: string
  server_group: string
  tags: string
  price: string
  billing_cycle: string
  auto_renewal: '0' | '1' | string
  currency: string
  expire_date: string
  traffic_limit: string
  traffic_calc_type: string
  reset_day: number
  report_interval?: number
  wss_report_interval?: number
  is_hidden: '0' | '1'
  sort_order: number
  cpu: number
  load_avg: string
  net_in_speed: number
  net_out_speed: number
  net_rx: number
  net_tx: number
  net_rx_monthly: number
  net_tx_monthly: number
  net_rx_daily?: number
  net_tx_daily?: number
  processes: number
  tcp_conn: number
  udp_conn: number
  ping_ct: number | null | false
  ping_cu: number | null | false
  ping_cm: number | null | false
  ping_bd: number | null | false
  ping_node_1?: number | null | false
  ping_node_2?: number | null | false
  ping_node_3?: number | null | false
  ping_node_4?: number | null | false
  /** Return route (node → China), e.g. 'CN2 GIA'; '' when unset. */
  route_ct?: string
  route_cu?: string
  route_cm?: string
  /** Outbound route (China → node), from the hub's Globalping detection or typed in; '' when unset. Newer hubs only. */
  route_go_ct?: string
  route_go_cu?: string
  route_go_cm?: string
  /** JSON string `{ ct: { route, city, country, asn, network, protocol, at } }`: the probe behind each outbound route. */
  route_go_meta?: string
  /**
   * JSON string `{ at, v4: { netflix: { s, r } }, v6: {...} }`: streaming / AI unlock
   * checks run on the node. Sa3ura hub fork only, and sent to anonymous visitors
   * only when the admin turned on show_unlock; '' when never checked.
   */
  unlock_meta?: string
  loss_ct: number | null | false
  loss_cu: number | null | false
  loss_cm: number | null | false
  loss_bd: number | null | false
  loss_node_1?: number | null | false
  loss_node_2?: number | null | false
  loss_node_3?: number | null | false
  loss_node_4?: number | null | false
  ping?: LatencyWindowPoint[]
  loss?: LatencyWindowPoint[]
  ram_total: number
  ram_used: number
  swap_total: number
  swap_used: number
  disk_total: number
  disk_used: number
  disk?: DiskIoMetrics
  cpu_cores: number
  cpu_info: string
  gpu_info: GpuItem[] | string
  arch: string
  os: string
  kernel_version: string
  region: string
  ip_v4: '0' | '1'
  ip_v6: '0' | '1'
  boot_time: string
  agent_version?: string
  last_updated: number
  timestamp: number
  is_online?: boolean
  sysConfig?: SysConfig
}

export interface ServerStats {
  total: number
  online: number
  offline: number
  globalSpeedIn: number
  globalSpeedOut: number
  globalNetTx: number
  globalNetRx: number
}

export interface ServersResponse {
  servers: Server[]
  stats: ServerStats
  regionStats?: Record<string, number>
  sysConfig?: SysConfig
}

export interface HistoryMetricRow extends Partial<Server> {
  timestamp: number
  disk?: DiskIoMetrics
}

export interface GlyphscapeThemeOptions {
  notice?: string
  show_summary?: boolean
  show_globe?: boolean
  show_toolbar?: boolean
  show_groups?: boolean
  color_mode?: 'auto' | 'light' | 'dark'
  footer?: string
  show_price?: boolean
  show_cost?: boolean
  show_daily_traffic?: boolean
  primary_currency?: 'CNY' | 'USD'
  live_rates?: boolean
  show_ping?: boolean
  ping_probes?: string
  ping_style?: 'blocks' | 'chart' | 'compact'
  empty_ping_mode?: 'auto' | 'compact' | 'info' | 'placeholder'
  ping_layout?: 'rows' | 'grid'
  hero_peak?: 'cpu' | 'mem' | 'net'
  pond?: boolean
  scene?: 'pond' | 'wraith'
  pond_feed?: boolean
  pond_fish?: 'auto' | 'few' | 'many'
  [key: string]: unknown
}

export interface SiteConfig {
  version: string
  last_workers_version?: string | null
  last_agent_version?: string | null
  is_public: boolean
  authorization: boolean
  turnstile_enabled: boolean
  turnstile_login_enabled?: boolean
  turnstile_site_key: string
  custom_ct_name?: string
  custom_cu_name?: string
  custom_cm_name?: string
  custom_bd_name?: string
  node_1_name?: string
  node_2_name?: string
  node_3_name?: string
  node_4_name?: string
  site_title: string
  favicon?: string
  preferred_theme?: string
  default_language?: string
  theme_options: GlyphscapeThemeOptions
  verified: boolean
  turnstile_verified: string | null
  frontend_ws_timeout_minutes: number
  long_history_points: number
  latency_window?: { points: number; hours: number }
}

export interface WsSample {
  ts: number
  data?: Partial<Server>
  payload?: Partial<Server>
  metrics?: Partial<Server>
}

export interface WsUpdateEntry {
  serverId: string
  samples: WsSample[]
}

export interface WsMessage {
  type: 'hello' | 'subscribe' | 'subscribed' | 'ping' | 'pong' | 'batchUpdate'
  ts?: number
  subscribed?: string
  scope?: string
  ids?: string[]
  count?: number
  serverId?: string
  updates?: WsUpdateEntry[]
}
