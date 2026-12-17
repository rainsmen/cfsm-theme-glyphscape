import { t, tk } from "./i18n.ts"

const UNITS = ["B", "KB", "MB", "GB", "TB", "PB"]

const unitOf = (n: number) => Math.min(Math.floor(Math.log(n) / Math.log(1024)), UNITS.length - 1)

/**
 * 1024-based, as VPS dashboards and `df` report bytes, but labelled MB/GB the way
 * `df -h` and hosting plans write them: no plan is sold as "1000 GiB", and the two
 * extra letters push the memory and traffic lines past their column.
 *
 * Three significant digits by default. Two decimals throughout would end the
 * card's lines in an ellipsis on a four-column grid; a pair sharing a unit
 * recovers them through pair() below.
 */
export function bytes(n: number, digits?: number): string {
  // `< 1` rather than `< 0`: a fraction of a byte puts `unitOf` at -1 and prints
  // "512 undefined".
  if (!n || n < 1) return "0 B"
  const i = unitOf(n)
  const v = n / 1024 ** i
  return `${v.toFixed(i === 0 ? 0 : (digits ?? (v >= 100 ? 0 : v >= 10 ? 1 : 2)))} ${UNITS[i]}`
}

/**
 * A "used / total" pair. Sharing a unit means writing it once, and those four
 * characters are what allow the two decimals: 111px against the 122px a card in
 * the four-column grid provides, where separate units require 132px. A pair
 * spanning two units has nothing to save and falls back to bytes().
 */
export function pair(used: number, total: number): string {
  if (used > 0 && total > 0 && unitOf(used) === unitOf(total)) {
    const i = unitOf(total)
    const f = (n: number) => (n / 1024 ** i).toFixed(i === 0 ? 0 : 2)
    return `${f(used)} / ${f(total)} ${UNITS[i]}`
  }
  return `${bytes(used)} / ${bytes(total)}`
}

/**
 * Axis ticks. Whole units are too coarse for a narrow band -- a disk at 3.2 GB
 * would draw 3 GB, 2 GB, 2 GB, 811 MB, 0 B, repeating a label -- so ticks under
 * three digits keep one decimal. Above that the next tick is a whole unit away
 * and the label must stay within the axis.
 */
export function axisBytes(v: number): string {
  if (!v || v < 0) return "0 B"
  return bytes(v, v / 1024 ** unitOf(v) >= 100 ? 0 : 1).replace(".0 ", " ")
}

export function rate(n: number): string {
  return `${bytes(n, 1)}/s`
}

/** Not capped: a plan used past its quota reads as 209%, not 100%. */
export function percent(used: number, total: number): number {
  return total > 0 ? (used / total) * 100 : 0
}

/**
 * A percentage with its unit set apart, "63.0 %" beside "120 ms" and "6 GB":
 * a no-break space keeps the sign from wrapping onto a line of its own.
 */
export function pct(figure: string | number): string {
  return `${figure}\u00a0%`
}

export function uptime(seconds: number): string {
  if (!seconds) return "—"
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return d > 0 ? t("{d} 天 {h} 小时", { d, h }) : h > 0 ? t("{h} 小时 {m} 分", { h, m }) : t("{m} 分", { m })
}

/** Whole days until a date, negative once it has passed. */
export function daysUntil(date?: string | null): number | null {
  if (!date) return null
  const target = new Date(`${date}T00:00:00`).getTime()
  if (Number.isNaN(target)) return null
  return Math.ceil((target - Date.now()) / 86400000)
}

const BJ_OFFSET_MS = 8 * 3_600_000

/** Start of today (00:00:00) in Beijing Time (UTC+8) as a Unix epoch ms timestamp. */
export function beijingDayStartMs(nowMs = Date.now()): number {
  const bj = new Date(nowMs + BJ_OFFSET_MS)
  return Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), bj.getUTCDate()) - BJ_OFFSET_MS
}

