// Scheduled email digests (user_digests, 0167_user_digests_rls.sql): each sent
// on its weekdays at a time in a time zone, with unread notifications, cards
// due soon and/or a card list from a My work query (shared/myWork.ts).
import { z } from 'zod'
import { myWorkPanelConfigSchema, type MyWorkPanelConfig } from './myWork'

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
}

const hasContent = (d: { includeNotifications?: boolean, includeDue?: boolean, cards?: MyWorkPanelConfig | null }) =>
  d.includeNotifications || d.includeDue || !!d.cards

export const createDigestSchema = z.object(digestFields).refine(hasContent, { message: 'Pick at least one section', path: ['includeNotifications'] })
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
})

/** Today (YYYY-MM-DD) in `timeZone`, for the due buckets of a card list. */
export function todayIn(timeZone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  }
  catch {
    return now.toISOString().slice(0, 10)
  }
}
