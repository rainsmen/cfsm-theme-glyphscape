import { t } from "@/lib/i18n"

/**
 * Keeps the reset date discoverable without adding a permanent row to each card.
 * Only for a plan that resets: "no reset" would read as the ∞ of "no cap" beside it.
 */
export function TrafficResetCompact({ days, date }: { days: number; date: string }) {
  const title = `${t("{n} 天后重置", { n: days })} · ${date} (${t("北京时间")})`
  return (
    <span className="tnum inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-[10px] leading-none text-muted-foreground/80" data-tip={title} aria-label={title}>
      <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M20 10a8 8 0 1 0-2 8M20 4v6h-6" />
      </svg>
      {t("{n}天", { n: days })}
    </span>
  )
}