/** Billing periods reset at midnight Beijing Time (UTC+8), clamped to the last day of short months. */
export function nextTrafficReset(day: number, now = new Date()): { date: string; days: number } | null {
  if (!Number.isInteger(day) || day < 1 || day > 31 || !Number.isFinite(now.getTime())) return null
  const bjNow = new Date(now.getTime() + BJ_OFFSET_MS)
  const year = bjNow.getUTCFullYear(), month = bjNow.getUTCMonth()
  const target = (m: number) =>
    Date.UTC(year, m, Math.min(day, new Date(Date.UTC(year, m + 1, 0)).getUTCDate())) - BJ_OFFSET_MS
  const thisMonth = target(month)
  const next = thisMonth > now.getTime() ? thisMonth : target(month + 1)
  return {
    date: new Date(next + BJ_OFFSET_MS).toISOString().slice(0, 10),
    days: Math.ceil((next - now.getTime()) / 86_400_000),
  }
}

/** Compact countdown, with the exact Beijing Time date available to the caller. */
export function trafficResetLabel(day: number): string {
  const reset = nextTrafficReset(day)
  return reset ? t("{n} 天后重置", { n: reset.days }) : day === 0 ? t("不重置") : ""
}

/**
 * No expiry and no traffic cap are both rendered as the absence of a ceiling.
 * U+221E rather than the emoji, which arrives as a coloured tile from whatever
 * font the visitor has; this inherits the text colour and size.
 */
/** A key: render it through `t(FOREVER)`. */
export const FOREVER = tk("不限")

const MONEY = new Map<string, Intl.NumberFormat>()

/**
 * A price as zh-CN writes it: ¥12.00, US$12.00, HK$12.00, JP¥1,200, and the code
 * ahead of the amount where the locale has no symbol, as in SGD 12.00. The
 * locale is fixed so the figure does not vary with the browser's language, and
 * so JPY reads JP¥, apart from CNY. Fractions stop at two places, the precision
 * the price is entered in, not at the currency's minor unit: rounding to whole
 * yen would show a price of 0.4 as JP¥0. A formatter costs about 100 µs to
 * build, hence one per currency.
 */
export function money(amount: number, currency: string): string {
  try {
    let format = MONEY.get(currency)
    if (!format) {
      format = new Intl.NumberFormat("zh-CN", { style: "currency", currency, maximumFractionDigits: 2 })
      MONEY.set(currency, format)
    }
    return format.format(amount)
  } catch {
    // Intl throws on anything but an ISO code: a symbol with no code here (`kr`).
    return `${currency} ${amount.toFixed(2)}`.trim()
  }
}

// Cycle names as `normalizeBillingCycle` (cfsmAdapter) leaves them; any other
// length is `<n>m`.
const NAMED_CYCLES: Record<string, number> = { monthly: 1, quarterly: 3, semiannual: 6, yearly: 12, biennial: 24, triennial: 36 }
const CYCLE_WORDS: Record<number, string> = { 1: tk("月付"), 3: tk("季付"), 6: tk("半年付"), 12: tk("年付") }

/** How a billing cycle reads: 月付, 5 年付, 18 个月付, 一次性. */
export function cycle(billing: string): string {
  if (billing === "once") return t("一次性")
  const months = NAMED_CYCLES[billing] ?? Number(/^(\d+)m$/.exec(billing)?.[1])
  if (!months) return billing
  const word = CYCLE_WORDS[months]
  return word ? t(word) : months % 12 ? t("{n} 个月付", { n: months }) : t("{n} 年付", { n: months / 12 })
}

// Built once: a clock is printed for every tick and every hovered bucket, and an
// Intl formatter constructed per call was once the largest single cost on the
// detail page -- 348 ms of a 1531 ms click-to-chart. The zone resolves once, which only an OS timezone change under
// an open tab would notice.
//
// They take epoch milliseconds, as Date does. The hub answers in seconds, which
// the charts convert as the rows arrive.
const HHMM = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" })

const MDHHMM = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
})

const MMDD = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit" })

