import { lazy, startTransition, Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { flushSync } from "react-dom"
import { PrivateAuthGate, TurnstileGate, WsTimeoutModal } from "@/components/AuthGates"
import { LiveStatus } from "@/components/LiveStatus"
import { maxProbeLines, PingConfig, usePingRanks } from "@/components/CardPing"
import { EmptyState } from "@/components/EmptyState"
import { BackIcon, DoorIcon, RippleIcon, SearchIcon } from "@/components/icons"
import { Hero } from "@/components/Hero"
import { NodeHead } from "@/components/NodeCard"
import { NodeList } from "@/components/NodeList"
import { SceneStage } from "@/components/SceneStage"
import { SettingsMenu } from "@/components/SettingsMenu"
import { SceneMenu, ThemeMenu, type SceneChoice, type ThemeChoice } from "@/components/ThemeMenu"
import { TipLayer } from "@/components/Tip"
import { Card } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useCfsmNodes, type Node } from "@/lib/api"
import { loadSiteConfigsOnce, verifyTurnstileToken, type SiteConfigEntry } from "@/lib/cfsmApi"
import { getAdminEntryUrl, getApiBases } from "@/lib/cfsmConfig"
import { t, tk, useLanguage } from "@/lib/i18n"
import {
  clearLocalPrefs,
  DEFAULTS,
  hydrateConfig,
  persistConfigToServer,
  sanitizeConfig,
  writeLocalPrefs,
  type Config
} from "@/lib/config"
import { isSortKey, narrow, NO_FILTERS, type Filters } from "@/lib/filter"
import { applyPalette, applyScene, transitionPalette } from "@/lib/palette"
import { preloadPond } from "@/lib/pond"
import { preloadRealm } from "@/lib/realm"
import { useRates } from "@/lib/rates"
import { buildHashUrl, type DetailTab } from "@/lib/route"
import { sceneIcon, sceneOff } from "@/lib/sceneIcons"
import { resolveCustomSiteLogo, syncDocumentFavicon } from "@/lib/siteLogo"
import { DailyTrafficConfig } from "@/lib/todayTraffic"
import { cn } from "@/lib/utils"
import type { SiteConfig } from "@/types/cfsm"

const NO_NODES: readonly Node[] = []

function syncTitle(nodeName: string | undefined, siteName: string | undefined) {
  document.title = [nodeName, siteName || "CF Server Monitor"].filter(Boolean).join(" · ")
}

type DetailComponent = typeof import("@/components/NodeDetail").NodeDetail
let detailReady: DetailComponent | null = null
let detailRequest: Promise<{ default: DetailComponent }> | null = null
const loadDetail = () =>
  (detailRequest ??= import("@/components/NodeDetail").then((m) => {
    detailReady = m.NodeDetail
    return { default: m.NodeDetail }
  }))
const LazyDetail = lazy(loadDetail)
const prefetchDetail = () => {
  void loadDetail()
}

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // ignore storage errors
  }
}
function removeStored(key: string) {
  try {
    localStorage.removeItem(key)
  } catch {
    // ignore storage errors
  }
}

function revealCharts(smooth: boolean) {
  const area = document.getElementById("node-latency-chart") || document.getElementById("node-charts")
  if (!area) return false
  const top = area.getBoundingClientRect().top
  if (top > innerHeight * 0.45) area.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "instant" })
  return true
}
function revealChartsSoon() {
  const until = performance.now() + 1500
  const look = () => {
    if (!revealCharts(true) && performance.now() < until) requestAnimationFrame(look)
  }
  requestAnimationFrame(look)
}

