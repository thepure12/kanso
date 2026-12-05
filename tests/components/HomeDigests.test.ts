import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import HomeDigests from '~/components/HomeDigests.vue'
import { newDigest, type Digest, type HomeDigest } from '#shared/digests'

const digest = (id: string, name: string): Digest => ({ ...newDigest('UTC'), id, name, showOnHome: true, nextRunAt: '2026-12-04T07:00:00.000Z', lastSentAt: null })

let home: HomeDigest[] = []
const patches: { id: string, body: unknown }[] = []
registerEndpoint('/api/account/digests/home', () => home)
registerEndpoint('/api/account/digests/d1', { method: 'PATCH', handler: async (event) => {
  const { readBody } = await import('h3')
  patches.push({ id: 'd1', body: await readBody(event) })
  home = home.filter(h => h.digest.id !== 'd1')
  return {}
} })

describe('HomeDigests', () => {
  it('shows nothing when no digest is marked for the home page', async () => {
    home = []
    clearNuxtData('home-digests')
    const w = await mountSuspended(HomeDigests)
    expect(w.find('[data-testid="home-digests"]').exists()).toBe(false)
  })

  it('shows each marked digest with its latest run, and hides one', async () => {
    home = [
      { digest: digest('d1', 'Morning'), run: { id: 'r1', digestId: 'd1', createdAt: '2026-12-03T07:00:00.000Z', emailed: false, content: { items: null, due: null, cards: [{ boardId: 'b1', boardName: 'Kanso', cardId: 'c1', cardTitle: 'Fix the login', columnTitle: 'Doing', dueDate: null, priority: null }] } } },
      { digest: digest('d2', 'Weekly'), run: null },
    ]
    clearNuxtData('home-digests')
    const w = await mountSuspended(HomeDigests)
    expect(w.text()).toContain('Morning')
    expect(w.text()).toContain('Fix the login')
    expect(w.text()).toContain('Weekly')
    expect(w.text()).toContain('Not run yet')
    expect(w.find('a[href="/digests?digest=d1"]').exists()).toBe(true)

    await w.find('[data-digest-id="d1"] button[aria-label="Hide from the home page"]').trigger('click')
    await flushPromises()
    expect(patches).toEqual([{ id: 'd1', body: { showOnHome: false } }])
    await vi.waitFor(() => expect(w.text()).not.toContain('Morning'))
    expect(w.text()).toContain('Weekly')
  })

  it('folds the section and remembers it on this device', async () => {
    localStorage.removeItem('kanban:home-collapsed')
    home = [{ digest: digest('d2', 'Weekly'), run: null }]
    clearNuxtData('home-digests')
    const w = await mountSuspended(HomeDigests)
    const toggle = w.find('[data-testid="section-toggle"]')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    await toggle.trigger('click')
    expect(w.text()).not.toContain('Weekly')
    expect(w.find('[data-testid="section-toggle"]').attributes('aria-expanded')).toBe('false')
    expect(JSON.parse(localStorage.getItem('kanban:home-collapsed')!)).toEqual(['digests'])
    await w.find('[data-testid="section-toggle"]').trigger('click')
    expect(w.text()).toContain('Weekly')
    expect(localStorage.getItem('kanban:home-collapsed')).toBeNull()
  })
})
