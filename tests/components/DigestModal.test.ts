import { mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import DigestModal from '~/components/DigestModal.vue'
import type { Digest } from '#shared/digests'
import type { MyWorkOptions } from '#shared/types/myWork'

const options: MyWorkOptions = { boards: [{ id: 'b1', name: 'Kanso' }], columns: ['Doing'], tags: [], people: [] } as unknown as MyWorkOptions

async function mount(digest?: Digest) {
  const w = await mountSuspended(DigestModal, { attachTo: document.body, props: { digest, options }, attrs: { open: true } })
  await flushPromises()
  return w
}

const button = (text: string) => [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === text || b.getAttribute('aria-label') === text) as HTMLButtonElement
const submit = async () => {
  ;(document.body.querySelector('button[type="submit"]') as HTMLButtonElement).click()
  await flushPromises()
}

describe('DigestModal', () => {
  it('saves a new digest with the picked days and a card list', async () => {
    const w = await mount()
    const name = document.body.querySelector('input[maxlength="50"]') as HTMLInputElement
    name.value = '  Morning  '
    name.dispatchEvent(new Event('input'))
    button('Saturday').click()
    button('Sunday').click()
    ;[...document.body.querySelectorAll('button[role="switch"]')].find(s => s.closest('div')?.parentElement?.textContent?.includes('Card list'))?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    await submit()
    const [[saved]] = w.emitted('close') as [[Record<string, unknown>]]
    expect(saved).toMatchObject({ name: 'Morning', sendTime: '07:00', weekdays: [1, 2, 3, 4, 5], includeNotifications: true, includeDue: true, dueBoardIds: [], active: true, sendEmail: true, showOnHome: false, activity: null })
    expect(saved.cards).toMatchObject({ people: 'assigned', columns: [] })
    w.unmount()
  })

  it('keeps the board activity settings, dropping boards no longer offered', async () => {
    const digest = {
      id: 'd1', name: 'Boards', sendTime: '07:00', timeZone: 'UTC', weekdays: [1], includeNotifications: false, includeDue: false, cards: null,
      activity: { boardIds: ['b1', 'gone'], kinds: ['moved'] }, active: true, sendEmail: true, showOnHome: false, nextRunAt: null, lastSentAt: null,
    } as Digest
    const w = await mount(digest)
    expect(document.body.textContent).toContain('Kanso')
    await submit()
    const [[saved]] = w.emitted('close') as [[Record<string, unknown>]]
    expect(saved.activity).toEqual({ boardIds: ['b1'], kinds: ['moved'], details: false })
    w.unmount()
  })

  it('keeps the due soon boards, dropping boards no longer offered', async () => {
    const digest = {
      id: 'd1', name: 'Due', sendTime: '07:00', timeZone: 'UTC', weekdays: [1], includeNotifications: false, includeDue: true, dueBoardIds: ['b1', 'gone'], cards: null,
      activity: null, active: true, sendEmail: true, showOnHome: false, nextRunAt: null, lastSentAt: null,
    } as Digest
    const w = await mount(digest)
    expect(document.body.querySelector('[data-testid="digest-due-boards"]')?.textContent).toContain('Kanso')
    await submit()
    const [[saved]] = w.emitted('close') as [[Record<string, unknown>]]
    expect(saved.dueBoardIds).toEqual(['b1'])
    w.unmount()
  })

  it('keeps the notification boards, dropping boards no longer offered', async () => {
    const digest = {
      id: 'd1', name: 'Boards', sendTime: '07:00', timeZone: 'UTC', weekdays: [1], includeNotifications: true, includeDue: false, cards: null,
      notificationBoardIds: ['b1', 'gone'], activity: null, active: true, sendEmail: true, showOnHome: false, nextRunAt: null, lastSentAt: null,
    } as Digest
    const w = await mount(digest)
    expect(document.body.querySelector('[data-testid="digest-notification-boards"]')?.textContent).toContain('Kanso')
    await submit()
    expect((w.emitted('close') as [[Record<string, unknown>]])[0][0].notificationBoardIds).toEqual(['b1'])
    w.unmount()
  })

  it('sends every board when no notification board is left', async () => {
    const digest = {
      id: 'd1', name: 'Boards', sendTime: '07:00', timeZone: 'UTC', weekdays: [1], includeNotifications: true, includeDue: false, cards: null,
      notificationBoardIds: ['gone'], activity: null, active: true, sendEmail: true, showOnHome: false, nextRunAt: null, lastSentAt: null,
    } as Digest
    const w = await mount(digest)
    await submit()
    expect((w.emitted('close') as [[Record<string, unknown>]])[0][0].notificationBoardIds).toBeNull()
    w.unmount()
  })

  it('keeps the period, own changes and entry cap of the board activity', async () => {
    const digest = {
      id: 'd1', name: 'Boards', sendTime: '07:00', timeZone: 'UTC', weekdays: [1], includeNotifications: false, includeDue: false, cards: null,
      activity: { boardIds: [], kinds: [], lookBackDays: 7, includeOwn: true, maxEntries: 500 }, active: true, sendEmail: true, showOnHome: false, nextRunAt: null, lastSentAt: null,
    } as Digest
    const w = await mount(digest)
    expect(document.body.textContent).toContain('Last 7 days')
    expect(document.body.textContent).toContain('500 entries')
    await submit()
    const [[saved]] = w.emitted('close') as [[Record<string, unknown>]]
    expect(saved.activity).toEqual({ boardIds: [], kinds: [], details: false, lookBackDays: 7, includeOwn: true, maxEntries: 500 })
    w.unmount()
  })

  it('needs a name and at least one day', async () => {
    const w = await mount()
    for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']) button(day).click()
    await flushPromises()
    expect(document.body.textContent).toContain('Pick at least one day')
    await submit()
    expect(w.emitted('close')).toBeUndefined()
    expect(document.body.textContent).toContain('Enter a name')
    w.unmount()
  })
})
