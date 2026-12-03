// Scheduled digests (user_digests, 0167_user_digests_rls.sql): each run
// on its weekdays at a time in a time zone, with unread notifications, cards
// due soon and/or a card list from a My work query (shared/myWork.ts). Every
// run is kept for the app (user_digest_runs, 0169); `sendEmail` off = app only.
import { z } from 'zod'
import { myWorkPanelConfigSchema, type MyWorkPanelConfig } from './myWork'
import type { Activity, ActivityKind, Priority } from './types/board'

export const DIGEST_NAME_MAX = 50
export const DIGESTS_MAX = 10
/** Cards listed in one digest mail at most. */
export const DIGEST_CARDS_MAX = 50
/** ISO weekdays, 1 = Monday. */
export const digestWeekdays = [1, 2, 3, 4, 5, 6, 7] as const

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
  /** A My work query for a card list; null = no card list. */
  cards: myWorkPanelConfigSchema.nullable(),
  active: z.boolean(),
  /** Off = shown in the app only (/digests), never mailed. */
  sendEmail: z.boolean(),
  /** Its latest run is shown on the home page. */
  showOnHome: z.boolean(),
}

const hasContent = (d: { includeNotifications?: boolean, includeDue?: boolean, cards?: MyWorkPanelConfig | null }) =>
  d.includeNotifications || d.includeDue || !!d.cards

export const createDigestSchema = z.object({ ...digestFields, sendEmail: digestFields.sendEmail.default(true), showOnHome: digestFields.showOnHome.default(false) }).refine(hasContent, { message: 'Pick at least one section', path: ['includeNotifications'] })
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
  cards: null,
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
