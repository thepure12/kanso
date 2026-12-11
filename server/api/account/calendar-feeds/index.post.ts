import { count } from 'drizzle-orm'
import { z } from 'zod'
import { CALENDAR_FEEDS_MAX } from '#shared/calendarFeeds'
import type { CalendarFeed } from '#shared/types/account'

const body = z.object({
  name: z.string().trim().min(1).max(100),
  // Null: the caller's My work cards. Otherwise a board they can see (calendar_feeds_insert, else 403).
  boardId: z.uuid().nullable().default(null),
})

/**
 * Creates a calendar feed. Its token and URL are in this response only; the
 * database keeps the token's sha256.
 */
export default defineUserHandler(async (event, tx, userId): Promise<CalendarFeed & { token: string, url: string }> => {
  const { name, boardId } = await readValidated(event, body)
  const f = schema.calendarFeeds
  const [stats] = await tx.select({ n: count() }).from(f)
  if ((stats?.n ?? 0) >= CALENDAR_FEEDS_MAX) throw createError({ statusCode: 409, statusMessage: `You can have at most ${CALENDAR_FEEDS_MAX} calendar feeds` })
  const { token, hash, prefix } = generateCalendarToken()
  const [row] = await tx.insert(f).values({ userId, name, boardId, tokenHash: hash, prefix }).returning({ id: f.id })
  const [feed] = await loadCalendarFeeds(tx, { id: row!.id })
  return { ...feed!, token, url: calendarFeedUrl(requestSiteUrl(event), token) }
})
