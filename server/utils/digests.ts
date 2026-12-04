import { and, asc, desc, eq, sql } from 'drizzle-orm'
import type { MyWorkCard } from '#shared/types/myWork'
import { DIGEST_ACTIVITY_MAX, digestActivitySince, DIGEST_CARDS_MAX, type Digest, type DigestActivityConfig, type DigestActivityEntry, type DigestRun, type DigestRunContent, type DigestRunSummary, groupDigestActivity, todayIn } from '#shared/digests'
import { myWorkQuery, type MyWorkPanelConfig } from '#shared/myWork'
import type { I18nContext } from '#shared/i18n'
import type { DigestActivityMail } from './mail'
import { actorLabel, describeActivity } from '../../app/utils/activityText'
import { filterPanelCards, myWorkDueDate } from '../../app/utils/myWork'
import { formatDate } from '../../app/utils/format'

/** The caller's email digests by name (RLS: own rows only). */
export async function loadDigests(tx: Tx, id?: string): Promise<Digest[]> {
  const { userDigests: d } = schema
  const rows = await tx.select({
    id: d.id, name: d.name, sendTime: d.sendTime, timeZone: d.timeZone, weekdays: d.weekdays,
    includeNotifications: d.includeNotifications, includeDue: d.includeDue, dueBoardIds: d.dueBoardIds, notificationBoardIds: d.notificationBoardIds, cards: d.cards, activity: d.activity, active: d.active, sendEmail: d.sendEmail, showOnHome: d.showOnHome,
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

/** A row of app.claim_user_digests or app.my_digest_now. */
export type DigestRow = {
  digest_id: string
  user_id: string
  email: string
  name: string
  locale: string | null
  digest_name: string
  time_zone: string
  send_email: boolean
  include_notifications: boolean
  include_due: boolean
  cards: MyWorkPanelConfig | null
  activity: DigestActivityConfig | null
  /** The previous run (null before the first). */
  since: Date | string | null
  items: NonNullable<DigestRunContent['items']>
  due: { boardId: string, boardName: string, cardId: string, cardTitle: string, dueDate: string }[]
}

type RunCard = NonNullable<DigestRunContent['cards']>[number]

/** One line under a listed card: column, due date, priority. */
export function digestCardDetail(c: RunCard, i18n: I18nContext): string {
  return [
    c.columnTitle,
    c.dueDate ? i18n.t('mail.digest.due', { date: formatDate(c.dueDate, i18n.locale) }) : null,
    c.priority ? i18n.t(`priority.${c.priority}`) : null,
  ].filter(Boolean).join(' · ')
}

/**
 * The card list of a digest: its My work query run as the user under RLS
 * (loadMyWork), then the due buckets and done cards in the digest's time zone.
 */
async function digestCards(r: DigestRow): Promise<RunCard[] | null> {
  if (!r.cards) return null
  const config = r.cards
  const q = myWorkQuerySchema.parse(myWorkQuery(config))
  const { cards } = await asUserInBackground(r.user_id, tx => loadMyWork(tx, r.user_id, q))
  return filterPanelCards(cards, config, todayIn(r.time_zone)).slice(0, DIGEST_CARDS_MAX).map((c: MyWorkCard) => ({
    boardId: c.boardId, boardName: c.boardName, cardId: c.id, cardTitle: c.title,
    columnTitle: c.columnTitle, dueDate: myWorkDueDate(c), priority: c.priority,
  }))
}

/**
 * The board activity of a digest: what happened since its previous run (or
 * in its look-back period), read as the user under RLS
 * (app.my_board_activity), without their own actions unless `includeOwn`.
 */
async function digestActivity(r: DigestRow, now = new Date()): Promise<DigestRunContent['activity']> {
  if (!r.activity) return null
  const since = digestActivitySince(r.activity, r.since, now)
  const { boardIds, kinds, details, includeOwn, maxEntries } = r.activity
  const max = maxEntries ?? DIGEST_ACTIVITY_MAX
  const [row] = await asUserInBackground(r.user_id, tx => tx.execute<{ entries: DigestActivityEntry[], total: number }>(
    sql`select * from app.my_board_activity(${since.toISOString()}::timestamptz, ${`{${(boardIds ?? []).join(',')}}`}::uuid[], ${`{${(kinds ?? []).join(',')}}`}::text[], ${max}, ${!!details}, ${!!includeOwn})`,
  ))
  const entries = row?.entries ?? []
  return { entries, more: Math.max(0, (row?.total ?? 0) - entries.length) }
}

/**
 * The due soon list of a digest, limited to its `due_board_ids` (empty = every
 * board). The list holds every due card (no cap), so filtering it here is exact.
 */
async function digestDue(r: DigestRow): Promise<DigestRunContent['due']> {
  if (!r.include_due) return null
  if (!r.due.length) return r.due
  const d = schema.userDigests
  const [row] = await asUserInBackground(r.user_id, tx => tx.select({ ids: d.dueBoardIds }).from(d).where(eq(d.id, r.digest_id)))
  const ids = row?.ids ?? []
  return ids.length ? r.due.filter(x => ids.includes(x.boardId)) : r.due
}

/** What one run of a digest holds; a section is null when not asked for. */
export async function digestRunContent(r: DigestRow): Promise<DigestRunContent> {
  return {
    items: r.include_notifications ? r.items : null,
    due: await digestDue(r),
    cards: await digestCards(r),
    activity: await digestActivity(r),
  }
}

/** The board activity of a run as the mail lists it: per card, each entry worded in the recipient's language. */
export function digestActivityMail(activity: NonNullable<DigestRunContent['activity']>, i18n: I18nContext): DigestActivityMail {
  const cards = groupDigestActivity(activity.entries).flatMap(b => b.cards.map(c => ({
    boardId: b.boardId, boardName: b.boardName, cardId: c.cardId, cardTitle: c.cardTitle,
    lines: c.entries.map(e => ({ text: `${actorLabel(e.actorName, e, i18n)} ${describeActivity(e, i18n)}`, ...(e.detail ? { detail: e.detail } : {}) })),
  })))
  return { cards, more: activity.more }
}
