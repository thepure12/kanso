import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { describe, expect, it } from 'vitest'
import CalendarFeedList from '~/components/CalendarFeedList.vue'
import type { CalendarFeed } from '#shared/types/account'

const base = { createdAt: '2026-10-01T08:00:00Z', lastUsedAt: null, boardId: null, boardName: null }
const feeds: CalendarFeed[] = [
  { ...base, id: 'f1', name: 'Phone', prefix: 'kc_Ab12Cd3', lastUsedAt: '2026-10-13T08:00:00Z' },
  { ...base, id: 'f2', name: 'Team', prefix: 'kc_Zz98Yy7', boardId: 'b1', boardName: 'Roadmap' },
  { ...base, id: 'f3', name: 'Old', prefix: 'kc_Gone000', boardId: 'b2' },
]
registerEndpoint('/api/account/calendar-feeds', () => feeds)

describe('CalendarFeedList', () => {
  it('lists feeds with what they hold, their prefix and last use', async () => {
    const w = await mountSuspended(CalendarFeedList)
    const items = w.findAll('[data-testid="calendar-feed"]')
    expect(items).toHaveLength(3)
    expect(items[0]!.text()).toContain('Phone')
    expect(items[0]!.text()).toContain('My work')
    expect(items[0]!.text()).toContain('kc_Ab12Cd3')
    expect(items[0]!.text()).toContain('Last used')
    expect(items[1]!.text()).toContain('Board Roadmap')
    expect(items[1]!.text()).toContain('Never used')
    expect(items[2]!.text()).toContain('A board you no longer see')
  })
})