const YMDHHMM = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
})

/**
 * Axis ticks for a window `hours` wide. Beyond a day a bare "14:00" recurs each
 * midnight and the axis no longer indicates which day it refers to.
 */
export function clockFor(hours: number): (ms: number) => string {
  return hours <= 24 ? HHMM.format : MDHHMM.format
}

/**
 * The label format for an axis carrying `ticks` over a window `hours` wide: the
 * date alone once every tick is a local midnight, where "00:00" beside each
 * would say nothing, and `clockFor` otherwise. Decided by the ticks rather than
 * the window, so a month dragged down to one day by the brush gets its times
 * back.
 */
export function tickClock(ticks: number[], hours: number): (ms: number) => string {
  const midnight = (t: number) => new Date(t).getHours() === 0 && new Date(t).getMinutes() === 0
  return ticks.length > 0 && ticks.every(midnight) ? MMDD.format : clockFor(hours)
}

/** A past moment as a clock: the time alone today, the date with it before, and the year too before this one. */
export function seenAt(ms: number, now = Date.now()): string {
  const [then, today] = [new Date(ms), new Date(now)]
  if (then.toDateString() === today.toDateString()) return HHMM.format(ms)
  return then.getFullYear() === today.getFullYear() ? MDHHMM.format(ms) : YMDHHMM.format(ms)
}

// Round chart windows, in hours: up to a week they are drawn from minute rows,
// past it from the hub's hourly tier.
const WINDOWS = [1, 6, 24, 168, 720, 2160]

/**
 * Legacy helper computing round windows up to `days` of history retention.
 */
export function windows(days: number): { hours: number; label: string }[] {
  const whole = Math.max(1, Math.floor(days)) * 24
  return [...WINDOWS.filter((h) => h * 1.25 <= whole), whole].map((hours) => ({
    hours,
    label: hours < 24 ? t("{n} 小时", { n: hours }) : hours === 8760 ? t("1 年") : t("{n} 天", { n: hours / 24 }),
  }))
}

const CFSM_SHORT_WINDOWS = [0.167, 0.5, 1, 6, 12, 24] as const
const CFSM_LONG_WINDOWS = [0.167, 0.5, 1, 6, 12, 24, 48, 96, 168] as const

export function cfsmWindows(allowLong: boolean): { hours: number; label: string }[] {
  const list = allowLong ? CFSM_LONG_WINDOWS : CFSM_SHORT_WINDOWS
  return list.map((hours) => {
    if (hours === 0.167) return { hours, label: t("{n} 分钟", { n: 10 }) }
    if (hours === 0.5) return { hours, label: t("{n} 分钟", { n: 30 }) }
    if (hours < 24) return { hours, label: t("{n} 小时", { n: hours }) }
    return { hours, label: t("{n} 天", { n: hours / 24 }) }
  })
}

const VENDOR_NAMES: [RegExp, string][] = [
  [/^Alibaba Cloud Linux(?:\s*\([^)]*\))?\s+(?:release\s+)?(\d+)\b.*$/i, "Alinux $1"],
  [/^Red Hat Enterprise Linux(?: Server)?\b/i, "RHEL"],
  [/^SUSE Linux Enterprise Server\b/i, "SLES"],
  [/^Oracle Linux Server\b/i, "Oracle Linux"],
  [/^Kylin Linux Advanced Server\b/i, "Kylin"],
]

/**
 * Distro and CPU names as vendors write them carry mostly redundant text: a
 * codename in brackets, "GNU/Linux", "(R)", a core count already printed
 * separately. Stripping it is what makes the line fit. Enterprise distros also
 * spell out a vendor name their own docs abbreviate; those take the short form,
 * and Alibaba Cloud Linux keeps only its major release ("3.2104 U12" → "3").
 */
export function osName(name: string): string {
  const base = name.replace("GNU/Linux ", "").replace(/\s*\([^)]*\)\s*$/, "")
  const hit = VENDOR_NAMES.find(([re]) => re.test(base))
  return hit ? base.replace(hit[0], hit[1]) : base
}

