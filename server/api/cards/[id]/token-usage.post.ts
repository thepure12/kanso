import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { TokenUsage } from '#shared/types/board'

const tokens = z.number().int().min(0).max(2_000_000_000)

const body = z.object({
  model: z.string().trim().min(1).max(100).optional(),
  inputTokens: tokens.default(0),
  outputTokens: tokens.default(0),
  cacheReadTokens: tokens.default(0),
  cacheWriteTokens: tokens.default(0),
  costUsd: z.number().min(0).max(1_000_000).optional(),
  note: z.string().trim().max(500).default(''),
})

/** Logs an agent's token usage on a card (RLS: bots only, on cards they may edit). */
export default defineUserHandler(async (event, tx, userId): Promise<TokenUsage> => {
  const { id } = await paramsValidated(event, uuidParam)
  const { costUsd, ...input } = await readValidated(event, body)
  const boardId = await cardBoardId(tx, id)
  const { cardTokenUsage: tu } = schema
  const [row] = await tx.insert(tu).values({
    cardId: id, boardId, userId, ...input, costUsd: costUsd === undefined ? null : String(costUsd),
  }).returning({ id: tu.id })
  const [entry] = await loadTokenUsage(tx, sql`tu.id = ${row!.id}`)
  return entry!
})
