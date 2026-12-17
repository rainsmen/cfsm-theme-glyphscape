import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react"
import { Check, GripVertical, SlidersHorizontal } from "lucide-react"
import { ALL_PROBES, AUTO_PROBES, availableProbes, isProbeKey, probeTerms } from "@/components/CardPing"
import type { Node as MonitorNode } from "@/lib/api"
import type { Config } from "@/lib/config"
import { LANG_LABELS, LANGS, t, tk, type Lang } from "@/lib/i18n"
import { cn } from "@/lib/utils"

const BUTTON_CLS =
  "inline-flex size-10 items-center sm:size-8 justify-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-expanded:bg-secondary aria-expanded:text-foreground"

/** Matches `settings-out` in index.css; the panel unmounts after it, or at once without motion. */
const CLOSE_MS = 150

const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches

/** On/off switch whose thumb slides across; the whole row is its label. */
function Switch({ checked, onChange, label }: { checked: boolean; onChange: (next: boolean) => void; label: string }) {
  return (
    <label className="group/row flex cursor-pointer items-center justify-between gap-2">
      <span className="text-muted-foreground transition-colors group-hover/row:text-foreground">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className="group/switch relative inline-flex h-4 w-7 shrink-0 cursor-pointer items-center rounded-full bg-foreground/15 transition-colors duration-200 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-checked:bg-primary"
      >
        <span
          aria-hidden
          className="absolute left-0.5 size-3 rounded-full bg-card shadow-sm transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] group-aria-checked/switch:translate-x-3"
        />
      </button>
    </label>
  )
}

/**
 * Single choice from a few short options. The highlight is one element that slides
 * to the chosen option (equal-width columns, so its offset is index × 100 %).
 * Inline controls share one minimum width so their left edges line up down the
 * panel; `stack` puts the label above a full-width control, for four options.
 */