export function cpuName(name: string): string {
  return name
    .replace(/\((R|TM|r|tm)\)/g, "")
    .replace(/\s+(CPU|Processor)\b/g, "")
    .replace(/\s+\d+-Core\b/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

// Ticks on round clock values across `[from, to]`, in epoch milliseconds.
//
// "Nice numbers" on the raw value would put ticks on a timestamp at 05:14 and
// 10:22 where a chart requires 06:00 and 12:00. The axis is therefore given the
// list explicitly: the smallest step from the ladder keeping the count under
// `count`, phased on local midnight so a daily tick lands on the day even in a
// zone offset by 30 or 45 minutes. Past what two weeks can cover, on the first of
// a month: months differ in length, so no fixed step lands on one.
const TICK_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 10080, 20160].map((m) => m * 60_000)
const TICK_MONTHS = [1, 2, 3, 6, 12]

export function timeTicks(from: number, to: number, count = 8): number[] {
  const step = TICK_STEPS.find((s) => (to - from) / s <= count)
  if (step === undefined) return monthTicks(from, to, count)
  const zone = new Date(from).getTimezoneOffset() * 60_000
  const ticks: number[] = []
  for (let t = Math.ceil((from - zone) / step) * step + zone; t <= to; t += step) {
    // Past a daylight-saving change a step of days lands an hour off midnight,
    // so each such tick is set back on the nearest one.
    const tick = step < 86_400_000 ? t : new Date(t + 43_200_000).setHours(0, 0, 0, 0)
    if (tick <= to) ticks.push(tick)
  }
  return ticks
}

// The first of every `every`th month within `[from, to]`, on months divisible
// by `every` so a quarterly axis reads January, April, July.
function monthTicks(from: number, to: number, count: number): number[] {
  const start = new Date(from)
  const every = TICK_MONTHS.find((k) => (to - from) / (k * 30 * 86_400_000) <= count) ?? 12
  let month = start.getFullYear() * 12 + start.getMonth()
  if (new Date(start.getFullYear(), start.getMonth(), 1).getTime() < from) month++
  const ticks: number[] = []
  for (month = Math.ceil(month / every) * every; ; month += every) {
    const t = new Date(Math.floor(month / 12), month % 12, 1).getTime()
    if (t > to) return ticks
    ticks.push(t)
  }
}

/**
 * A zero-anchored axis top for a utilisation percentage, which has no capacity
 * to measure against.
 *
 * Derived from the gridline rather than the reverse -- the smallest round step
 * whose fourth multiple clears the data. Chosen the other way, the top is round
 * while the four gridlines beneath it are not: a ceiling of 75% draws lines at
 * 18.75 and 56.25.
 *
 * `floor` keeps an idle machine looking idle: tracked exactly, a host that never
 * exceeds 0.4% CPU would get an axis of 0-0.4 and render every scheduler blip as
 * a peak.
 */
export function axisTop(max: number, floor: number, cap: number): number {
  const target = Math.min(cap, Math.max(max, floor)) / 4
  const scale = 10 ** Math.floor(Math.log10(target))
  return Math.min(cap, LADDER.find((m) => m * scale >= target)! * scale * 4)
}

/** Round multipliers spanning a decade, so `axisTop` always finds one. */
const LADDER = [1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10]

/**
 * The gridlines for a zero-anchored axis: the top and the three quarters beneath
 * it.
 *
 * Specified explicitly rather than as "nice" decimal values, which for a top of
 * 30 MiB are 7.6, 15.3, 22.9, 30: neither quarters nor round in the unit they
 * are printed in.
 */
export function quarters(top: number): number[] {
  return [0, 0.25, 0.5, 0.75, 1].map((f) => top * f)
}

/**
 * `rows` with an empty row in each gap over twice their usual spacing (and over
 * `least`, see `Spacing`), where a chart breaks its line rather than drawing a
 * straight one across a stretch with no samples -- a day offline would read as
 * a day of steady load. The usual
 * spacing is the median gap rather than the hub's bucket: an agent reporting
 * every few minutes leaves a row only every few buckets.
 *
 * See `Spacing` for `joined`, `floor` and `least`.
 */
export function withGaps<T extends { ts: number }>(rows: T[], spacing: Spacing = {}): (T | { ts: number })[] {
  const gap = isGap(rows.map((r) => r.ts), spacing)
  return rows.flatMap((r, i) => (i > 0 && gap(rows[i - 1].ts, r.ts) ? [{ ts: (r.ts + rows[i - 1].ts) / 2 }, r] : [r]))
}

/**
 * How a series' gaps are read. `joined` is the time of a row drawn on from the
 * one before it whatever the gap: there the gap is in what the page heard, not
 * in the node's reports. `floor` is the least the usual spacing can be (see
 * `usualGap`). `least` is the shortest silence that is ever a gap: the hub calls
 * a node offline after five minutes without a report, and breaks its own
 * charts' lines there, and an agent that reports every 60 or 120 seconds as it
 * sees fit, a little late at times, sent one 139 s after the last with a
 * median of a minute.
 */
export type Spacing = { joined?: number; floor?: number; least?: number }

/** Whether the stretch from one row to the next, in `times`, is a gap in the node's reports. */
function isGap(times: number[], { joined, floor = 0, least = 0 }: Spacing): (from: number, to: number) => boolean {
  const usual = usualGap(times, floor)
  return (from, to) => to !== joined && to - from > Math.max(2 * usual, least)
}

/**
 * The usual spacing of `times`, in order: the lower median of the gaps, since
 * of two gaps the shorter is the spacing and the longer the one in question.
 * At least `floor`, the history's own spacing: the live point still filling
 * lies a second or two after the one before it, and of three rows that gap is
 * the lower median, by which every real one read as a gap.
 */
function usualGap(times: number[], floor = 0): number {
  const gaps = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b)
  return Math.max(floor, gaps[(gaps.length - 1) >> 1] ?? 0)
}

