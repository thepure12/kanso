// Scheduled digests (user_digests, 0167_user_digests_rls.sql): each run
// on its weekdays at a time in a time zone, with unread notifications, cards
// due soon and/or a card list from a My work query (shared/myWork.ts). Every
// run is kept for the app (user_digest_runs, 0169); `sendEmail` off = app only.
import { z } from 'zod'
import { myWorkPanelConfigSchema, type MyWorkPanelConfig } from './myWork'
import { webhookEvents } from './webhooks'
import type { Activity, ActivityKind, Priority } from './types/board'

export const DIGEST_NAME_MAX = 50
export const DIGESTS_MAX = 10
/** Cards listed in one digest mail at most. */
export const DIGEST_CARDS_MAX = 50
/** ISO weekdays, 1 = Monday. */
export const digestWeekdays = [1, 2, 3, 4, 5, 6, 7] as const

/** Board activity entries in one run at most; the rest is counted. */
export const DIGEST_ACTIVITY_MAX = 100
/** Hours of board activity the first run looks back (no earlier run). */
export const DIGEST_ACTIVITY_FIRST_HOURS = 24
/** Entry caps a digest may pick (`activity.maxEntries`); the first is the default. */
export const digestActivityMaxOptions = [DIGEST_ACTIVITY_MAX, 250, 500] as const
/** Look-back periods in days a digest may pick (`activity.lookBackDays`). */
export const digestActivityLookBackOptions = [1, 3, 7, 14, 30] as const

/**
 * The board activity section (user_digests.activity, 0173): what happened on
 * the boards since the previous run, without the user's own actions. Empty
 * lists mean every unarchived board / every kind.
 */
export const digestActivitySchema = z.object({
  boardIds: z.array(z.uuid()).max(200).transform(ids => [...new Set(ids)]),
  kinds: z.array(z.enum(webhookEvents as [ActivityKind, ...ActivityKind[]])).max(webhookEvents.length).transform(k => [...new Set(k)]),
  /** Also the text of new comments and changed descriptions (absent = off, as in digests from before 0181). */
  details: z.boolean().optional(),
  /** Always the last n days instead of since the previous run (absent = since the previous run). */
  lookBackDays: z.number().int().min(1).max(30).optional(),
  /** Also the user's own actions (absent = left out, as before). */
  includeOwn: z.boolean().optional(),
  /** Entries per run at most (absent = DIGEST_ACTIVITY_MAX). */
  maxEntries: z.number().int().min(1).max(500).optional(),
})
export type DigestActivityConfig = z.infer<typeof digestActivitySchema>

/** Where a digest's board activity starts: its look-back period, else the previous run, else DIGEST_ACTIVITY_FIRST_HOURS ago. */
export function digestActivitySince(activity: Pick<DigestActivityConfig, 'lookBackDays'>, previous: Date | string | null, now = new Date()): Date {
  if (activity.lookBackDays) return new Date(now.getTime() - activity.lookBackDays * 86400_000)
  return previous ? new Date(previous) : new Date(now.getTime() - DIGEST_ACTIVITY_FIRST_HOURS * 3600_000)
}

export const digestName = z.string().trim().min(1).max(DIGEST_NAME_MAX)

const digestFields = {
  name: digestName,
  /** HH:MM, 24 hours. */
  sendTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  /** IANA zone; the database refuses unknown ones. */
  timeZone: z.string().min(1).max(100),
  weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7).transform(d => [...new Set(d)].sort()),
  includeNotifications: z.boolean(),
  includeDue: z.boolean(),
  /** Boards the due soon section is limited to; empty = every board. */
  dueBoardIds: z.array(z.uuid()).max(200).transform(ids => [...new Set(ids)]),
  /** Unread notifications only from these boards; null (or empty) = every board. */
  notificationBoardIds: z.array(z.uuid()).max(200).nullable().transform(ids => ids?.length ? [...new Set(ids)] : null),
  /** A My work query for a card list; null = no card list. */
  cards: myWorkPanelConfigSchema.nullable(),
  /** Board activity since the previous run; null = no such section. */
  activity: digestActivitySchema.nullable(),
  active: z.boolean(),
  /** Off = shown in the app only (/digests), never mailed. */
  sendEmail: z.boolean(),
  /** Its latest run is shown on the home page. */
  showOnHome: z.boolean(),
}

const hasContent = (d: { includeNotifications?: boolean, includeDue?: boolean, cards?: MyWorkPanelConfig | null, activity?: DigestActivityConfig | null }) =>
  d.includeNotifications || d.includeDue || !!d.cards || !!d.activity

