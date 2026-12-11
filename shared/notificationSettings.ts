// Notification settings (0070_notification_settings_rls.sql).
//
// users.notification_prefs: per event, which channels are on. Missing entries
// are on, so '{}' (the default) notifies everything everywhere. The inbox
// channel decides whether a notification is created at all (the bell, in-app
// toasts and desktop notifications follow it); push and email only pick from
// what reaches the inbox. The SQL side (app.notification_event,
// app.notify_on) mirrors notificationEvent and channelOn.
//
// users.notify_watching: false = cards one only watches stay quiet (assigned
// cards and mentions still notify).
//
// board_notification_settings per user and board (no row = all, following
// the account): level all (null), direct (only mentions and being assigned)
// or none, filtering first; prefs override the account's prefs per event and
// channel on that board (a missing cell follows the account; merged by
// mergeNotificationPrefs, mirrored by app.merge_notification_prefs);
// notify_watching null = follow the account.
//
// `column` (0197_column_watchers_rls.sql): a card created in or moved into a
// column the user watches. Such notifications carry notifications.column_watch,
// so the event comes from that flag, not from the activity kind (the 4-argument
// app.notification_event). They count as direct for the board level.
import { z } from 'zod'

export const notificationEvents = ['assigned', 'mentioned', 'commented', 'moved', 'column', 'due', 'archived', 'stale', 'reminder'] as const
export type NotificationEvent = (typeof notificationEvents)[number]

export const notificationChannels = ['inbox', 'push', 'email'] as const
export type NotificationChannel = (typeof notificationChannels)[number]

export type NotificationPrefs = Partial<Record<NotificationEvent, Partial<Record<NotificationChannel, boolean>>>>

const channelsSchema = z.strictObject({
  inbox: z.boolean().optional(),
  push: z.boolean().optional(),
  email: z.boolean().optional(),
})

export const notificationPrefsSchema = z.strictObject(
  Object.fromEntries(notificationEvents.map(e => [e, channelsSchema.optional()])) as Record<NotificationEvent, z.ZodOptional<typeof channelsSchema>>,
)

export const boardNotificationLevels = ['all', 'direct', 'none'] as const
export type BoardNotificationLevel = (typeof boardNotificationLevels)[number]

/**
 * The event an activity counts as for its recipient: a comment that mentions
 * them is a mention. Notifications through a watched column are `column`
 * whatever their kind (stored flag, not derived here).
 */
export function notificationEvent(kind: string, data: Record<string, unknown> | null | undefined, userId: string): NotificationEvent | null {
  const mentions = Array.isArray(data?.mentions) ? data.mentions : []
  if (kind === 'mentioned' || (kind === 'commented' && mentions.includes(userId))) return 'mentioned'
  if (kind === 'woke') return 'reminder'
  if (kind === 'checklist_assigned') return 'assigned'
  return (notificationEvents as readonly string[]).includes(kind) ? kind as NotificationEvent : null
}

/** Whether a channel is on for an event. Push and email need the inbox. */
export function channelOn(prefs: NotificationPrefs, event: NotificationEvent, channel: NotificationChannel): boolean {
  const p = prefs[event]
  if (channel !== 'inbox' && p?.inbox === false) return false
  return p?.[channel] ?? true
}

/** Prefs with one channel changed; entries back at the default (all on) are dropped. */
export function withChannel(prefs: NotificationPrefs, event: NotificationEvent, channel: NotificationChannel, on: boolean): NotificationPrefs {
  const next: NotificationPrefs = { ...prefs }
  const entry = { ...next[event], [channel]: on }
  for (const c of notificationChannels) if (entry[c] !== false) delete entry[c]
  if (Object.keys(entry).length) next[event] = entry
  else delete next[event]
  return next
}

/** Account prefs with a board's overrides laid over them, cell by cell. */
export function mergeNotificationPrefs(account: NotificationPrefs, board: NotificationPrefs | null | undefined): NotificationPrefs {
  const merged: NotificationPrefs = { ...account }
  for (const e of notificationEvents) {
    if (board?.[e]) merged[e] = { ...account[e], ...board[e] }
  }
  return merged
}

/**
 * Board overrides with one cell set to `on`, or back to following the account
 * when `on` is null or what the account has there anyway.
 */
export function withOverride(board: NotificationPrefs, account: NotificationPrefs, event: NotificationEvent, channel: NotificationChannel, on: boolean | null): NotificationPrefs {
  const next: NotificationPrefs = { ...board }
  const entry = { ...next[event] }
  if (on === null || (account[event]?.[channel] ?? true) === on) delete entry[channel]
  else entry[channel] = on
  if (Object.keys(entry).length) next[event] = entry
  else delete next[event]
  return next
}

/** Whether a board overrides any cell. */
export function hasOverrides(board: NotificationPrefs | null | undefined): boolean {
  return !!board && notificationEvents.some(e => Object.keys(board[e] ?? {}).length > 0)
}
