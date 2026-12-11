import { mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it } from 'vitest'
import { VueDraggable } from 'vue-draggable-plus'
import BoardSwimlanes from '~/components/BoardSwimlanes.vue'
import BoardCard from '~/components/BoardCard.vue'
import type { Card, Column } from '#shared/types/board'

const card = (id: string, over: Partial<Card> = {}): Card => ({
  id, columnId: 'c1', title: `Card ${id}`, description: '', position: 1,
  assigneeIds: [], tagIds: [], startDate: null, dueDate: null, priority: null, estimate: null, coverAttachmentId: null,
  checklist: { done: 0, total: 0 }, commentCount: 0, attachmentCount: 0, timeMinutes: 0, watching: false, blockerIds: [], fields: {}, ...over,
})
const columns: Column[] = [
  { id: 'c1', title: 'To do', position: 1, color: null, wipLimit: null, rules: [] },
  { id: 'c2', title: 'Done', position: 2, color: null, wipLimit: null, rules: [] },
]

describe('BoardSwimlanes', () => {
  it('moves a card dropped on a collapsed column to its end, taking the lane', async () => {
    const lists = { c1: [card('a', { priority: 'high' })], c2: [card('b', { columnId: 'c2', priority: 'low' }), card('c', { columnId: 'c2', priority: 'low' })] }
    const w = await mountSuspended(BoardSwimlanes, {
      props: {
        groupBy: 'priority', columns, columnWidth: () => 288, collapsed: (id: string) => id === 'c2', lists,
        tags: [], fields: [], members: [], visibleIds: new Set(['a', 'b', 'c']), blockedIds: new Set(),
        canEdit: true, dragDisabled: false, today: '2026-11-20',
      },
    })
    const target = w.findAllComponents(VueDraggable).find(d => d.attributes('data-collapsed-column') === 'c2' && d.attributes('data-lane') === 'low')!
    expect(target).toBeTruthy()
    const item = document.createElement('div')
    item.dataset.cardId = 'a'
    target.vm.$emit('add', { item })
    await new Promise(r => setTimeout(r))
    expect(w.emitted('move')).toEqual([[lists.c1[0], 'c2', 2, 'low']])
  })

  it('hides filtered cards and leaves unchanged cards alone when the filter changes', async () => {
    const lists = { c1: [card('a'), card('b'), card('c')], c2: [] }
    const w = await mountSuspended(BoardSwimlanes, {
      props: {
        groupBy: 'priority', columns, columnWidth: () => 288, collapsed: () => false, lists,
        tags: [], fields: [], members: [], visibleIds: new Set(['a', 'b', 'c']), blockedIds: new Set(),
        canEdit: true, dragDisabled: false, today: '2026-11-20',
      },
    })
    const cards = () => Object.fromEntries(w.findAllComponents(BoardCard).map(c => [c.props('card').id, c]))
    const before = Object.fromEntries(Object.entries(cards()).map(([id, c]) => [id, c.vm.$.subTree]))
    await w.setProps({ visibleIds: new Set(['a', 'c']) })
    const after = cards()
    expect(after.b!.classes()).toContain('hidden')
    expect(after.a!.classes()).not.toContain('hidden')
    expect((after.b!.element as HTMLElement).getAttribute('style') ?? '').not.toContain('display')
    // A directive (v-show) on BoardCard re-rendered every card on each parent render; a reload caused
    // by someone else's change then froze large boards. Cards whose props stayed the same keep their render.
    expect(after.a!.vm.$.subTree).toBe(before.a)
    expect(after.c!.vm.$.subTree).toBe(before.c)
  })
  it('does not mount filtered cards while drag is off', async () => {
    const lists = { c1: [card('a'), card('b'), card('c')], c2: [] }
    const w = await mountSuspended(BoardSwimlanes, {
      props: {
        groupBy: 'priority', columns, columnWidth: () => 288, collapsed: () => false, lists,
        tags: [], fields: [], members: [], visibleIds: new Set(['a', 'b', 'c']), blockedIds: new Set(),
        canEdit: true, dragDisabled: true, today: '2026-11-20',
      },
    })
    const cards = () => Object.fromEntries(w.findAllComponents(BoardCard).map(c => [c.props('card').id, c]))
    const before = Object.fromEntries(Object.entries(cards()).map(([id, c]) => [id, c.vm.$.subTree]))
    await w.setProps({ visibleIds: new Set(['a', 'c']) })
    const after = cards()
    expect(Object.keys(after).sort()).toEqual(['a', 'c'])
    expect(after.a!.vm.$.subTree).toBe(before.a)
    expect(after.c!.vm.$.subTree).toBe(before.c)
    await w.setProps({ visibleIds: new Set(['a', 'b', 'c']) })
    expect(Object.keys(cards()).sort()).toEqual(['a', 'b', 'c'])
  })

  it('selects cards like the board view, ranges within the lane cell', async () => {
    const lists = { c1: [card('a', { priority: 'high' }), card('b', { priority: 'low' }), card('c', { priority: 'high' })], c2: [] }
    const w = await mountSuspended(BoardSwimlanes, {
      props: {
        groupBy: 'priority', columns, columnWidth: () => 288, collapsed: () => false, lists,
        tags: [], fields: [], members: [], visibleIds: new Set(['a', 'b', 'c']), blockedIds: new Set(),
        canEdit: true, dragDisabled: false, today: '2026-11-20',
        selectable: true, selectedIds: new Set(['a']),
      },
    })
    const cards = () => Object.fromEntries(w.findAllComponents(BoardCard).map(c => [c.props('card').id, c]))
    expect(cards().a!.props('selected')).toBe(true)
    expect(cards().a!.props('selecting')).toBe(true)
    expect(cards().c!.props('selected')).toBe(false)
    cards().c!.vm.$emit('select', true)
    // The scope is the card's cell (lane × column), so a Shift range skips the other lanes' cards.
    expect(w.emitted('select')).toEqual([['c', true, ['a', 'c']]])
  })

  it('offers no selection unless asked', async () => {
    const lists = { c1: [card('a')], c2: [] }
    const w = await mountSuspended(BoardSwimlanes, {
      props: {
        groupBy: 'priority', columns, columnWidth: () => 288, collapsed: () => false, lists,
        tags: [], fields: [], members: [], visibleIds: new Set(['a']), blockedIds: new Set(),
        canEdit: true, dragDisabled: false, today: '2026-11-20',
      },
    })
    expect(w.findComponent(BoardCard).props('selectable')).toBe(false)
  })
})
