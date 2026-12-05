import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import HomePage from '~/pages/index.vue'
import { homeSectionsKey, serializeHomeSections } from '~/utils/homeSections'

mockNuxtImport('useUserSession', () => () => ({ user: ref({ id: 'u1', name: 'Me' }), loggedIn: ref(true) }))

const board = (id: string, name: string, teamId: string | null, starred = false) => ({
  id, name, teamId, teamName: null, role: 'owner', starred, archivedAt: null, background: null, accent: null,
  columnCount: 0, cardCount: 0, members: [],
})
registerEndpoint('/api/boards', () => [board('b1', 'Personal board', null, true), board('b2', 'Team board', 't1')])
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
