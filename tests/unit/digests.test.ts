import { describe, expect, it } from 'vitest'
import { describeDigestSchedule, weekdayName } from '../../app/utils/digests'
import { cleanMyWorkConfig, myWorkConfigComplete } from '../../app/utils/myWork'
import { createDigestSchema, updateDigestSchema, digestActivitySchema, digestActivitySince, groupDigestActivity, newDigest, newestDigestActivity, todayIn, type DigestActivityEntry } from '../../shared/digests'
import { digestActivityMail } from '../../server/utils/digests'
import { emptyMyWorkPanelConfig } from '../../shared/myWork'
import { serverI18n } from '../../server/utils/i18n'

const en = serverI18n('en')
const de = serverI18n('de')

describe('describeDigestSchedule', () => {
  const d = { sendTime: '07:00', weekdays: [1, 2, 3, 4, 5, 6, 7], timeZone: 'Europe/Berlin' }
  it('names every day, Monday to Friday or the picked days', () => {
    expect(describeDigestSchedule(d, en)).toBe('Every day at 07:00')
    expect(describeDigestSchedule({ ...d, weekdays: [5, 4, 3, 2, 1] }, en)).toBe('Monday to Friday at 07:00')
    expect(describeDigestSchedule({ ...d, weekdays: [4, 1] }, en)).toBe('Mon, Thu at 07:00')
    expect(describeDigestSchedule({ ...d, weekdays: [1] }, de)).toBe(`${weekdayName(1, 'de')} um 07:00`)
  })
  it('adds the zone only when it is not the browser\'s', () => {
    expect(describeDigestSchedule(d, en, 'Europe/Berlin')).toBe('Every day at 07:00')
    expect(describeDigestSchedule(d, en, 'America/New_York')).toBe('Every day at 07:00 (Europe/Berlin)')
  })
  it('names ISO weekdays', () => {
    expect(weekdayName(1, 'en', 'long')).toBe('Monday')
    expect(weekdayName(7, 'en')).toBe('Sun')
  })
})

describe('todayIn', () => {
  it('gives the date in the zone, and UTC for unknown zones', () => {
    const now = new Date('2026-12-02T23:30:00Z')
    expect(todayIn('UTC', now)).toBe('2026-12-02')
    expect(todayIn('Asia/Tokyo', now)).toBe('2026-12-03')
    expect(todayIn('America/Los_Angeles', now)).toBe('2026-12-02')
    expect(todayIn('Nowhere/Atlantis', now)).toBe('2026-12-02')
  })
})

describe('createDigestSchema', () => {
  it('sorts and dedupes weekdays and needs a section', () => {
    const base = { ...newDigest('UTC'), name: 'Daily' }
    expect(createDigestSchema.parse({ ...base, weekdays: [5, 1, 5] }).weekdays).toEqual([1, 5])
    expect(createDigestSchema.safeParse({ ...base, includeNotifications: false, includeDue: false }).success).toBe(false)
    expect(createDigestSchema.safeParse({ ...base, includeNotifications: false, includeDue: false, cards: emptyMyWorkPanelConfig() }).success).toBe(true)
    expect(createDigestSchema.safeParse({ ...base, sendTime: '7:00' }).success).toBe(false)
    expect(createDigestSchema.safeParse({ ...base, weekdays: [] }).success).toBe(false)
  })

  it('takes board activity as a section, deduping boards and kinds and refusing unknown kinds', () => {
    const base = { ...newDigest('UTC'), name: 'Daily', includeNotifications: false, includeDue: false }
    const b = '7c9dfede-2b8b-4773-bb65-5043705a0ae9'
    expect(createDigestSchema.parse({ ...base, activity: { boardIds: [b, b], kinds: ['moved', 'moved'] } }).activity).toEqual({ boardIds: [b], kinds: ['moved'] })
    expect(createDigestSchema.safeParse({ ...base, activity: { boardIds: [], kinds: ['nope'] } }).success).toBe(false)
    expect(createDigestSchema.parse({ ...newDigest('UTC'), name: 'Daily' }).activity).toBeNull()
  })
})

describe('notificationBoardIds', () => {
  it('dedupes boards and treats an empty list or none as every board', () => {
    const base = { ...newDigest('UTC'), name: 'Daily' }
    const b = '7c9dfede-2b8b-4773-bb65-5043705a0ae9'
    expect(createDigestSchema.parse(base).notificationBoardIds).toBeNull()
    expect(createDigestSchema.parse({ ...base, notificationBoardIds: undefined }).notificationBoardIds).toBeNull()
    expect(createDigestSchema.parse({ ...base, notificationBoardIds: [] }).notificationBoardIds).toBeNull()
    expect(createDigestSchema.parse({ ...base, notificationBoardIds: [b, b] }).notificationBoardIds).toEqual([b])
    expect(updateDigestSchema.parse({ notificationBoardIds: [] })).toEqual({ notificationBoardIds: null })
    expect(createDigestSchema.safeParse({ ...base, notificationBoardIds: ['nope'] }).success).toBe(false)
  })
})

