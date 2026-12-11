import type { I18nContext } from '#shared/i18n'
import type { MyWorkCard } from '#shared/types/myWork'

/** One all-day event: `start` to `end` inclusive, both YYYY-MM-DD. */
export interface CalendarEvent {
  uid: string
  start: string
  end: string
  summary: string
  description?: string
  url?: string
}

/** TEXT value escaping (RFC 5545 3.3.11). */
export function icalText(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n')
}

/** Folds a content line at 75 octets (RFC 5545 3.1), never inside a UTF-8 character. */
export function foldLine(line: string): string {
  const parts: string[] = []
  let current = ''
  let octets = 0
  for (const ch of line) {
    const size = Buffer.byteLength(ch)
    // Continuation lines start with a space, which counts towards their 75.
    if (octets + size > 75) {
      parts.push(current)
      current = ' '
      octets = 1
    }
    current += ch
    octets += size
  }
  parts.push(current)
  return parts.join('\r\n')
}

const dateValue = (d: string) => d.replace(/-/g, '')

/** The day after a YYYY-MM-DD date (DTEND of an all-day event is exclusive). */
export function nextDay(d: string): string {
  const t = new Date(`${d}T00:00:00Z`)
  t.setUTCDate(t.getUTCDate() + 1)
  return t.toISOString().slice(0, 10)
}

/** UTC date-time form, e.g. 20261211T144607Z. */
function stamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')
}

/** A VCALENDAR with all-day VEVENTs, CRLF line ends, folded lines. */
export function buildCalendar(name: string, events: CalendarEvent[], now = new Date()): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Kanso//Calendar feed//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${icalText(name)}`,
    // How often clients should fetch again (Apple, Outlook; Google decides itself).
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ]
  const dtstamp = stamp(now)
  for (const e of events) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${e.uid}`,
      `DTSTAMP:${dtstamp}`,
      `DTSTART;VALUE=DATE:${dateValue(e.start)}`,
      `DTEND;VALUE=DATE:${dateValue(nextDay(e.end))}`,
      `SUMMARY:${icalText(e.summary)}`,
    )
    if (e.description) lines.push(`DESCRIPTION:${icalText(e.description)}`)
    if (e.url) lines.push(`URL:${e.url}`)
    lines.push('TRANSP:TRANSPARENT', 'END:VEVENT')
  }
  lines.push('END:VCALENDAR')
  return lines.map(foldLine).join('\r\n') + '\r\n'
}

/**
 * The events of a feed's cards: one per card with a start or due date (from
 * start to due; only one of them = that day; a start after the due date is
 * left at the due date), and one per open checklist item assigned to the
 * feed's owner with a due date. Done cards get a check mark. `site` (with
 * base path, no trailing slash) makes the card links; null leaves them out.
 */
export function cardEvents(cards: MyWorkCard[], site: string | null, i18n: I18nContext): CalendarEvent[] {
  const { t } = i18n
  const events: CalendarEvent[] = []
  for (const c of cards) {
    const url = site ? `${site}/boards/${c.boardId}?card=${c.id}` : undefined
    const where = `${c.boardName} › ${c.columnTitle}`
    const description = url ? `${where}\n${url}` : where
    const title = c.done ? `✓ ${c.title}` : c.title
    if (c.startDate || c.dueDate) {
      const start = c.startDate && (!c.dueDate || c.startDate <= c.dueDate) ? c.startDate : c.dueDate!
      const summary = c.dueDate ? title : t('calendarFeeds.starts', { title })
      events.push({ uid: `card-${c.id}@kanso`, start, end: c.dueDate ?? start, summary, description, url })
    }
    for (const item of c.checklistItems) {
      if (!item.dueDate) continue
      events.push({ uid: `checklist-item-${item.id}@kanso`, start: item.dueDate, end: item.dueDate, summary: `${c.title} › ${item.text}`, description, url })
    }
  }
  return events
}
