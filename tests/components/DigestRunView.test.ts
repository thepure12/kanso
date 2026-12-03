import { mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it } from 'vitest'
import DigestRunView from '~/components/DigestRunView.vue'
import type { DigestRunContent } from '#shared/digests'

const card = { boardId: 'b1', boardName: 'Kanso', cardId: 'c1', cardTitle: 'Ship it' }

describe('DigestRunView', () => {
  it('shows the sections the run holds, linking to the cards', async () => {
    const content: DigestRunContent = {
      cards: [{ ...card, columnTitle: 'Doing', dueDate: '2026-12-01', priority: 'high' }],
      items: [{ ...card, actorName: 'Ann', kind: 'commented', data: {}, createdAt: '2026-12-03T08:00:00Z' }],
      due: null,
    }
    const w = await mountSuspended(DigestRunView, { props: { content, today: '2026-12-03' } })
    expect(w.find('[data-section="cards"]').text()).toContain('Doing')
    expect(w.find('[data-section="cards"]').text()).toContain('High')
    expect(w.find('[data-section="items"]').text()).toContain('Ann')
    expect(w.find('[data-section="due"]').exists()).toBe(false)
    expect(w.find('a[href="/boards/b1?card=c1"]').exists()).toBe(true)
  })

  it('lists board activity per board and card, with the count left out', async () => {
    const content: DigestRunContent = {
      cards: null,
      items: null,
      due: null,
      activity: {
        entries: [
          { ...card, actorName: 'Ann', kind: 'moved', data: { from: 'Todo', to: 'Doing' }, createdAt: '2026-12-03T08:00:00Z' },
          { ...card, actorName: null, kind: 'archived', data: { automation: true }, createdAt: '2026-12-03T09:00:00Z' },
        ],
        more: 2,
      },
    }
    const w = await mountSuspended(DigestRunView, { props: { content, today: '2026-12-03' } })
    const section = w.find('[data-section="activity"]')
    expect(section.text()).toContain('Kanso')
    expect(section.text()).toContain('Ship it')
    expect(section.text()).toContain('Ann')
    expect(section.text()).toContain('Doing')
    expect(section.text()).toContain('Automation')
    expect(section.text()).toContain('2 more')
    expect(section.find('a[href="/boards/b1?card=c1"]').exists()).toBe(true)
    expect(w.text()).not.toContain('Nothing to report')
  })

  it('says when there is nothing to report', async () => {
    const w = await mountSuspended(DigestRunView, { props: { content: { items: [], due: [], cards: null }, today: '2026-12-03' } })
    expect(w.text()).toContain('Nothing to report')
  })
})
