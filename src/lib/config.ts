import type { GlyphscapeThemeOptions, SiteConfig } from '@/types/cfsm'
import { saveThemeOptions } from './cfsmApi'

export type Config = {
  notice: string
  show_summary: boolean
  show_globe: boolean
  show_toolbar: boolean
  show_groups: boolean
  color_mode: 'auto' | 'light' | 'dark'
  footer: string
  show_price: boolean
  show_cost: boolean
  show_daily_traffic: boolean
  primary_currency: 'CNY' | 'USD'
  live_rates: boolean
  show_ping: boolean
  ping_probes: string
  ping_style: 'blocks' | 'chart' | 'compact'
  /** `auto`: `info` when some node shows latency, `compact` when none does. */
  empty_ping_mode: 'auto' | 'compact' | 'info' | 'placeholder'
  ping_layout: 'rows' | 'grid'
  hero_peak: 'cpu' | 'mem' | 'net'
  pond: boolean
  scene: 'pond' | 'wraith'
  pond_feed: boolean
  pond_fish: 'auto' | 'few' | 'many'
}

export const DEFAULTS: Config = {
  notice: '',
  show_summary: true,
  show_globe: true,
  show_toolbar: true,
  show_groups: true,
  color_mode: 'auto',
  footer: '',
  show_price: true,
  show_cost: true,
  show_daily_traffic: true,
  primary_currency: 'CNY',
  live_rates: true,
  show_ping: true,
  ping_probes: '',
  ping_style: 'blocks',
  empty_ping_mode: 'auto',
  ping_layout: 'rows',
  hero_peak: 'cpu',
  pond: true,
  scene: 'pond',
  pond_feed: true,
  pond_fish: 'auto'
}

const LOCAL_PREFS_KEY = 'glyphscape:local_prefs'

function normalizeColorMode(v: unknown): Config['color_mode'] {
  if (v === 'light' || v === 'dark' || v === 'auto') return v
  return DEFAULTS.color_mode
}

function normalizeCurrency(v: unknown): Config['primary_currency'] {
  if (v === 'USD' || v === 'CNY') return v
  return DEFAULTS.primary_currency
}

function normalizeScene(v: unknown): Config['scene'] {
  if (v === 'wraith' || v === 'pond') return v
  return DEFAULTS.scene
}

function normalizeFish(v: unknown): Config['pond_fish'] {
  if (v === 'few' || v === 'many' || v === 'auto') return v
  return DEFAULTS.pond_fish
}

function normalizePingStyle(v: unknown): Config['ping_style'] {
  if (v === 'blocks' || v === 'chart' || v === 'compact') return v
  return DEFAULTS.ping_style
}

function normalizeEmptyPingMode(v: unknown): Config['empty_ping_mode'] {
  if (v === 'auto' || v === 'compact' || v === 'info' || v === 'placeholder') return v
  return DEFAULTS.empty_ping_mode
}

function normalizePingLayout(v: unknown): Config['ping_layout'] {
  if (v === 'rows' || v === 'grid') return v
  return DEFAULTS.ping_layout
}

function normalizeHeroPeak(v: unknown): Config['hero_peak'] {
  if (v === 'cpu' || v === 'mem' || v === 'net') return v
  return DEFAULTS.hero_peak
}

function boolOrDefault(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback
}

function strOrDefault(v: unknown, fallback: string): string {
  return typeof v === 'string' ? v : fallback
}

export function sanitizeConfig(raw: Record<string, unknown> | undefined | null): Config {
  const src = raw && typeof raw === 'object' ? raw : {}
  return {
    notice: strOrDefault(src.notice, DEFAULTS.notice),
    show_summary: boolOrDefault(src.show_summary, DEFAULTS.show_summary),
    show_globe: boolOrDefault(src.show_globe, DEFAULTS.show_globe),
    show_toolbar: boolOrDefault(src.show_toolbar, DEFAULTS.show_toolbar),
    show_groups: boolOrDefault(src.show_groups, DEFAULTS.show_groups),
    color_mode: normalizeColorMode(src.color_mode),
    footer: strOrDefault(src.footer, DEFAULTS.footer),
    show_price: boolOrDefault(src.show_price, DEFAULTS.show_price),
    show_cost: boolOrDefault(src.show_cost, DEFAULTS.show_cost),
    show_daily_traffic: boolOrDefault(src.show_daily_traffic, DEFAULTS.show_daily_traffic),
    primary_currency: normalizeCurrency(src.primary_currency),
    live_rates: boolOrDefault(src.live_rates, DEFAULTS.live_rates),
    show_ping: boolOrDefault(src.show_ping, DEFAULTS.show_ping),
    ping_probes: strOrDefault(src.ping_probes, DEFAULTS.ping_probes),
    ping_style: normalizePingStyle(src.ping_style),
    empty_ping_mode: normalizeEmptyPingMode(src.empty_ping_mode),
    ping_layout: normalizePingLayout(src.ping_layout),
    hero_peak: normalizeHeroPeak(src.hero_peak),
    pond: boolOrDefault(src.pond, DEFAULTS.pond),
    scene: normalizeScene(src.scene),
    pond_feed: boolOrDefault(src.pond_feed, DEFAULTS.pond_feed),
    pond_fish: normalizeFish(src.pond_fish)
  }
}

export function readLocalPrefs(): Partial<Config> {
  try {
    if (typeof localStorage === 'undefined') return {}
    const raw = localStorage.getItem(LOCAL_PREFS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as Partial<Config>
  } catch {
    return {}
  }
}

export function writeLocalPrefs(prefs: Partial<Config>) {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(LOCAL_PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // ignore storage errors
  }
}

export function clearLocalPrefs() {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.removeItem(LOCAL_PREFS_KEY)
  } catch {
    // ignore
  }
}

export function hydrateConfig(siteConfig: SiteConfig | null): Config {
  const serverOpts = (siteConfig?.theme_options ?? {}) as Record<string, unknown>
  const local = readLocalPrefs() as Record<string, unknown>
  return sanitizeConfig({ ...serverOpts, ...local })
}

export async function persistConfigToServer(
  cfg: Config,
  siteConfig: SiteConfig | null,
  baseUrl?: string
) {
  const payload: GlyphscapeThemeOptions = { ...cfg }
  return saveThemeOptions(payload, Boolean(siteConfig?.turnstile_enabled), baseUrl)
}
