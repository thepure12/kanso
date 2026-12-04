import { mockComponent, mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import DigestRunView from '~/components/DigestRunView.vue'
import type { DigestRunContent } from '#shared/digests'

mockComponent('ViewCardDialog', async () => {
  const { defineComponent, h } = await import('vue')
  return defineComponent({
    props: { boardId: String, cardId: String },
    emits: ['close', 'missing'],
    setup: (p, { emit }) => () => h('div', { 'data-dialog': `${p.boardId}:${p.cardId}`, 'onClick': () => emit('close') }),
  })
})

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
          { ...card, actorName: 'Ann', kind: 'commented', data: {}, createdAt: '2026-12-03T10:00:00Z', detail: 'Looks good to me' },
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
    expect(section.findAll('[data-detail]').map(d => d.text())).toEqual(['Looks good to me'])
    expect(section.find('a[href="/boards/b1?card=c1"]').exists()).toBe(true)
    expect(w.text()).not.toContain('Nothing to report')
  })

  it('says when there is nothing to report', async () => {
    const w = await mountSuspended(DigestRunView, { props: { content: { items: [], due: [], cards: null }, today: '2026-12-03' } })
    expect(w.text()).toContain('Nothing to report')
  })

  it('opens a clicked card in place, and follows the link on modified clicks or the board button', async () => {
    const content: DigestRunContent = { cards: [{ ...card, columnTitle: 'Doing', dueDate: null, priority: null }], items: null, due: null }
    const w = await mountSuspended(DigestRunView, {
      props: { content, today: '2026-12-03' },
    })
    const link = w.find('[data-section="cards"] a[href="/boards/b1?card=c1"]')
    const plain = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })

    link.element.dispatchEvent(plain)
    await flushPromises()
    expect(plain.defaultPrevented).toBe(true)
    expect(w.find('[data-dialog="b1:c1"]').exists()).toBe(true)

    await w.find('[data-dialog]').trigger('click')
    expect(w.find('[data-dialog]').exists()).toBe(false)

    const ctrl = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true })
    link.element.dispatchEvent(ctrl)
    await flushPromises()
    expect(w.find('[data-dialog]').exists()).toBe(false)

    const button = w.find('[data-section="cards"] [data-open-board]')
    expect(button.attributes('href')).toBe('/boards/b1?card=c1')
    const toBoard = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    button.element.dispatchEvent(toBoard)
    await flushPromises()
    expect(w.find('[data-dialog]').exists()).toBe(false)
  })
})