/** How much of the window a node was reporting: the whole, and each slice of it. */
export type Reporting = { up: number; slices: { up: number; from: number; to: number }[] }

/**
 * How much of `window` the node behind rows at `times` (ms, in order) was
 * reporting: overall, from its first row in the window to the window's end --
 * past its last row for a node gone offline, whose window runs on to now -- and
 * in each of `count` slices of the window. Not from the window's start: a
 * node added within it would read as down before it existed. Null below three
 * rows, too few to know the spacing.
 *
 * A stretch that is no gap by the rule `withGaps` breaks the line by is
 * reporting (see `Spacing`): an agent that reports every 60 to 120 seconds as
 * it sees fit has a median of about a minute, and counting each two-minute
 * report as a missed one read a node up all hour as 83 % up. A gap is down but
 * for half the usual spacing at each end, the stretch its rows stand for. A
 * slice before the first row, past an allowance for where the window meets the
 * answer, is down, as one after the last of a node gone offline is; one partly
 * reporting is the share that was.
 */
export function reporting(
  times: number[], window: [number, number], count: number, spacing: Spacing = {},
): Reporting | null {
  if (times.length < 3) return null
  const usual = usualGap(times, spacing.floor)
  const gap = isGap(times, spacing)
  const half = usual / 2
  const spans: [number, number][] = []
  const add = (a: number, b: number) => {
    const last = spans[spans.length - 1]
    if (last && a <= last[1]) last[1] = Math.max(last[1], b)
    else spans.push([a, b])
  }
  // The report before the first fell just outside what the hub was asked for,
  // up to a gap the rule allows before it, and the window ends at the last row,
  // itself up to a gap before the hub's now, so the window starts up to that
  // much before what was asked: two usual gaps, or at the ranges up to an hour,
  // where a gap up to `least` is no gap, up to four -- 160 s at a 61 s median --
  // or the first slice reads partly down on every node. Past an hour the usual
  // gap is a slice of the range, 12 minutes at a day, and four of them would
  // paint the last of a real outage green.
  add(times[0] - Math.min(4 * usual, Math.max(2 * usual, spacing.least ?? 0)), times[0])
  times.forEach((t, i) => {
    add(t - half, t + half)
    const next = times[i + 1]
    if (next !== undefined && !gap(t, next)) add(t, next)
  })
  const covered = (a: number, b: number) =>
    spans.reduce((sum, [s, e]) => sum + Math.max(0, Math.min(b, e) - Math.max(a, s)), 0)

  const first = times[0]
  const last = times[times.length - 1]
  const [from, to] = window
  const slices = Array.from({ length: count }, (_, s) => {
    const a = from + ((to - from) * s) / count
    const b = from + ((to - from) * (s + 1)) / count
    return { up: b > a ? covered(a, b) / (b - a) : 0, from: a, to: b }
  })
  const start = Math.max(first, from)
  const end = Math.max(last, to)
  return { up: end > start ? Math.min(1, covered(start, end) / (end - start)) : 1, slices }
}