export const createDigestSchema = z.object({ ...digestFields, dueBoardIds: digestFields.dueBoardIds.default([]), notificationBoardIds: digestFields.notificationBoardIds.default(null), activity: digestFields.activity.default(null), sendEmail: digestFields.sendEmail.default(true), showOnHome: digestFields.showOnHome.default(false) }).refine(hasContent, { message: 'Pick at least one section', path: ['includeNotifications'] })
/** PATCH: any subset; the database checks that something is left to send. */
export const updateDigestSchema = z.object(digestFields).partial()

export type DigestInput = z.infer<typeof createDigestSchema>

/** A digest as GET /api/account/digests returns it. */
export interface Digest extends DigestInput {
  id: string
  /** When it goes out next (ISO); null while off. */
  nextRunAt: string | null
  lastSentAt: string | null
}

export const newDigest = (timeZone: string): DigestInput => ({
  name: '',
  sendTime: '07:00',
  timeZone,
  weekdays: [...digestWeekdays],
  includeNotifications: true,
  includeDue: true,
  dueBoardIds: [],
  notificationBoardIds: null,
  cards: null,
  activity: null,
  active: true,
  sendEmail: true,
  showOnHome: false,
})

/** Runs kept per digest (app.record_user_digest_run). */
export const DIGEST_RUNS_KEPT = 30

interface DigestRunCard {
  boardId: string
  boardName: string
  cardId: string
  cardTitle: string
}

/**
 * What a digest held at one scheduled run (user_digest_runs.content), stored
 * as data so the page words it in the reader's language. A section is null
 * when the digest did not ask for it.
 */
export interface DigestRunContent {
  items: (DigestRunCard & { actorName: string | null, kind: ActivityKind, data: Activity['data'], createdAt: string })[] | null
  due: (DigestRunCard & { dueDate: string })[] | null
  cards: (DigestRunCard & { columnTitle: string, dueDate: string | null, priority: Priority | null })[] | null
  /** Board activity since the previous run (or the digest's look-back period), newest `maxEntries`; absent in runs from before 0173. */
  activity?: { entries: DigestActivityEntry[], more: number } | null
}

export type DigestActivityEntry = DigestRunCard & {
  actorName: string | null
  kind: ActivityKind
  data: Activity['data']
  createdAt: string
  /** With `details`: the comment's text or the card's description as plain text, cut to 300 characters. */
  detail?: string
}

export interface DigestActivityCard { cardId: string, cardTitle: string, entries: DigestActivityEntry[] }
export interface DigestActivityBoard { boardId: string, boardName: string, cards: DigestActivityCard[] }

/**
 * Board activity grouped by board (by name) then card (latest change first),
 * each card's entries oldest first, for the digest page and mail.
 */
export function groupDigestActivity(entries: DigestActivityEntry[]): DigestActivityBoard[] {
  const boards = new Map<string, DigestActivityBoard & { cardMap: Map<string, DigestActivityCard & { latest: string }> }>()
  for (const e of entries) {
    let b = boards.get(e.boardId)
    if (!b) boards.set(e.boardId, b = { boardId: e.boardId, boardName: e.boardName, cards: [], cardMap: new Map() })
    let c = b.cardMap.get(e.cardId)
    if (!c) b.cardMap.set(e.cardId, c = { cardId: e.cardId, cardTitle: e.cardTitle, entries: [], latest: e.createdAt })
    c.entries.push(e)
    if (e.createdAt > c.latest) c.latest = e.createdAt
  }
  return [...boards.values()]
    .sort((a, b) => a.boardName.localeCompare(b.boardName))
    .map(b => ({
      boardId: b.boardId,
      boardName: b.boardName,
      cards: [...b.cardMap.values()]
        .sort((x, y) => y.latest.localeCompare(x.latest))
        .map(c => ({ cardId: c.cardId, cardTitle: c.cardTitle, entries: [...c.entries].sort((x, y) => x.createdAt.localeCompare(y.createdAt)) })),
    }))
}

/** Board activity as one list, newest first (ties keep their stored order). */
export function newestDigestActivity(entries: DigestActivityEntry[]): DigestActivityEntry[] {
  return [...entries].sort((x, y) => y.createdAt.localeCompare(x.createdAt))
}

/** One run in the list of GET /api/account/digests/:id/runs. */
export interface DigestRunSummary {
  id: string
  createdAt: string
  /** Whether it went out by mail (only runs with something to report). */
  emailed: boolean
}

export interface DigestRun extends DigestRunSummary {
  digestId: string
  content: DigestRunContent
}

/** A digest shown on the home page with its latest run (null before the first). */
export interface HomeDigest {
  digest: Digest
  run: DigestRun | null
}

/** Today (YYYY-MM-DD) in `timeZone`, for the due buckets of a card list. */
export function todayIn(timeZone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  }
  catch {
    return now.toISOString().slice(0, 10)
  }
}
