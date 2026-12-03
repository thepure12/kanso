import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { boardNotificationLevels, hasOverrides, notificationPrefsSchema } from '#shared/notificationSettings'
import type { BoardNotificationSettings } from '#shared/types/board'

const body = z.object({
  level: z.enum(boardNotificationLevels).optional(),
  // Per event and channel overrides of the account's prefs; replaces the whole set.
  prefs: notificationPrefsSchema.optional(),
  // null = follow the account.
  notifyWatching: z.boolean().nullable().optional(),
})

/**
 * Sets the current user's notification settings for the board (personal row).
 * Fields left out keep their value; a row back at all defaults is removed.
 */
export default defineUserHandler(async (event, tx, userId): Promise<BoardNotificationSettings> => {
  const { id } = await paramsValidated(event, uuidParam)
  const input = await readValidated(event, body)
  await assertBoardVisible(tx, id)
  const t = schema.boardNotificationSettings
  const where = and(eq(t.boardId, id), eq(t.userId, userId))
  const [current] = await tx.select({ level: t.level, prefs: t.prefs, notifyWatching: t.notifyWatching }).from(t).where(where)
  const next = {
    level: input.level === undefined ? current?.level ?? null : input.level === 'all' ? null : input.level,
    prefs: input.prefs ?? current?.prefs ?? {},
    notifyWatching: input.notifyWatching === undefined ? current?.notifyWatching ?? null : input.notifyWatching,
  }
  if (!next.level && !hasOverrides(next.prefs) && next.notifyWatching === null) {
    await tx.delete(t).where(where)
  }
  else {
    // RLS: only for themselves, on boards they can see.
    await tx.insert(t).values({ userId, boardId: id, ...next })
      .onConflictDoUpdate({ target: [t.userId, t.boardId], set: next })
  }
  return { level: next.level ?? 'all', prefs: next.prefs, notifyWatching: next.notifyWatching }
})