function parseHashRoute(): { id: string | null; tab: DetailTab; invalid: boolean } {
  const hash = location.hash || ""
  const cleanHash = hash.startsWith("#") ? hash.slice(1) : hash
  const [hashPath, hashQuery] = cleanHash.split("?")
  const hasHashPath = cleanHash.length > 0
  const match = hasHashPath
    ? hashPath.match(/^\/?server\/([^/?#]+)/) || hashPath.match(/^\/?node\/([^/?#]+)/)
    : location.pathname.match(/^\/(?:server|node)\/([^/?#]+)/)
  let id: string | null = null
  let invalid = false
  if (match) {
    try {
      id = decodeURIComponent(match[1])
    } catch {
      invalid = true
    }
  }
  const params = new URLSearchParams(hashQuery || location.search)
  const tab: DetailTab = id !== null && params.get("tab") === "latency" ? "latency" : "resources"
  return { id, tab, invalid }
}

const MOTION = matchMedia("(prefers-reduced-motion: reduce)")
let landed: (() => void) | null = null
let swapSeq = 0
let swapTimer: ReturnType<typeof setTimeout> | undefined
function swapPage(change: () => void) {
  if (landed) {
    const prev = landed
    landed = null
    clearTimeout(swapTimer)
    prev()
  }
  if (typeof document.startViewTransition !== "function" || MOTION.matches || document.hidden) {
    startTransition(change)
    return
  }
  const root = document.documentElement
  const seq = ++swapSeq
  root.classList.add("route-swap")
  const swap = document.startViewTransition(
    () =>
      new Promise<void>((resolve) => {
        const finish = () => {
          if (landed === finish) landed = null
          clearTimeout(swapTimer)
          resolve()
        }
        landed = finish
        startTransition(change)
        swapTimer = setTimeout(finish, 350)
      }),
  )
  void swap.ready.catch(() => {})
  void swap.updateCallbackDone.catch(() => {})
  void swap.finished.catch(() => {}).finally(() => {
    if (seq === swapSeq) root.classList.remove("route-swap")
  })
}

function useNodeRoute() {
  const [route, setRoute] = useState(parseHashRoute)
  const current = useRef(route)
  const listScroll = useRef(0)
  const opened = useRef<string | null>(null)
  const arrive = useRef<{ top: number; focus: string | null | "title"; charts?: boolean } | null>(null)

  useEffect(() => {
    const sync = () => {
      const next = parseHashRoute()
      current.current = next
      swapPage(() => setRoute(next))
    }
    addEventListener("hashchange", sync)
    addEventListener("popstate", sync)
    return () => {
      removeEventListener("hashchange", sync)
      removeEventListener("popstate", sync)
    }
  }, [])

  useLayoutEffect(() => {
    if (landed) {
      const done = landed
      landed = null
      queueMicrotask(done)
    }
    const next = arrive.current
    if (!next) return
    arrive.current = null
    scrollTo(0, next.top)
    if (next.charts && !revealCharts(false)) revealChartsSoon()
    const target =
      next.focus === "title"
        ? (next.charts && (document.getElementById("node-latency-chart") || document.getElementById("node-tab-detail"))) || document.querySelector<HTMLElement>("h1")
        : next.focus === null
          ? null
          : document.querySelector<HTMLElement>(`[data-node="${CSS.escape(next.focus)}"]`)
    if (target) {
      if (target.tagName === "H1" && !target.hasAttribute("tabindex")) target.tabIndex = -1
      target.focus({ preventScroll: true })
    }
  }, [route.id, route.tab])

  const go = useCallback((next: string | null, tab: DetailTab = "resources") => {
    const from = current.current.id
    const targetHash = buildHashUrl(next, tab)
    if (next !== null && from === null) {
      listScroll.current = scrollY
      opened.current = next
    }
    if (location.hash !== targetHash) history.pushState({}, "", targetHash)
    const back = next === null && from !== null
    arrive.current = {
      top: back ? listScroll.current : 0,
      focus: next === null ? (back ? opened.current : null) : "title",
      charts: next !== null && tab === "latency",
    }
    const target = { id: next, tab: next === null ? ("resources" as const) : tab, invalid: false }
    current.current = target
    swapPage(() => setRoute(target))
  }, [])

  const setTab = useCallback((tab: DetailTab) => {
    const id = current.current.id
    if (id === null || current.current.tab === tab) return
    const targetHash = buildHashUrl(id, tab)
    if (location.hash !== targetHash) history.replaceState({}, "", targetHash)
    const next = { id, tab, invalid: false }
    current.current = next
    setRoute(next)
  }, [])

  useEffect(() => {
    const opening = current.current
    if (opening.id !== null && opening.tab === "latency" && scrollY === 0) revealChartsSoon()
  }, [])

  return [route.id, route.tab, route.invalid, go, setTab] as const
}

const DARK_MEDIA = matchMedia("(prefers-color-scheme: dark)")

function useTheme(mode: Config["color_mode"] | null) {
  const [saved, setSaved] = useState(() => stored("theme"))
  const [remembered] = useState(() => stored("glyphscape:mode"))
  const system = useSyncExternalStore(
    (notify) => {
      DARK_MEDIA.addEventListener("change", notify)
      return () => DARK_MEDIA.removeEventListener("change", notify)
    },
    () => DARK_MEDIA.matches,
  )
  const site = mode ?? remembered
  const dark = saved ? saved === "dark" : site === "dark" || (site !== "light" && system)

  useEffect(() => applyPalette(dark), [dark])
  useEffect(() => {
    if (mode) store("glyphscape:mode", mode)
  }, [mode])

  const choice: ThemeChoice = saved === "light" || saved === "dark" ? saved : "auto"
  return [
    dark,
    choice,
    (next: ThemeChoice, at: { x: number; y: number }) => {
      const value = next === "auto" ? null : next
      if (value) store("theme", value)
      else {
        try {
          localStorage.removeItem("theme")
        } catch {
          // ignore
        }
      }
      const nextDark = value ? value === "dark" : site === "dark" || (site !== "light" && system)
      if (nextDark === dark) return setSaved(value)
      transitionPalette(nextDark, at, () => flushSync(() => setSaved(value)))
    },
  ] as const
}

export default function App() {
  const [configLoading, setConfigLoading] = useState(true)
  const [configError, setConfigError] = useState<string | null>(null)
  const [sites, setSites] = useState<SiteConfigEntry[]>([])
  const [authRequired, setAuthRequired] = useState(false)
  const [turnstileRequired, setTurnstileRequired] = useState(false)
  const [wsTimedOut, setWsTimedOut] = useState(false)
  const [wsPausedByTimeout, setWsPausedByTimeout] = useState(false)

  const [config, setConfig] = useState<Config>(() => sanitizeConfig(DEFAULTS))

  const applySiteEntries = useCallback((entries: SiteConfigEntry[]) => {
    setSites(entries)
    const primary = entries.find((e) => e.config)?.config ?? null
    if (!primary) {
      const errEntry = entries.find((e) => e.error)
      setConfigError(errEntry?.error || tk("无法连接到 CF-Server-Monitor 后端"))
      return
    }
    setConfigError(null)
    setConfig(hydrateConfig(primary))

    const authorized = entries.some((e) => Boolean(e.config?.authorization))
    const allPublic = entries.every((e) => e.config?.is_public !== false)
    const needsAuth = !allPublic && !authorized
    const needsTurnstile = entries.some(
      (e) => Boolean(e.config?.turnstile_enabled) && !e.config?.verified && !e.config?.authorization
    )
    setAuthRequired(needsAuth)
    setTurnstileRequired(needsTurnstile)
  }, [])

  const initConfigs = useCallback(async () => {
    setConfigLoading(true)
    setConfigError(null)
    try {
      const entries = await loadSiteConfigsOnce()
      applySiteEntries(entries)
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : tk("加载站点配置失败"))
    } finally {
      setConfigLoading(false)
    }
  }, [applySiteEntries])

  useEffect(() => {
    void initConfigs()
    const runIdle = () => {
      void loadDetail()
      preloadPond()
      preloadRealm()
    }
    if (typeof requestIdleCallback === "function") {
      const id = requestIdleCallback(runIdle, { timeout: 1500 })
      return () => cancelIdleCallback(id)
    }
    const timer = setTimeout(runIdle, 600)
    return () => clearTimeout(timer)
  }, [initConfigs])

  const primaryConfig: SiteConfig | null = useMemo(
    () => sites.find((e) => e.config)?.config ?? null,
    [sites],
  )
  // Follows the admin panel's language. Hero and the list are keyed on it so their
  // memoised components re-read `t`; everything else re-renders with App.
  const { lang, pref: langPref, foreign: langForeign, choose: chooseLang } = useLanguage(primaryConfig?.default_language)
  const authorized = useMemo(
    () => sites.some((e) => Boolean(e.config?.authorization)),
    [sites],
  )
  const turnstileSiteKey = useMemo(
    () => sites.find((e) => e.config?.turnstile_site_key)?.config?.turnstile_site_key ?? "",
    [sites],
  )

  const handleTurnstileVerified = useCallback(async (token: string) => {
    const entries = await verifyTurnstileToken(token)
    applySiteEntries(entries)
  }, [applySiteEntries])

  const handleUnauthorized = useCallback(() => {
    setAuthRequired(true)
  }, [])

  const handleForbidden = useCallback(() => {
    setTurnstileRequired(true)
  }, [])

  const handleWsTimeout = useCallback(() => {
    setWsTimedOut(true)
    setWsPausedByTimeout(true)
  }, [])

  const canFetchServers = !configLoading && !configError && !!primaryConfig && !authRequired && !turnstileRequired
  const [open, detailTab, invalidRoute, go, setDetailTab] = useNodeRoute()

  const { nodes, error, wsDown, siteStatuses, resumeWs, retryWs, reloadNow, retryLoad, retrySite } = useCfsmNodes({
    ready: canFetchServers,
    sites,
    primaryConfig,
    openNodeId: open,
    wsPausedByTimeout,
    onAuthError: handleUnauthorized,
    onTurnstileError: handleForbidden,
    onWsTimeout: handleWsTimeout,
    lang,
  })

  const [dark, themeChoice, pickTheme] = useTheme(config.color_mode)
  const [shown, setShown] = useState(() => stored("glyphscape:pond") !== "off")
  const [pickedScene, setPickedScene] = useState(() => stored("glyphscape:scene"))
  const [siteScene] = useState(() => stored("glyphscape:scene-site"))
  const scene: "pond" | "wraith" =
    pickedScene === "pond" || pickedScene === "wraith"
      ? pickedScene
      : configLoading && siteScene === "wraith"
        ? "wraith"
        : config.scene

  useEffect(() => {
    if (!configLoading) store("glyphscape:scene-site", config.pond ? config.scene : "off")
  }, [configLoading, config.pond, config.scene])

  const pickScene = (choice: SceneChoice) => {
    if (choice === "off") {
      store("glyphscape:pond", "off")
      return setShown(false)
    }
    store("glyphscape:pond", "on")
    store("glyphscape:scene", choice)
    setShown(true)
    setPickedScene(choice)
  }

  const activeScene: SceneChoice = sceneOff(shown, configLoading, config.pond, siteScene) ? "off" : scene
  const listRef = useRef<HTMLElement>(null)
  const footRef = useRef<HTMLElement>(null)
  const listTop = useRef<{ scene: SceneChoice; top: number } | null>(null)
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const top = list.getBoundingClientRect().top + scrollY
    const was = listTop.current
    listTop.current = { scene: activeScene, top }
    if (!was || was.scene === activeScene || Math.abs(was.top - top) < 1) return
    if (MOTION.matches) return
    const from = `translateY(${was.top - top}px)`
    for (const el of [list, footRef.current]) {
      el?.animate([{ transform: from }, { transform: "none" }], { duration: 560, easing: "cubic-bezier(0.37, 0, 0.63, 1)" })
    }
  })

  const sceneSeen = useRef(false)
  useEffect(() => {
    applyScene(activeScene === "wraith", sceneSeen.current)
    sceneSeen.current = true
  }, [activeScene])

  const sceneIconHref = sceneIcon(activeScene)
  const customLogoHref = resolveCustomSiteLogo(primaryConfig)
  const hasCustomLogo = Boolean(customLogoHref)
  const [logoFailed, setLogoFailed] = useState(false)
  useEffect(() => setLogoFailed(false), [customLogoHref])
  const headerLogoHref = !logoFailed && customLogoHref ? customLogoHref : sceneIconHref
  useEffect(
    () => syncDocumentFavicon(customLogoHref ?? sceneIconHref, hasCustomLogo),
    [customLogoHref, sceneIconHref, hasCustomLogo],
  )

  const rates = useRates(!configLoading && config.live_rates)

  // The most latency lines any card draws (after the probe filter). A number, so the
  // 1 s WS refresh of `nodes` leaves the ping settings below alone unless it moves.
  const probeLines = useMemo(() => maxProbeLines(nodes ?? [], config.ping_probes), [nodes, config.ping_probes])

  const pingSettings = useMemo(
    () => ({
      show: config.show_ping,
      probes: config.ping_probes,
      layout: config.ping_layout,
      hours: primaryConfig?.latency_window?.hours ?? 2,
      style: config.ping_style,
      // `auto` only fills the slot when some card actually has latency to line up with.
      emptyMode:
        config.empty_ping_mode === "auto"
          ? probeLines > 0 ? "info" as const : "compact" as const
          : config.empty_ping_mode,
      ghostLines: probeLines || 3,
    }),
    [config.show_ping, config.ping_probes, config.ping_layout, config.ping_style, config.empty_ping_mode, probeLines, primaryConfig?.latency_window?.hours],
  )

  const dailyTrafficSettings = useMemo(
    () => ({
      enabled: config.show_daily_traffic,
      turnstileEnabled: Boolean(primaryConfig?.turnstile_enabled),
    }),
    [config.show_daily_traffic, primaryConfig?.turnstile_enabled],
  )

  const [filters, setFilters] = useState<Filters>(() => {
    const sort = stored("glyphscape:sort")
    return { ...NO_FILTERS, sort: isSortKey(sort) ? sort : "default" }
  })
  useEffect(() => store("glyphscape:sort", filters.sort), [filters.sort])

  const [layout, setLayout] = useState<"cards" | "table">(() => (stored("glyphscape:view") === "table" ? "table" : "cards"))
  useEffect(() => store("glyphscape:view", layout), [layout])

  const sorted = useMemo(
    () => [...(nodes ?? [])].sort((a, b) => a.sort - b.sort || a.id.localeCompare(b.id)),
    [nodes],
  )
  const selected = sorted.find((n) => n.id === open || n.rawId === open)
  const effectiveSort = filters.sort === "ping" && !config.show_ping ? "default" : filters.sort
  const effectiveGroup = config.show_groups ? filters.group : null
  const pingRanks = usePingRanks(sorted, effectiveSort === "ping" && open === null, pingSettings)
  const query = useDeferredValue(filters.query)
  const view = useMemo(
    () => narrow(sorted, { ...filters, group: effectiveGroup, sort: effectiveSort, query }, pingRanks),
    [sorted, filters, effectiveGroup, effectiveSort, query, pingRanks],
  )
  const overview = useMemo(
    () => (query ? narrow(sorted, { ...filters, group: effectiveGroup, sort: effectiveSort, query: "" }, pingRanks).shown : view.shown),
    [sorted, filters, effectiveGroup, effectiveSort, query, pingRanks, view.shown],
  )
  const pickRegion = useCallback((region: string | null) => setFilters((f) => ({ ...f, region })), [])

  useEffect(() => {
    if (!config.show_groups && filters.group !== null) {
      setFilters((f) => ({ ...f, group: null }))
      return
    }
    if (nodes && config.show_groups && (view.group !== filters.group || view.region !== filters.region)) {
      setFilters({ ...filters, group: view.group, region: view.region })
    }
  }, [nodes, config.show_groups, view.group, view.region, filters])

  useEffect(() => syncTitle(selected?.name, primaryConfig?.site_title), [selected?.name, primaryConfig?.site_title])

  const updateLocalConfig = useCallback((patch: Partial<Config>) => {
    if (patch.scene !== undefined || patch.pond !== undefined) {
      removeStored("glyphscape:scene")
      removeStored("glyphscape:pond")
      setPickedScene(null)
      setShown(true)
    }
    setConfig((prev) => {
      const next = sanitizeConfig({ ...prev, ...patch })
      writeLocalPrefs(next)
      return next
    })
  }, [])

  const handleSaveServerConfig = useCallback(async () => {
    const primaryBase = getApiBases()[0]
    const res = await persistConfigToServer(config, primaryConfig, primaryBase)
    if (res.status === 200 && res.data) {
      const savedOpts = res.data.theme_options
      setSites((prev) =>
        prev.map((entry) =>
          entry.config && (entry.baseUrl === primaryBase || entry.config === primaryConfig)
            ? { ...entry, config: { ...entry.config, theme_options: savedOpts } }
            : entry,
        ),
      )
      return { ok: true, message: tk("已保存至服务端") }
    }
    return { ok: false, message: res.error || tk("保存失败（需要管理员权限）") }
  }, [config, primaryConfig])

  const handleResetLocalConfig = useCallback(() => {
    clearLocalPrefs()
    removeStored("glyphscape:scene")
    removeStored("glyphscape:pond")
    setPickedScene(null)
    setShown(true)
    setConfig(hydrateConfig(primaryConfig))
  }, [primaryConfig])

  const headRef = useRef<HTMLDivElement>(null)

  const resumeLive = () => {
    setWsTimedOut(false)
    setWsPausedByTimeout(false)
    void reloadNow()
    resumeWs()
  }

  if (configLoading) {
    return (
      <div className="relative isolate grid min-h-svh place-items-center p-6 text-sm text-muted-foreground">
        <span>{t("加载中…")}</span>
      </div>
    )
  }

  if (configError && !primaryConfig) {
    return (
      <div className="relative isolate grid min-h-svh place-items-center p-6">
        <EmptyState alert title={t("状态页加载失败")} action={{ label: t("重试"), onClick: () => void initConfigs() }}>
          {t(configError)}
        </EmptyState>
      </div>
    )
  }

  const primary = config.primary_currency
  const Detail = detailReady ?? LazyDetail
  const notice = config.notice.trim()
  const adminUrl = getAdminEntryUrl(getApiBases()[0])
  const failedSites = siteStatuses.filter((s) => !s.ok)
  const okSitesCount = siteStatuses.length - failedSites.length

  return (
    <PingConfig value={pingSettings}>
      <DailyTrafficConfig value={dailyTrafficSettings}>
      <div className="flex min-h-svh flex-col">
        <TipLayer />
        <WsTimeoutModal
          open={wsTimedOut}
          onContinue={resumeLive}
          onStayStatic={() => {
            setWsTimedOut(false)
          }}
        />
        {canFetchServers && (
          <LiveStatus down={wsDown} paused={wsPausedByTimeout && !wsTimedOut} onRetry={retryWs} onResume={resumeLive} />
        )}

        {open === null && canFetchServers && (
          <a
            href="#nodes"
            onClick={(e) => {
              e.preventDefault()
              const list = document.getElementById("nodes")
              list?.focus({ preventScroll: true })
              list?.scrollIntoView({ block: "start" })
            }}
            className="sr-only rounded-full border bg-popover px-4 py-2 text-sm shadow-sm outline-none focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {t("跳到节点列表")}
          </a>
        )}

        <div ref={headRef} className={cn("scene-band relative isolate", activeScene === "wraith" && "tall-scene")}>
          {canFetchServers && (
            <SceneStage hostRef={headRef} scene={activeScene} feed={config.pond_feed} fish={config.pond_fish} />
          )}
          <header className="relative z-20 mx-auto flex w-full max-w-[1320px] items-center gap-1 px-4 py-4 sm:px-6">
            <button
              data-pond-avoid=""
              data-pond-dim="box"
              data-sky-dim=""
              className="mr-auto flex min-w-0 items-center gap-2.5 font-semibold transition-opacity hover:opacity-70"
              onClick={() => go(null)}
            >
              <img
                src={headerLogoHref}
                alt=""
                onError={hasCustomLogo && !logoFailed ? () => setLogoFailed(true) : undefined}
                className="size-5 shrink-0 rounded-[4px] object-contain"
              />
              <span className="truncate text-[15px]">{primaryConfig?.site_title || "CF Server Monitor"}</span>
            </button>
            <div data-pond-avoid="" data-pond-dim="box" data-sky-dim="" className="flex shrink-0 items-center gap-1">
              <a
                href={adminUrl}
                className="inline-flex h-10 items-center gap-1.5 rounded-full px-3 text-sm whitespace-nowrap sm:h-8 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              >
                <DoorIcon className="size-4" />
                {authorized ? t("后台") : t("登录")}
              </a>
              <span className="mx-1 h-4 w-px bg-border" aria-hidden />
              {config.pond && canFetchServers && (
                <SceneMenu choice={shown ? scene : "off"} scene={scene} onPick={pickScene} />
              )}
              <ThemeMenu choice={themeChoice} onPick={pickTheme} />
              {canFetchServers && (
                <SettingsMenu
                  config={config}
                  nodes={nodes ?? NO_NODES}
                  authorized={authorized}
                  onUpdate={updateLocalConfig}
                  onSaveServer={handleSaveServerConfig}
                  onResetLocal={handleResetLocalConfig}
                  lang={langPref}
                  langForeign={langForeign}
                  onLang={chooseLang}
                />
              )}
            </div>
          </header>

          {canFetchServers && notice && (
            <div className="relative mx-auto w-full max-w-[1320px] px-4 sm:px-6">
              <Card className="items-start gap-2.5 bg-card px-4 py-3 text-sm">
                <RippleIcon className="mt-0.5 size-4 shrink-0 text-marker" />
                <p className="min-w-0 leading-relaxed break-words whitespace-pre-wrap">{notice}</p>
              </Card>
            </div>
          )}

          {canFetchServers && (
            open !== null ? (
              selected ? <NodeHead key={lang} node={selected} onBack={() => go(null)} /> : <div className="h-28" />
            ) : invalidRoute ? (
              <div className="h-20" />
            ) : !nodes ? (
              <div className="h-[22rem]" />
            ) : (
              <Hero
                key={lang}
                nodes={overview}
                scope={view.inGroup}
                region={view.region}
                onRegion={pickRegion}
                onOpen={go}
                summary={config.show_summary}
                globe={config.show_globe}
                cost={config.show_price && config.show_cost && sorted.some((n) => n.price > 0)}
                rates={rates}
                primary={primary}
                peak={config.hero_peak}
              />
            )
          )}
        </div>

        {/* Keyed on the language, like Hero above: their memoised parts re-read `t` on a switch.
            The header is not, so the settings panel stays open while the language changes. */}
        <main key={lang} ref={listRef} id="nodes" tabIndex={-1} className="mx-auto w-full max-w-[1320px] flex-1 scroll-mt-4 space-y-5 px-4 pb-10 outline-none sm:px-6">
          {authRequired ? (
            <PrivateAuthGate apiBase={getApiBases()[0]} />
          ) : turnstileRequired ? (
            <TurnstileGate
              siteKey={turnstileSiteKey}
              dark={dark}
              onVerified={handleTurnstileVerified}
            />
          ) : invalidRoute ? (
            <div className="py-10">
              <EmptyState icon={SearchIcon} title={t("链接无效")} action={{ label: t("返回全部节点"), onClick: () => go(null), icon: BackIcon }}>
                {t("当前节点地址格式不正确，请返回节点列表重新选择。")}
              </EmptyState>
            </div>
          ) : !nodes && error ? (
            <div className="py-10">
              <EmptyState alert title={t("加载节点列表失败")} action={{ label: t("重试"), onClick: () => void retryLoad() }}>
                {error !== tk("加载节点列表失败") && t(error)}
              </EmptyState>
            </div>
          ) : (
            <>
              {error && <p className="text-sm text-destructive">{t(error)}</p>}
              {nodes && failedSites.length > 0 && (
                <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warn/40 bg-warn/10 px-3.5 py-2.5 text-xs">
                  <div className="min-w-0 space-y-1">
                    <div className="font-medium text-foreground">
                      {t("已获取 {ok}/{total} 个站点", { ok: okSitesCount, total: siteStatuses.length })}
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                      {failedSites.map((site) => {
                        const siteLabel = site.baseUrl ? site.baseUrl.replace(/^https?:\/\//, "") : t("当前站点")
                        return (
                          <span key={site.baseUrl || "same-origin"} className="inline-flex items-center gap-1.5">
                            <span>{siteLabel}</span>
                            <span>·</span>
                            <span>{t(site.error || tk("加载节点列表失败"))}</span>
                            {site.stale && <span className="text-warn">({t("保留上次数据，已移出实时汇总")})</span>}
                            <button
                              type="button"
                              onClick={() => void retrySite(site.baseUrl)}
                              className="cursor-pointer font-medium text-foreground underline underline-offset-2 hover:opacity-80"
                            >
                              {t("重试")}
                            </button>
                          </span>
                        )
                      })}
                    </div>
                  </div>
                </div>
              )}

              {open !== null ? (
                !nodes ? (
                  <Skeleton className="h-96" />
                ) : selected ? (
                  <Card className="flex-col bg-card p-4 sm:p-6">
                    <Suspense fallback={<Skeleton className="h-[34rem]" />}>
                      <Detail
                        node={selected}
                        allowLongHistory={authorized}
                        price={config.show_price}
                        rates={rates}
                        primary={primary}
                        turnstileEnabled={Boolean(primaryConfig?.turnstile_enabled)}
                        onUnauthorized={handleUnauthorized}
                        onForbidden={handleForbidden}
                        tab={detailTab}
                        onTab={setDetailTab}
                      />
                    </Suspense>
                  </Card>
                ) : (
                  <div className="py-10">
                    <EmptyState icon={SearchIcon} title={t("找不到这个节点")} action={{ label: t("返回全部节点"), onClick: () => go(null), icon: BackIcon }}>
                      {t("它可能已被删除，或当前无权查看。")}
                    </EmptyState>
                  </div>
                )
              ) : !nodes ? (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {[0, 1, 2].map((i) => (
                    <Skeleton key={i} className="h-72" />
                  ))}
                </div>
              ) : (
                <NodeList
                  nodes={sorted}
                  groups={view.groups}
                  ungrouped={view.ungrouped}
                  group={view.group}
                  shown={view.shown}
                  counts={view.counts}
                  filters={filters}
                  onFilters={setFilters}
                  onOpen={go}
                  onPrefetch={prefetchDetail}
                  toolbar={config.show_toolbar}
                  showGroups={config.show_groups}
                  price={config.show_price}
                  ping={config.show_ping}
                  rates={rates}
                  primary={primary}
                  view={layout}
                  onView={setLayout}
                />
              )}
            </>
          )}
        </main>

        <footer ref={footRef} className="mx-auto w-full max-w-[1320px] px-4 pt-4 pb-10 text-center text-xs text-muted-foreground sm:px-6">
          {config.footer.trim() && <p className="mb-1 break-words">{config.footer.trim()}</p>}
          <p>
            <a
              className="hover:text-foreground"
              href="https://github.com/huilang-me/CF-Server-Monitor/"
              target="_blank"
              rel="noreferrer"
              title={primaryConfig?.version ? `Version ${primaryConfig.version}` : "CF Server Monitor"}
            >
              Powered by CF Server Monitor
            </a>
            <span className="mx-1.5 opacity-50">·</span>
            <a className="hover:text-foreground" href="https://github.com/Sa3ura/cfsm-theme-glyphscape" target="_blank" rel="noreferrer">cfsm-theme-glyphscape</a>
            {" "}
            <span className="opacity-75">
              ({t("基于")}{" "}
              <a className="hover:text-foreground" href="https://github.com/Ethan2258/monitor-theme-Glyphscape" target="_blank" rel="noreferrer">Glyphscape</a>)
            </span>
          </p>
        </footer>
      </div>
      </DailyTrafficConfig>
    </PingConfig>
  )
}
