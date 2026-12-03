import { and, asc, desc, eq } from 'drizzle-orm'
import type { Digest, DigestRun, DigestRunSummary } from '#shared/digests'

/** The caller's email digests by name (RLS: own rows only). */
export async function loadDigests(tx: Tx, id?: string): Promise<Digest[]> {
  const { userDigests: d } = schema
  const rows = await tx.select({
    id: d.id, name: d.name, sendTime: d.sendTime, timeZone: d.timeZone, weekdays: d.weekdays,
    includeNotifications: d.includeNotifications, includeDue: d.includeDue, cards: d.cards, active: d.active, sendEmail: d.sendEmail,
    nextRunAt: d.nextRunAt, lastSentAt: d.lastSentAt,
  }).from(d)
    .where(id ? eq(d.id, id) : undefined)
    .orderBy(asc(d.name), asc(d.createdAt))
  return rows.map(r => ({ ...r, nextRunAt: r.nextRunAt?.toISOString() ?? null, lastSentAt: r.lastSentAt?.toISOString() ?? null }))
}

/** The newest runs of one of the caller's digests (RLS: own rows only). */
export async function loadDigestRuns(tx: Tx, digestId: string): Promise<DigestRunSummary[]> {
  const r = schema.userDigestRuns
  const rows = await tx.select({ id: r.id, createdAt: r.createdAt, emailed: r.emailed }).from(r)
    .where(eq(r.digestId, digestId))
    .orderBy(desc(r.createdAt), desc(r.id))
  return rows.map(x => ({ ...x, createdAt: x.createdAt.toISOString() }))
}

/** One run with its content; the newest when `runId` is left out. */
export async function loadDigestRun(tx: Tx, digestId: string, runId?: string): Promise<DigestRun | null> {
  const r = schema.userDigestRuns
  const [row] = await tx.select({ id: r.id, digestId: r.digestId, createdAt: r.createdAt, emailed: r.emailed, content: r.content }).from(r)
    .where(and(eq(r.digestId, digestId), runId ? eq(r.id, runId) : undefined))
    .orderBy(desc(r.createdAt), desc(r.id))
    .limit(1)
  return row ? { ...row, createdAt: row.createdAt.toISOString() } : null
}
