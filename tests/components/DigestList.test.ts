import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import DigestList from '~/components/DigestList.vue'
import type { Digest } from '#shared/digests'

const morning: Digest = {
  id: 'd1', name: 'Morning', sendTime: '07:00', timeZone: 'UTC', weekdays: [1, 2, 3, 4, 5],
  includeNotifications: true, includeDue: true, cards: null, active: true, sendEmail: true,
  nextRunAt: '2026-12-04T07:00:00Z', lastSentAt: null,
}
registerEndpoint('/api/account/digests', { method: 'GET', handler: () => [morning] })
let optionsLoaded = 0
registerEndpoint('/api/my-work/options', {
  method: 'GET',
  handler: () => {
    optionsLoaded++
    return { boards: [], columns: [], tags: [], people: [] }
  },
})

describe('DigestList', () => {
  it('links to the digests page on /account', async () => {
    const w = await mountSuspended(DigestList)
    await flushPromises()
    expect(w.text()).toContain('Morning')
    expect(w.find('a[href="/digests"]').exists()).toBe(true)
    expect(w.find('h2').exists()).toBe(true)
  })

  it('leaves out the link and heading when embedded on /digests', async () => {
    const w = await mountSuspended(DigestList, { props: { embedded: true } })
    await flushPromises()
    expect(w.text()).toContain('Morning')
    expect(w.find('a[href="/digests"]').exists()).toBe(false)
    expect(w.find('h2').exists()).toBe(false)
  })

  it('opens the add dialog at once with startAdding', async () => {
    optionsLoaded = 0
    await mountSuspended(DigestList, { props: { embedded: true, startAdding: true } })
    await flushPromises()
    expect(optionsLoaded).toBe(1)
  })
})