/**
 * The rungs of a logarithmic byte axis: 1, 10 and 100 of each binary unit, so
 * every gridline prints as a round label -- 100 B, 1 KB, 10 KB, 100 KB, 1 MB.
 * Adjacent rungs are 10 apart, or 10.24 across a unit, which draws as even.
 */
const rung = (i: number) => 1024 ** Math.floor(i / 3) * 10 ** (i % 3)

/** The rung of `RATE_FLOOR`. */
const FLOOR = 3

/**
 * The lowest rate drawn, 1 KB/s, since a log axis has no zero. An agent's own
 * reports run below it, 0.2 to 0.7 KB/s each way across nine nodes over a week,
 * so a node doing nothing else lies along the floor rather than drawing that
 * traffic, magnified, as activity.
 */
export const RATE_FLOOR = rung(FLOOR)

/**
 * A logarithmic axis for transfer rates, from the rung at or below `low` to the
 * rung at or above `high`, and no lower than `RATE_FLOOR`.
 *
 * At most six labels, counted down from the top, which is the one that says how
 * far the axis reaches. Six label every rung from the floor to 100 MB/s, the
 * bursts of a gigabit port, so an idle line lies on a labelled gridline; on a
 * panel 120 px tall they sit 24 px apart. Wider spans take every other rung:
 * 1 KB/s to 1 GB/s is seven, and a label on each would sit 20 px from the next.
 */
export function rateAxis(low: number, high: number): { domain: [number, number]; ticks: number[] } {
  const [bottom, top] = rateRungs(low, high)
  return { domain: [rung(bottom), rung(top)], ticks: rungTicks(bottom, top) }
}

/** The rungs `rateAxis` spans: the one at or below `low`, and the one at or above `high`, at least one apart. */
function rateRungs(low: number, high: number): [number, number] {
  let bottom = FLOOR
  while (rung(bottom + 1) <= Math.min(low, high)) bottom++
  let top = bottom + 1
  while (rung(top) < high) top++
  return [bottom, top]
}

/** Every rung from `top` down to `bottom`, or every other one past six, counted from the top. */
function rungTicks(bottom: number, top: number): number[] {
  const step = Math.ceil((top - bottom) / 5)
  const ticks: number[] = []
  for (let i = top; i >= bottom; i -= step) ticks.unshift(rung(i))
  return ticks
}

/**
 * `rateAxis` with its top brought down to twice or five times the rung below
 * it where that still clears `high` with a tenth to spare. Rounded up to the
 * next rung, a burst of 10.6 MB/s got an axis to 100 MB/s, which left the top
 * decade of the panel empty and drew the burst at four fifths of the height.
 *
 * The gridlines stay on the rungs, so every label is still 1, 10 or 100 of a
 * unit. A top of five times a rung is labelled too, seven tenths of a decade
 * above the rung beneath, so the axis still says how far it reaches; a top of
 * twice one is not, as it would sit three tenths of a decade from the rung's
 * label, which is near the top anyway. An axis spanning less than a decade
 * above its floor keeps the whole decade, or an idle line's noise would fill
 * the panel.
 */
