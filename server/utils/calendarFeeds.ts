import { randomBytes } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import type { CalendarFeed } from '#shared/types/account'

/** A new feed token: `kc_` + 32 random bytes (base64url), its sha256 (as API tokens) and its display prefix. */
export function generateCalendarToken() {
  const token = `kc_${randomBytes(32).toString('base64url')}`
  return { token, hash: hashApiToken(token), prefix: token.slice(0, 10) }
}

/** The address calendar apps subscribe to. `site` includes the base path. */
export function calendarFeedUrl(site: string, token: string): string {
  return `${site}/ical/${token}.ics`
}

/** The caller's feeds, oldest first, with board names they still see (calendar_feeds_select: own rows only). */
export async function loadCalendarFeeds(tx: Tx, where?: { id: string }): Promise<CalendarFeed[]> {
  const f = schema.calendarFeeds
  const rows = await tx.select({
    id: f.id, name: f.name, prefix: f.prefix, boardId: f.boardId, boardName: schema.boards.name, createdAt: f.createdAt, lastUsedAt: f.lastUsedAt,
  }).from(f)
    .leftJoin(schema.boards, eq(schema.boards.id, f.boardId))
    .where(where ? eq(f.id, where.id) : undefined)
    .orderBy(asc(f.createdAt), asc(f.id))
  return rows.map(r => ({ ...r, createdAt: r.createdAt.toISOString(), lastUsedAt: r.lastUsedAt?.toISOString() ?? null }))
}
