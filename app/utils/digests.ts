import type { I18nContext } from '#shared/i18n'
import { digestWeekdays } from '#shared/digests'

/** Short weekday name of ISO day `day` (1 = Monday) in `locale`. */
export function weekdayName(day: number, locale: string, width: 'short' | 'long' = 'short'): string {
  // 2024-01-01 was a Monday.
  return new Intl.DateTimeFormat(locale, { weekday: width, timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, day)))
}

/** "Every day at 07:00", "Weekdays at 07:00", "Mon, Thu at 07:00", with the zone when it is not the browser's. */
export function describeDigestSchedule(d: { sendTime: string, weekdays: number[], timeZone: string }, i18n: I18nContext, localZone?: string): string {
  const days = [...new Set(d.weekdays)].sort()
  const when = days.length === digestWeekdays.length
    ? i18n.t('account.digests.everyDay', { time: d.sendTime })
    : days.join() === '1,2,3,4,5'
      ? i18n.t('account.digests.weekdaysAt', { time: d.sendTime })
      : i18n.t('account.digests.daysAt', { days: days.map(n => weekdayName(n, i18n.locale)).join(', '), time: d.sendTime })
  return localZone && localZone !== d.timeZone ? `${when} (${d.timeZone})` : when
}

/** The browser's IANA time zone. */
export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

/** Time zones the browser knows, with `current` kept in the list. */
export function timeZoneOptions(current: string): string[] {
  const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  return all.includes(current) ? all : [current, ...all]
}
