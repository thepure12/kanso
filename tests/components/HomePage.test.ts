import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import HomePage from '~/pages/index.vue'
import { homeSectionsKey, serializeHomeSections } from '~/utils/homeSections'
import { homeTilesKey, serializeHomeTiles } from '~/utils/homeTiles'

mockNuxtImport('useUserSession', () => () => ({ user: ref({ id: 'u1', name: 'Me' }), loggedIn: ref(true) }))

const board = (id: string, name: string, teamId: string | null, starred = false) => ({
  id, name, teamId, teamName: null, role: 'owner', starred, archivedAt: null, background: null, accent: null,
  columnCount: 0, cardCount: 0, members: [],
})
registerEndpoint('/api/boards', () => [board('b1', 'Personal board', null, true), board('b2', 'Team board', 't1'), board('b3', 'Second personal board', null)])
registerEndpoint('/api/teams', () => [{ id: 't1', name: 'Design', role: 'owner', members: [], invites: [] }])
registerEndpoint('/api/views', () => [])
registerEndpoint('/api/account/digests/home', () => [])

const sectionOrder = (w: Awaited<ReturnType<typeof mountSuspended>>) =>
  w.findAll('[data-testid="starred"], [data-team-id], [data-testid="personal"]').map(s => s.attributes('data-testid') ?? `team:${s.attributes('data-team-id')}`)

describe('home page sections', () => {
  it('shows the default order, then the stored one', async () => {
    localStorage.removeItem(homeSectionsKey)
    let w = await mountSuspended(HomePage)
    await flushPromises()
    expect(sectionOrder(w)).toEqual(['starred', 'team:t1', 'personal'])
    w.unmount()

    localStorage.setItem(homeSectionsKey, serializeHomeSections(['personal', 'team:t1', 'starred'], 'u1'))
    w = await mountSuspended(HomePage)
    await flushPromises()
    expect(sectionOrder(w)).toEqual(['personal', 'team:t1', 'starred'])
    w.unmount()
    localStorage.removeItem(homeSectionsKey)
  })
})

describe('home page tile order', () => {
  const personalTiles = (w: Awaited<ReturnType<typeof mountSuspended>>) =>
    w.findAll('[data-testid="personal"] [data-tile-id]').map(a => a.attributes('data-tile-id'))

  it('shows the stored order per section and resets it', async () => {
    localStorage.setItem(homeTilesKey, serializeHomeTiles({ personal: ['b3', 'b1'] }, 'u1'))
    const w = await mountSuspended(HomePage)
    await flushPromises()
    expect(personalTiles(w)).toEqual(['b3', 'b1'])
    // Starred keeps its own (default) order and has nothing to reset.
    expect(w.find('[data-testid="starred"] [data-testid="reset-tiles"]').exists()).toBe(false)

    await w.find('[data-testid="personal"] [data-testid="reset-tiles"]').trigger('click')
    expect(personalTiles(w)).toEqual(['b1', 'b3'])
    expect(localStorage.getItem(homeTilesKey)).toBeNull()
    w.unmount()
  })

  it('saves a keyboard move of a tile', async () => {
    localStorage.removeItem(homeTilesKey)
    const w = await mountSuspended(HomePage)
    await flushPromises()
    await w.find('[data-testid="personal"] [data-tile-id="b3"]').trigger('keydown', { key: 'ArrowLeft', altKey: true, shiftKey: true })
    expect(personalTiles(w)).toEqual(['b3', 'b1'])
    expect(JSON.parse(localStorage.getItem(homeTilesKey)!)).toEqual({ userId: 'u1', orders: { personal: ['b3', 'b1'] } })
    w.unmount()
    localStorage.removeItem(homeTilesKey)
  })
})
