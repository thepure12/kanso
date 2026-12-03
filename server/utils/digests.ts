import { asc, eq } from 'drizzle-orm'
import type { Digest } from '#shared/digests'

/** The caller's email digests by name (RLS: own rows only). */
export async function loadDigests(tx: Tx, id?: string): Promise<Digest[]> {
  const { userDigests: d } = schema
  const rows = await tx.select({
    id: d.id, name: d.name, sendTime: d.sendTime, timeZone: d.timeZone, weekdays: d.weekdays,
    includeNotifications: d.includeNotifications, includeDue: d.includeDue, cards: d.cards, active: d.active,
    nextRunAt: d.nextRunAt, lastSentAt: d.lastSentAt,
  }).from(d)
    .where(id ? eq(d.id, id) : undefined)
    .orderBy(asc(d.name), asc(d.createdAt))
  return rows.map(r => ({ ...r, nextRunAt: r.nextRunAt?.toISOString() ?? null, lastSentAt: r.lastSentAt?.toISOString() ?? null }))
}