export function snugRateAxis(low: number, high: number): { domain: [number, number]; ticks: number[] } {
  const [bottom, top] = rateRungs(low, high)
  const below = rung(top - 1)
  const times = top - 1 > bottom ? [2, 5].find((k) => below * k >= high * 1.1) : undefined
  if (times === undefined) return rateAxis(low, high)
  const ticks = rungTicks(bottom, top - 1)
  return { domain: [rung(bottom), below * times], ticks: times === 5 && !narrowScreen() ? [...ticks, below * 5] : ticks }
}

/**
 * Hampel filter (Hampel 1974; MATLAB ships it as `hampel`). A sample more than
 * `sigmas` robust deviations from the median of its window is replaced by that
 * median, while everything else passes through unchanged, which is what
 * separates it from a rolling median or a moving average: a period that is
 * genuinely slow keeps its height, since its own neighbours are slow too.
 *
 * 1.4826 rescales the median absolute deviation to a standard deviation for
 * normally distributed data; 3 sigma is the conventional cut.
 *
 * The deviation is floored at one millisecond, the resolution round trips are
 * stored in. Unfloored, a window whose samples mostly repeat one value -- which
 * is what a steady route looks like at that resolution -- has a deviation of
 * exactly 0, and the test then either rejects nothing or rejects every sample
 * that is not the median, depending on which way the comparison is written. Both
 * fail on the very chart this exists for: a flat line with one 2 s bucket in it.
 * The floor puts the cut at 4.5 ms for a line that does not move.
 *
 * A null is a timeout rather than a high reading, so it is neither replaced nor
 * counted towards what its neighbours are compared against.
 */
export function despike(values: (number | null)[], window = 7, sigmas = 3): (number | null)[] {
  const half = window >> 1
  // ponytail: the window is re-collected per sample. A day of one probe is 1,438
  // of them; a rolling structure would only pay off on a far longer window.
  return values.map((v, i) => {
    if (v === null) return v
    const near = values.slice(Math.max(0, i - half), i + half + 1).filter((n) => n !== null)
    const mid = median(near)
    const mad = Math.max(median(near.map((n) => Math.abs(n - mid))), 1)
    return Math.abs(v - mid) > sigmas * 1.4826 * mad ? mid : v
  })
}

/**
 * A rolling mean over `window` points: the trend through a series that swings
 * from sample to sample, which a filter for single spikes leaves untouched. A
 * mean rather than a median: a route flapping between two levels has a median
 * that jumps from one to the other, drawn as a square wave.
 */
export function rollingMean(values: (number | null)[], window: number): (number | null)[] {
  const half = window >> 1
  return values.map((v, i) => {
    if (v === null) return v
    const near = values.slice(Math.max(0, i - half), i + half + 1).filter((n) => n !== null)
    return near.length ? near.reduce((a, b) => a + b, 0) / near.length : v
  })
}

// A phone's chart is short enough that the extra tick five times a rung sits on
// the rung beneath it. Read at call time; the node tests run without a window.
const narrowScreen = () => typeof matchMedia === "function" && matchMedia("(max-width: 639px)").matches

/** The middle of a sorted copy, the mean of the middle pair for an even count. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const half = sorted.length >> 1
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2
}

/**
 * Seconds since the node last reported, as the hub counts them: subtracted on
 * the visitor's clock, a browser eight hours fast would show a node that
 * dropped a minute ago as offline for eight hours. The browser's clock serves
 * only a hub from before `last_seen_ago`.
 */
export function sinceSeen(node: { last_seen: number; last_seen_ago?: number | null }): number {
  if (node.last_seen_ago !== undefined) return node.last_seen_ago ?? 0
  return node.last_seen ? Date.now() / 1000 - node.last_seen : 0
}
