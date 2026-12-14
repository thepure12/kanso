import type { CardTokens, TokenUsage } from './types/board'

/** Summed token usage of several entries: per model, or over all of them. */
export interface TokenUsageTotal {
  /** null: entries that named no model. */
  model: string | null
  entries: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  /** Sum of the costs the agents reported; null when none reported one. */
  costUsd: number | null
}

function emptyTotal(model: string | null): TokenUsageTotal {
  return { model, entries: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: null }
}

function add(total: TokenUsageTotal, e: TokenUsage) {
  total.entries++
  total.inputTokens += e.inputTokens
  total.outputTokens += e.outputTokens
  total.cacheReadTokens += e.cacheReadTokens
  total.cacheWriteTokens += e.cacheWriteTokens
  if (e.costUsd !== null) total.costUsd = (total.costUsd ?? 0) + e.costUsd
}

/** Totals per model (most tokens first) and over every entry. */
export function tokenUsageTotals(entries: TokenUsage[]): { models: TokenUsageTotal[], total: TokenUsageTotal } {
  const byModel = new Map<string | null, TokenUsageTotal>()
  const total = emptyTotal(null)
  for (const e of entries) {
    let m = byModel.get(e.model)
    if (!m) byModel.set(e.model, m = emptyTotal(e.model))
    add(m, e)
    add(total, e)
  }
  const size = (t: TokenUsageTotal) => t.inputTokens + t.outputTokens + t.cacheReadTokens + t.cacheWriteTokens
  const models = [...byModel.values()].sort((a, b) => size(b) - size(a) || (a.model ?? '').localeCompare(b.model ?? ''))
  return { models, total }
}

/** Summed tokens of several cards (a column's header), or null when none has any. */
export function sumCardTokens(cards: { tokens?: CardTokens | null }[]): CardTokens | null {
  let sum: CardTokens | null = null
  for (const c of cards) {
    if (!c.tokens) continue
    sum ??= { count: 0, costUsd: null }
    sum.count += c.tokens.count
    if (c.tokens.costUsd !== null) sum.costUsd = (sum.costUsd ?? 0) + c.tokens.costUsd
  }
  return sum
}