function Segmented<T extends string>({
  label,
  value,
  items,
  onChange,
  stack = false,
}: {
  label: string
  value: T
  items: readonly (readonly [T, string])[]
  onChange: (value: T) => void
  stack?: boolean
}) {
  // A value none of the items holds highlights nothing.
  const index = items.findIndex(([v]) => v === value)
  return (
    <div className={stack ? "space-y-1.5" : "flex items-center justify-between gap-2"}>
      <span className={cn("text-muted-foreground", stack ? "block" : "min-w-0 truncate")}>{label}</span>
      <div
        role="radiogroup"
        aria-label={label}
        className={cn("relative grid shrink-0 auto-cols-fr grid-flow-col rounded-md bg-secondary p-0.5", stack ? "w-full" : "min-w-42")}
      >
        <span
          aria-hidden
          className={cn("settings-thumb absolute top-0.5 bottom-0.5 left-0.5", index < 0 && "opacity-0")}
          style={{ width: `calc((100% - 0.25rem) / ${items.length})`, transform: `translateX(${Math.max(0, index) * 100}%)` }}
        >
          {/* Inset 1px more inside its column (3px from the track in all), with the track's
              radius less that gap so the corners follow the track's curve. */}
          <span className="absolute inset-px rounded-[calc(var(--radius-md)-3px)] bg-card shadow-xs" />
        </span>
        {items.map(([val, lbl]) => (
          <button
            key={val}
            type="button"
            role="radio"
            aria-checked={value === val}
            onClick={() => onChange(val)}
            className={cn(
              "relative z-10 cursor-pointer rounded-sm px-1.5 py-0.5 text-[11px] whitespace-nowrap transition-colors duration-200 outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              value === val ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {lbl}
          </button>
        ))}
      </div>
    </div>
  )
}

/**
 * Which probes the cards draw, and in what order. Auto draws the first four, as
 * before; All every one; Pick the ones ticked. The list is laid out as the cards
 * are (two columns for the grid), the drawn lines first and numbered; drag a
 * line by its handle, or press the arrow keys on the handle, to move it. Stored
 * in `ping_probes` as keys in that order, with `*` after them for All (`*`
 * alone in the backend's order); a hand-written list of names still shows what
 * it matches.
 */
function ProbePicker({
  value,
  probes,
  layout,
  onChange,
}: {
  value: string
  probes: { key: string; name: string }[]
  layout: Config["ping_layout"]
  onChange: (value: string) => void
}) {
  const terms = probeTerms(value)
  const all = terms.includes(ALL_PROBES)
  const auto = terms.length === 0
  const keys = probes.map((p) => p.key)
  const keyOf = (term: string) => probes.find((p) => p.key === term.toLowerCase() || p.name === term)?.key
  const listed = [...new Set(terms.map(keyOf).filter((k): k is string => !!k))]
  // Keys picked earlier whose probe no node reports just now (turned off for a
  // while, nodes offline). They stay in the value, where they were, so an edit
  // made meanwhile does not unpick them or lose their place.
  const hidden = [...new Set(terms.filter((term) => term !== ALL_PROBES && !keyOf(term) && isProbeKey(term)))]
  // Hand-written names that match nothing: the cards fall back to the first three.
  const fallback = !auto && !all && !listed.length && !terms.every(isProbeKey)
  const order = auto
    ? keys.slice(0, AUTO_PROBES)
    : all
      ? [...listed, ...keys.filter((k) => !listed.includes(k))]
      : fallback
        ? keys.slice(0, 3)
        : listed

  const [dragging, setDragging] = useState<{ key: string; order: string[] } | null>(null)
  const shown = dragging?.order ?? order
  const chosen = new Set(shown)
  const byKey = new Map(probes.map((p) => [p.key, p]))
  const rest = keys.filter((k) => !chosen.has(k))
  const grid = layout === "grid"

  const listRef = useRef<HTMLDivElement>(null)
  const refocus = useRef<string | null>(null)
  const press = useRef<{ key: string; x: number; y: number; slots: { x: number; y: number }[] | null; order: string[] | null } | null>(null)
  const drag = useRef({ move: (_e: PointerEvent) => {}, end: (_commit: boolean) => {} })
  const stopDrag = useRef<(() => void) | null>(null)
  useEffect(() => () => stopDrag.current?.(), [])

  // Lines that change place slide there from where they were (FLIP), so a swap
  // across the two columns can be followed. Places are read relative to the list,
  // so scrolling the panel moves nothing, and read again just before each change,
  // so the panel scaling in as it opens does not count as a move. That read takes
  // a line still sliding where it is on screen, so a quick second move carries on
  // from there; after the change, a slide is stopped to read the line's new place.
  const places = useRef(new Map<string, { x: number; y: number }>())
  const measure = (settle: boolean, each: (el: HTMLElement, at: { x: number; y: number }) => void) => {
    const list = listRef.current
    if (!list) return
    const box = list.getBoundingClientRect()
    for (const el of list.querySelectorAll<HTMLElement>("[data-probe]")) {
      if (settle) el.getAnimations?.().forEach((a) => a.cancel())
      const r = el.getBoundingClientRect()
      each(el, { x: r.left - box.left, y: r.top - box.top })
    }
  }
  // Only a change made here slides: one from outside (a probe turning up over the
  // socket) would be measured against places read before a resize, say.
  const fresh = useRef(false)
  const remember = () => {
    fresh.current = true
    measure(false, (el, at) => places.current.set(el.dataset.probe!, at))
  }
  const placeKey = `${shown.join(",")}|${rest.join(",")}|${grid}`
  useLayoutEffect(() => {
    const slide = fresh.current && !reducedMotion()
    measure(true, (el, now) => {
      const was = places.current.get(el.dataset.probe!)
      places.current.set(el.dataset.probe!, now)
      if (!slide || !was || typeof el.animate !== "function") return
      const dx = was.x - now.x
      const dy = was.y - now.y
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 150, easing: "ease-out" })
    })
  }, [placeKey])
  // A change made here that moved nothing (a drag let go where the value already
  // has it) leaves no slide owed; clear the mark after every render, not only
  // after one that moved a line. A layout effect, as it runs at the commit: a
  // passive one could run late, just after the next change has set the mark.
  useLayoutEffect(() => {
    fresh.current = false
  })

  // A line moved by the keyboard is re-rendered elsewhere in the list; keep its handle focused.
  useEffect(() => {
    const key = refocus.current
    refocus.current = null
    if (key) listRef.current?.querySelector<HTMLElement>(`[data-probe="${key}"] [data-grip]`)?.focus()
  }, [value])

  // `list` with the hidden keys put back, each after the term it followed before.
  const withHidden = (list: string[]) => {
    const out = [...list]
    terms.forEach((term, i) => {
      if (!hidden.includes(term) || out.includes(term)) return // a key written twice goes back once
      let at = 0
      for (let j = i - 1; j >= 0; j--) {
        const prev = hidden.includes(terms[j]) ? terms[j] : keyOf(terms[j])
        const found = prev ? out.indexOf(prev) : -1
        if (found >= 0) {
          at = found + 1
          break
        }
      }
      out.splice(at, 0, term)
    })
    return out
  }

  const write = (list: string[], keepAll: boolean) => {
    remember()
    if (!list.length) return onChange("") // nothing picked goes back to Auto rather than leaving the cards bare
    const full = withHidden(list)
    if (keepAll) return onChange(full.join(",") === keys.join(",") ? ALL_PROBES : [...full, ALL_PROBES].join(","))
    onChange(full.join(","))
  }

  const toggle = (key: string) => write(chosen.has(key) ? order.filter((k) => k !== key) : [...order, key], false)

  const moved = (list: string[], key: string, to: number) => {
    const others = list.filter((k) => k !== key)
    return [...others.slice(0, to), key, ...others.slice(to)]
  }

  const onGripKey = (e: ReactKeyboardEvent, key: string) => {
    // Up and down move a whole row of the list, which is two lines in the grid.
    const row = grid ? 2 : 1
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -row, ArrowDown: row }[e.key] ?? 0
    if (!step) return
    e.preventDefault()
    const to = order.indexOf(key) + step
    if (to < 0 || to >= order.length) return
    refocus.current = key
    write(moved(order, key, to), all)
  }

  // The drawn lines' places are read when a drag starts, so a row that reflows
  // as the list changes does not make the target flicker back and forth. The
  // window follows the pointer, since React moves the dragged row in the DOM.
  useEffect(() => {
    drag.current = {
      move(e) {
        const p = press.current
        if (!p) return
        if (!p.slots) {
          if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 3) return
          p.slots = order.map((k) => {
            const r = listRef.current?.querySelector<HTMLElement>(`[data-probe="${k}"]`)?.getBoundingClientRect()
            return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: Infinity, y: Infinity }
          })
        }
        let to = 0
        let best = Infinity
        p.slots.forEach((slot, i) => {
          // Rows count for more than columns: a line goes to the row the pointer is on.
          const d = Math.abs(e.clientX - slot.x) + 3 * Math.abs(e.clientY - slot.y)
          if (d < best) [best, to] = [d, i]
        })
        const next = moved(order, p.key, to)
        if (p.order?.join(",") === next.join(",")) return
        p.order = next
        remember()
        setDragging({ key: p.key, order: next })
      },
      end(commit) {
        const p = press.current
        press.current = null
        if (commit && p?.order && p.order.join(",") !== order.join(",")) write(p.order, all)
        else if (p?.order) remember() // a cancelled drag slides back
        setDragging(null)
      },
    }
  })
  const onGripDown = (e: ReactPointerEvent, key: string) => {
    if (e.button !== 0 || order.length < 2) return
    e.preventDefault() // no text selection while dragging
    remember()
    stopDrag.current?.()
    press.current = { key, x: e.clientX, y: e.clientY, slots: null, order: null }
    const move = (ev: PointerEvent) => drag.current.move(ev)
    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      window.removeEventListener("pointercancel", cancel)
      stopDrag.current = null
      drag.current.end(commit)
    }
    const up = () => finish(true)
    const cancel = () => finish(false)
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
    window.addEventListener("pointercancel", cancel)
    stopDrag.current = cancel
  }

  const label = t("显示线路")
  const mode = auto ? "auto" : all ? "all" : "pick"
  const line = (key: string) => {
    const p = byKey.get(key)!
    const at = shown.indexOf(key)
    const on = at >= 0
    return (
      <div
        key={key}
        data-probe={key}
        className={cn(
          "flex min-w-0 items-center rounded-sm transition-[background-color,box-shadow,opacity] duration-150",
          on ? "bg-card shadow-xs" : "hover:bg-card/40",
          dragging?.key === key && "opacity-70 ring-1 ring-ring/50",
        )}
      >
        {on && order.length > 1 ? (
          <button
            type="button"
            data-grip
            aria-label={t("调整 {name} 的顺序，按方向键移动", { name: p.name })}
            aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
            onPointerDown={(e) => onGripDown(e, key)}
            onKeyDown={(e) => onGripKey(e, key)}
            className={cn(
              "flex h-6 w-4 shrink-0 touch-none items-center justify-center rounded-sm text-muted-foreground/70 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
              dragging?.key === key ? "cursor-grabbing" : "cursor-grab",
            )}
          >
            <GripVertical aria-hidden className="size-3" />
          </button>
        ) : (
          <span aria-hidden className="w-4 shrink-0" />
        )}
        <button
          type="button"
          role="checkbox"
          aria-checked={on}
          onClick={() => toggle(key)}
          className={cn(
            "flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-sm pr-1.5 text-left text-[11px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
            on ? "text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <span aria-hidden className="w-2.5 shrink-0 text-right text-[10px] text-muted-foreground tabular-nums">
            {on ? at + 1 : ""}
          </span>
          <span className="min-w-0 flex-1 truncate">{p.name}</span>
          <span
            aria-hidden
            className={cn(
              "flex size-3 shrink-0 items-center justify-center rounded-[3px] border transition-colors",
              on ? "border-primary bg-primary text-primary-foreground" : "border-foreground/25",
            )}
          >
            {on && <Check className="size-2.5" strokeWidth={3} />}
          </span>
        </button>
      </div>
    )
  }

  return (
    <div className="space-y-1.5">
      <Segmented
        label={label}
        value={mode}
        items={[
          ["auto", t("自动")],
          ["all", t("全部")],
          ["pick", t("自选")],
        ]}
        onChange={(m) => {
          if (m === mode) return // a second click on All keeps its order
          remember()
          if (m === "auto") onChange("")
          else if (m === "all") onChange(ALL_PROBES)
          else write(order, false)
        }}
      />
      <div ref={listRef} role="group" aria-label={label} className={cn("grid gap-0.5 rounded-md bg-secondary p-0.5", grid && "grid-cols-2")}>
        {shown.map(line)}
        {rest.length > 0 && shown.length > 0 && <span aria-hidden className={cn("mx-1 my-0.5 h-px bg-border", grid && "col-span-2")} />}
        {rest.map(line)}
      </div>
      {chosen.size > AUTO_PROBES && layout === "rows" && (
        <p className="text-[11px] text-muted-foreground/80">{t("{n} 条线路会让卡片变高，双列更省空间", { n: chosen.size })}</p>
      )}
    </div>
  )
}

/** One row of the panel, fading in a beat after the one above it. */
function Item({ i, children }: { i: number; children: ReactNode }) {
  return (
    <div className="settings-item" style={{ "--i": i } as CSSProperties}>
      {children}
    </div>
  )
}

/** The title over a group of related rows, ruled off from the group above. */
function Heading({ i, children }: { i: number; children: ReactNode }) {
  return (
    <Item i={i}>
      <h3 className="mt-1 border-t pt-3 text-[10px] font-medium tracking-wider text-muted-foreground/70">{children}</h3>
    </Item>
  )
}

type SwitchKey = { [K in keyof Config]: Config[K] extends boolean ? K : never }[keyof Config]

export function SettingsMenu({
  config,
  nodes,
  authorized,
  onUpdate,
  onSaveServer,
  onResetLocal,
  lang,
  langForeign = false,
  onLang,
}: {
  config: Config
  /** The nodes on the page, for the probes the line picker offers. */
  nodes: readonly MonitorNode[]
  authorized: boolean
  onUpdate: (patch: Partial<Config>) => void
  onSaveServer: () => Promise<{ ok: boolean; message: string }>
  onResetLocal: () => void
  /** The visitor's own language choice (`language_preference`), null when following the site. */
  lang: Lang | null
  /** The visitor's language is one the admin panel has and this theme shows as English: no choice is highlighted. */
  langForeign?: boolean
  onLang: (lang: Lang | null) => void
}) {
  // "closing" keeps the panel mounted while it plays its way out.
  const [phase, setPhase] = useState<"closed" | "open" | "closing">("closed")
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const open = phase === "open"

  const close = useCallback(() => {
    setPhase((p) => (p === "open" ? (reducedMotion() ? "closed" : "closing") : p))
  }, [])

  useEffect(() => {
    if (phase !== "closing") return
    // A timer rather than animationend alone: a hidden tab may never fire it.
    const t = window.setTimeout(() => setPhase("closed"), CLOSE_MS)
    return () => window.clearTimeout(t)
  }, [phase])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close()
    }
    document.addEventListener("mousedown", onDown)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDown)
      document.removeEventListener("keydown", onKey)
    }
  }, [open, close])

  const sceneSetting: "pond" | "wraith" | "off" = !config.pond ? "off" : config.scene
  // Worked out only while the panel shows; the nodes change every second.
  const probes = phase === "closed" ? [] : availableProbes(nodes)

  const handleSave = async () => {
    setSaving(true)
    setNotice(null)
    try {
      const res = await onSaveServer()
      setNotice(res.message)
    } finally {
      setSaving(false)
    }
  }

  let row = 0
  const switches = (list: readonly (readonly [SwitchKey, string])[]) =>
    list.map(([key, label]) => (
      <Item key={key} i={row++}>
        <Switch checked={config[key]} label={t(label)} onChange={(next) => onUpdate({ [key]: next })} />
      </Item>
    ))

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        aria-label={t("主题设置")}
        data-tip={open ? undefined : t("主题设置")}
        aria-expanded={open}
        onClick={() => {
          if (open) close()
          else {
            setNotice(null)
            setPhase("open")
          }
        }}
        className={BUTTON_CLS}
      >
        <SlidersHorizontal className={cn("size-4 transition-transform duration-300", open && "rotate-180")} />
      </button>

      {phase !== "closed" && (
        <div
          role="dialog"
          aria-label={t("主题偏好")}
          data-closing={phase === "closing" ? "" : undefined}
          className="settings-panel absolute top-full right-0 z-50 mt-2 max-h-[calc(100svh-5rem)] w-72 overflow-y-auto rounded-xl border bg-popover p-4 text-popover-foreground shadow-lg"
        >
          <Item i={row++}>
            <div className="mb-3 flex items-center justify-between border-b pb-2">
              <span className="text-xs font-medium">{t("字景 · 显示偏好")}</span>
              <button
                type="button"
                onClick={() => {
                  onResetLocal()
                  setNotice(tk("已恢复服务端默认设置"))
                }}
                className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground"
              >
                {t("重置本地")}
              </button>
            </div>
          </Item>

          <div className="space-y-2.5 text-xs">
            <Item i={row++}>
              <Segmented
                stack
                label={t("界面语言")}
                value={(langForeign ? "" : (lang ?? "site")) as Lang | "site"}
                items={[["site", t("跟随站点")], ...LANGS.map((code) => [code, LANG_LABELS[code]] as const)]}
                onChange={(val) => onLang(val === "site" ? null : val)}
              />
            </Item>

            <Heading i={row++}>{t("页面")}</Heading>
            {switches([
              ["show_summary", tk("显示页首总览")],
              ["show_globe", tk("显示点阵地球仪")],
              ["show_groups", tk("显示节点分组")],
              ["show_toolbar", tk("显示搜索与排序")],
              ["show_price", tk("显示节点价格与剩余")],
              ["show_cost", tk("显示总览月均支出")],
              ["show_daily_traffic", tk("显示当日流量估算")],
            ])}
            <Item i={row++}>
              <Segmented
                label={t("总览最高")}
                value={config.hero_peak}
                items={[["cpu", "CPU"], ["mem", t("内存")], ["net", t("带宽")]]}
                onChange={(val) => onUpdate({ hero_peak: val })}
              />
            </Item>
            <Item i={row++}>
              <Segmented
                label={t("主要货币")}
                value={config.primary_currency}
                items={[["CNY", "CNY"], ["USD", "USD"]]}
                onChange={(val) => onUpdate({ primary_currency: val })}
              />
            </Item>

            <Heading i={row++}>{t("三网延迟")}</Heading>
            {switches([["show_ping", tk("显示三网延迟")]])}
            <Item i={row++}>
              <Segmented
                label={t("延迟样式")}
                value={config.ping_style}
                items={[["blocks", t("色块")], ["chart", t("曲线")], ["compact", t("数值")]]}
                onChange={(val) => onUpdate({ ping_style: val })}
              />
            </Item>
            <Item i={row++}>
              <Segmented
                label={t("延迟排列")}
                value={config.ping_layout}
                items={[["rows", t("单列")], ["grid", t("双列")]]}
                onChange={(val) => onUpdate({ ping_layout: val })}
              />
            </Item>
            {probes.length > 0 && (
              <Item i={row++}>
                <ProbePicker value={config.ping_probes} probes={probes} layout={config.ping_layout} onChange={(val) => onUpdate({ ping_probes: val })} />
              </Item>
            )}
            <Item i={row++}>
              <Segmented
                stack
                label={t("无三网卡片")}
                value={config.empty_ping_mode}
                items={[["auto", t("自动")], ["compact", t("紧凑")], ["info", t("补位")], ["placeholder", t("占位")]]}
                onChange={(val) => onUpdate({ empty_ping_mode: val })}
              />
            </Item>

            <Heading i={row++}>{t("场景")}</Heading>
            <Item i={row++}>
              <Segmented
                label={t("默认场景")}
                value={sceneSetting}
                items={[["pond", t("锦鲤")], ["wraith", t("幽灵")], ["off", t("关闭")]]}
                onChange={(val) => onUpdate(val === "off" ? { pond: false } : { pond: true, scene: val })}
              />
            </Item>
            <Item i={row++}>
              <Segmented
                label={t("锦鲤数量")}
                value={config.pond_fish}
                items={[["auto", t("自动")], ["few", t("少")], ["many", t("多")]]}
                onChange={(val) => onUpdate({ pond_fish: val })}
              />
            </Item>
            {switches([["pond_feed", tk("池塘点击撒鱼食")]])}
          </div>

          {authorized && (
            <Item i={row++}>
              <div className="mt-3 border-t pt-3">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave()}
                  className="inline-flex h-8 w-full cursor-pointer items-center justify-center gap-2 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-[opacity,transform] hover:opacity-90 active:scale-[0.98] disabled:opacity-50"
                >
                  {saving && (
                    <span aria-hidden className="size-3 animate-spin rounded-full border-2 border-current border-r-transparent" />
                  )}
                  {saving ? t("保存中…") : t("保存为全站默认设置")}
                </button>
              </div>
            </Item>
          )}

          {notice && (
            <p key={notice} className="settings-notice mt-2 text-center text-[11px] text-muted-foreground">
              {t(notice)}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
