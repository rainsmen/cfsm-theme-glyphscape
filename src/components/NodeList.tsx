import { useContext, useSyncExternalStore } from "react"

import { PingConfig, type OpenNode } from "@/components/CardPing"
import { EmptyState } from "@/components/EmptyState"
import { Flag } from "@/components/Flag"
import { SearchIcon, ServerIcon } from "@/components/icons"
import { NodeCard } from "@/components/NodeCard"
import { NodeTable } from "@/components/NodeTable"
import { Toolbar, type View } from "@/components/Toolbar"
import type { Node } from "@/lib/api"
import { countryName } from "@/lib/countries"
import type { Rates } from "@/lib/cost"
import { NO_FILTERS, STATUSES, type Filters, type Status } from "@/lib/filter"
import { t } from "@/lib/i18n"
import { cn } from "@/lib/utils"

const WIDE = matchMedia("(min-width: 1280px)")

function useWide() {
  return useSyncExternalStore(
    (notify) => {
      WIDE.addEventListener("change", notify)
      return () => WIDE.removeEventListener("change", notify)
    },
    () => WIDE.matches,
  )
}

export function NodeList({ nodes, groups, ungrouped, group, shown, counts, filters, onFilters, onOpen, onPrefetch, toolbar, showGroups = true, price, ping, rates, primary, view, onView }: {
  counts: Record<Status, number>
  nodes: Node[]
  groups: string[]
  ungrouped: number
  group: string | null
  shown: Node[]
  filters: Filters
  onFilters: (filters: Filters) => void
  onOpen: OpenNode
  onPrefetch?: () => void
  toolbar: boolean
  showGroups?: boolean
  price: boolean
  ping: boolean
  rates: Rates
  primary: "CNY" | "USD"
  view: View
  onView: (view: View) => void
}) {
  const narrowed = (showGroups && filters.group !== null) || filters.region !== null || filters.query.trim() !== "" || filters.status !== null
  const states = STATUSES.filter(([key]) => counts[key] > 0 || filters.status === key)
  const tabs = [
    [null, t("全部"), nodes.length] as const,
    ...groups.map((g) => [g, g, nodes.filter((n) => n.group === g).length] as const),
    ...(ungrouped && groups.length ? [["", t("未分组"), ungrouped] as const] : []),
  ]
  const priced = price && nodes.some((n) => n.price > 0)
  const remarks = shown.some((n) => n.public_remark)
  const wide = useWide()
  const { emptyMode } = useContext(PingConfig)
  const regionNodeBase = filters.region
    ? nodes.find((n) => (n.country ?? "").toUpperCase() === filters.region)?.apiBase
    : undefined

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <h2 className="flex items-baseline gap-2 text-base font-medium">
          {t("节点")}
          <span className="tnum text-sm font-normal text-muted-foreground">
            {shown.length === nodes.length ? nodes.length : `${shown.length} / ${nodes.length}`}
          </span>
        </h2>
        {showGroups && groups.length > 0 && (
          <div role="group" aria-label={t("分组")} className="flex max-w-full min-w-0 gap-0.5 overflow-x-auto rounded-lg bg-secondary/70 p-0.5">
            {tabs.map(([value, label, count]) => (
              <button
                key={value === null ? "*" : `=${value}`}
                aria-pressed={group === value}
                onClick={() => onFilters({ ...filters, group: value, region: null })}
                className={cn(
                  "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors max-sm:h-9",
                  group === value ? "bg-card font-medium shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
                <span className="tnum text-xs text-muted-foreground">{count}</span>
              </button>
            ))}
          </div>
        )}
        {filters.region !== null && (
          <button
            type="button"
            onClick={() => onFilters({ ...filters, region: null })}
            data-tip={t("清除地区筛选")}
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-foreground/50 bg-secondary px-2.5 text-xs text-foreground transition-colors hover:border-foreground/70 max-sm:h-9 max-sm:px-3"
          >
            <Flag code={filters.region} apiBase={regionNodeBase} className="h-2.5 w-3.5 rounded-[2px]" />
            {countryName(filters.region)}
            <span className="ml-0.5 text-muted-foreground" aria-hidden>×</span>
          </button>
        )}
        {states.length > 0 && (
          <div role="group" aria-label={t("状态")} className="flex flex-wrap items-center gap-1.5">
            {states.map(([key, label]) => {
              const on = filters.status === key
              return (
                <button
                  key={key}
                  aria-pressed={on}
                  onClick={() => onFilters({ ...filters, status: on ? null : key })}
                  className={cn(
                    "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors max-sm:h-9 max-sm:px-3",
                    on
                      ? "border-foreground/50 bg-secondary text-foreground"
                      : "text-muted-foreground hover:border-ring hover:text-foreground",
                  )}
                >
                  <span className={cn("size-1.5 rounded-full", key === "offline" || key === "traffic" ? "bg-hot" : key === "expiring" ? "bg-warn" : "bg-muted-foreground")} />
                  {t(label)}
                  <span className="tnum">{counts[key]}</span>
                </button>
              )
            })}
          </div>
        )}
        {toolbar && nodes.length > 1 && (
          <Toolbar
            query={filters.query}
            sort={filters.sort}
            ping={ping}
            onQuery={(query) => onFilters({ ...filters, query })}
            onSort={(sort) => onFilters({ ...filters, sort })}
            view={view}
            onView={onView}
          />
        )}
      </div>

      {nodes.length === 0 ? (
        <div className="py-10">
          <EmptyState icon={ServerIcon} title={t("还没有节点")}>{t("在管理后台添加服务器并安装探针后，节点上报数据将出现在这里。")}</EmptyState>
        </div>
      ) : shown.length === 0 ? (
        <div className="py-10">
          <EmptyState
            icon={SearchIcon}
            title={filters.query.trim() ? t("没有名称或标签含「{q}」的节点", { q: filters.query.trim() }) : t("没有符合条件的节点")}
            action={narrowed ? { label: t("清除筛选"), onClick: () => onFilters({ ...NO_FILTERS, sort: filters.sort }) } : undefined}
          >
            {narrowed ? t("换个关键词或筛选条件，或清除筛选看全部 {n} 台。", { n: nodes.length }) : undefined}
          </EmptyState>
        </div>
      ) : view === "table" && wide ? (
        <div onPointerEnter={onPrefetch} onFocus={onPrefetch}>
          <NodeTable nodes={shown} price={priced} ping={ping} rates={rates} primary={primary} onOpen={onOpen} />
        </div>
      ) : (
        <div
          className={cn(
            "grid gap-4 sm:grid-cols-2 lg:grid-cols-3",
            emptyMode === "compact" ? "items-start" : "items-stretch",
          )}
          onPointerEnter={onPrefetch}
          onFocus={onPrefetch}
        >
          {shown.map((n) => (
            <NodeCard key={n.id} node={n} price={priced} remarks={remarks} rates={rates} primary={primary} onOpen={onOpen} />
          ))}
        </div>
      )}
    </>
  )
}