describe('groupDigestActivity', () => {
  const e = (boardName: string, cardId: string, createdAt: string, kind: DigestActivityEntry['kind'] = 'commented'): DigestActivityEntry =>
    ({ boardId: boardName, boardName, cardId, cardTitle: `Card ${cardId}`, actorName: 'Ann', kind, data: {}, createdAt })

  it('groups by board name, then card by latest change, entries oldest first', () => {
    const groups = groupDigestActivity([
      e('Zeta', 'z1', '2026-12-03T08:00:00Z'),
      e('Alpha', 'a1', '2026-12-03T07:00:00Z'),
      e('Alpha', 'a2', '2026-12-03T09:00:00Z'),
      e('Alpha', 'a1', '2026-12-03T06:00:00Z', 'created'),
    ])
    expect(groups.map(g => g.boardName)).toEqual(['Alpha', 'Zeta'])
    expect(groups[0]!.cards.map(c => c.cardId)).toEqual(['a2', 'a1'])
    expect(groups[0]!.cards[1]!.entries.map(x => x.kind)).toEqual(['created', 'commented'])
  })

  it('words the entries for the mail', () => {
    const mail = digestActivityMail({ entries: [e('Alpha', 'a1', '2026-12-03T07:00:00Z', 'archived'), { ...e('Alpha', 'a1', '2026-12-03T08:00:00Z', 'restored'), actorName: null, data: { automation: true } }], more: 3 }, en)
    expect(mail.more).toBe(3)
    expect(mail.cards).toHaveLength(1)
    expect(mail.cards[0]!.lines).toEqual([{ text: `Ann ${en.t('activity.archived')}` }, { text: `${en.t('activity.automation')} ${en.t('activity.restored')}` }])
  })

  it('keeps the detail of an entry for the mail', () => {
    const mail = digestActivityMail({ entries: [{ ...e('Alpha', 'a1', '2026-12-03T07:00:00Z'), detail: 'Looks good' }], more: 0 }, en)
    expect(mail.cards[0]!.lines).toEqual([{ text: `Ann ${en.t('activity.commented')}`, detail: 'Looks good' }])
  })

  it('takes an optional details switch in the activity section', () => {
    expect(digestActivitySchema.parse({ boardIds: [], kinds: [], details: true })).toEqual({ boardIds: [], kinds: [], details: true })
    expect(digestActivitySchema.parse({ boardIds: [], kinds: [] })).toEqual({ boardIds: [], kinds: [] })
  })

  it('takes an optional period, own changes and entry cap', () => {
    const more = { boardIds: [], kinds: [], lookBackDays: 7, includeOwn: true, maxEntries: 500 }
    expect(digestActivitySchema.parse(more)).toEqual(more)
    expect(digestActivitySchema.safeParse({ ...more, lookBackDays: 31 }).success).toBe(false)
    expect(digestActivitySchema.safeParse({ ...more, maxEntries: 501 }).success).toBe(false)
  })

  it('starts the activity at the period, else the previous run, else a day back', () => {
    const now = new Date('2026-12-04T12:00:00Z')
    expect(digestActivitySince({ lookBackDays: 3 }, '2026-12-04T07:00:00Z', now).toISOString()).toBe('2026-12-01T12:00:00.000Z')
    expect(digestActivitySince({}, '2026-12-04T07:00:00Z', now).toISOString()).toBe('2026-12-04T07:00:00.000Z')
    expect(digestActivitySince({}, null, now).toISOString()).toBe('2026-12-03T12:00:00.000Z')
  })
})

describe('My work query helpers', () => {
  it('needs people for people = people and drops stale user ids', () => {
    const c = { ...emptyMyWorkPanelConfig(), people: 'people' as const }
    expect(myWorkConfigComplete(c)).toBe(false)
    expect(myWorkConfigComplete({ ...c, userIds: ['u'] })).toBe(true)
    expect(cleanMyWorkConfig({ ...c, people: 'assigned', userIds: ['u'] }).userIds).toEqual([])
  })
})

describe('newestDigestActivity', () => {
  it('lists every entry newest first across boards and cards', () => {
    const e = (cardId: string, boardId: string, createdAt: string): DigestActivityEntry =>
      ({ boardId, boardName: boardId, cardId, cardTitle: cardId, actorName: 'Ann', kind: 'moved', data: {}, createdAt })
    const entries = [e('c1', 'b1', '2026-12-03T08:00:00Z'), e('c2', 'b2', '2026-12-03T10:00:00Z'), e('c1', 'b1', '2026-12-03T09:00:00Z')]
    expect(newestDigestActivity(entries).map(x => x.createdAt)).toEqual(['2026-12-03T10:00:00Z', '2026-12-03T09:00:00Z', '2026-12-03T08:00:00Z'])
    expect(entries[0]!.createdAt).toBe('2026-12-03T08:00:00Z')
  })
})
