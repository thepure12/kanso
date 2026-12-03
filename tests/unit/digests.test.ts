import { describe, expect, it } from 'vitest'
import { describeDigestSchedule, weekdayName } from '../../app/utils/digests'
import { cleanMyWorkConfig, myWorkConfigComplete } from '../../app/utils/myWork'
import { createDigestSchema, newDigest, todayIn } from '../../shared/digests'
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
})

describe('My work query helpers', () => {
  it('needs people for people = people and drops stale user ids', () => {
    const c = { ...emptyMyWorkPanelConfig(), people: 'people' as const }
    expect(myWorkConfigComplete(c)).toBe(false)
    expect(myWorkConfigComplete({ ...c, userIds: ['u'] })).toBe(true)
    expect(cleanMyWorkConfig({ ...c, people: 'assigned', userIds: ['u'] }).userIds).toEqual([])
  })
})
