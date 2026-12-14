import type { Translate } from '#shared/i18n'

/** Token counts: compact from 10,000 on (12.3K, 4.5M). */
export function formatTokens(n: number, locale: string) {
  return new Intl.NumberFormat(locale, { notation: n >= 10_000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(n)
}

/** A cost in US dollars: four decimals below a dollar, else two. */
export function formatUsd(n: number, locale: string) {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', maximumFractionDigits: n < 1 ? 4 : 2 }).format(n)
}

/** Tooltip of a column's token figure: the full count, "in shown cards" while filtering, and the cost when known. */
export function columnTokensText(sum: { count: number, costUsd: number | null }, filtering: boolean, t: Translate, locale: string) {
  const text = t(filtering ? 'board.column.tokensShown' : 'board.column.tokens', { tokens: new Intl.NumberFormat(locale).format(sum.count) }, sum.count)
  return sum.costUsd === null ? text : `${text} · ${formatUsd(sum.costUsd, locale)}`
}
