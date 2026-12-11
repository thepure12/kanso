// Calendar feed text (server/utils/ical.ts): RFC 5545 escaping, folding and the card events.
import { describe, expect, it } from 'vitest'
import { buildCalendar, cardEvents, foldLine, icalText, nextDay } from '../../server/utils/ical'
import { serverI18n } from '../../server/utils/i18n'
import type { MyWorkCard } from '../../shared/types/myWork'

const card = (over: Partial<MyWorkCard>): MyWorkCard => ({
  id: 'c1', title: 'Write docs', boardId: 'b1', boardName: 'Kanso', columnId: 'col', columnTitle: 'To do',
  startDate: null, dueDate: null, priority: null, estimate: null, assigned: true, watching: false,
  done: false, completed: false, checklistItems: [], assignees: [], tags: [], ...over,
})

describe('ical text', () => {
  it('escapes backslashes, separators and new lines', () => {
    expect(icalText('a\\b; c, d\ne')).toBe('a\\\\b\\; c\\, d\\ne')
  })

  it('folds lines at 75 octets without splitting characters', () => {
    const line = `SUMMARY:${'ä'.repeat(60)}`
    const folded = foldLine(line)
    const parts = folded.split('\r\n')
    expect(parts.length).toBeGreaterThan(1)
    for (const p of parts) expect(Buffer.byteLength(p)).toBeLessThanOrEqual(75)
    expect(parts.slice(1).every(p => p.startsWith(' '))).toBe(true)
    expect(parts.map((p, i) => i ? p.slice(1) : p).join('')).toBe(line)
    expect(foldLine('short')).toBe('short')
  })

  it('steps to the next day across months and years', () => {
    expect(nextDay('2026-12-31')).toBe('2027-01-01')
    expect(nextDay('2028-02-28')).toBe('2028-02-29')
  })
})

describe('buildCalendar', () => {
  it('writes all-day events with an exclusive end, CRLF line ends', () => {
    const text = buildCalendar('My work', [{ uid: 'card-1@kanso', start: '2026-12-10', end: '2026-12-12', summary: 'Ship, it', url: 'https://x.test/b' }], new Date('2026-12-11T14:46:07.123Z'))
    expect(text.endsWith('\r\n')).toBe(true)
    expect(text.split('\r\n')).toEqual(expect.arrayContaining([
      'BEGIN:VCALENDAR', 'X-WR-CALNAME:My work', 'UID:card-1@kanso', 'DTSTAMP:20261211T144607Z',
      'DTSTART;VALUE=DATE:20261210', 'DTEND;VALUE=DATE:20261213', 'SUMMARY:Ship\\, it', 'URL:https://x.test/b', 'END:VCALENDAR',
    ]))
    expect(text.replace(/\r\n/g, '')).not.toMatch(/\n/)
  })
})

describe('cardEvents', () => {
  const en = serverI18n('en')

  it('spans start to due, links the card and marks done cards', () => {
    const [e] = cardEvents([card({ startDate: '2026-12-01', dueDate: '2026-12-05', done: true })], 'https://x.test/kanso', en)
    expect(e).toEqual({
      uid: 'card-c1@kanso', start: '2026-12-01', end: '2026-12-05', summary: '✓ Write docs',
      description: 'Kanso › To do\nhttps://x.test/kanso/boards/b1?card=c1', url: 'https://x.test/kanso/boards/b1?card=c1',
    })
  })

  it('uses one day for a lone date and the due date when start comes after it', () => {
    expect(cardEvents([card({ dueDate: '2026-12-05' })], null, en)[0]).toMatchObject({ start: '2026-12-05', end: '2026-12-05', summary: 'Write docs', description: 'Kanso › To do' })
    expect(cardEvents([card({ startDate: '2026-12-01' })], null, en)[0]).toMatchObject({ start: '2026-12-01', end: '2026-12-01', summary: 'Starts: Write docs' })
    expect(cardEvents([card({ startDate: '2026-12-09', dueDate: '2026-12-05' })], null, en)[0]).toMatchObject({ start: '2026-12-05', end: '2026-12-05' })
    expect(cardEvents([card({ startDate: '2026-12-01' })], null, serverI18n('de'))[0]!.summary).toBe('Beginnt: Write docs')
  })

  it('adds the caller\'s checklist items with a due date', () => {
    const events = cardEvents([card({ checklistItems: [{ id: 'i1', text: 'Proofread', dueDate: '2026-12-03' }, { id: 'i2', text: 'Later', dueDate: null }] })], null, en)
    expect(events).toEqual([{ uid: 'checklist-item-i1@kanso', start: '2026-12-03', end: '2026-12-03', summary: 'Write docs › Proofread', description: 'Kanso › To do', url: undefined }])
  })
})
