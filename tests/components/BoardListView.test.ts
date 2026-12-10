import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import BoardListView from '~/components/BoardListView.vue'
import type { BoardField, Card, Column, Member } from '#shared/types/board'

const card = (id: string, over: Partial<Card> = {}): Card => ({
  id, columnId: 'c1', title: `Card ${id}`, description: '', position: 1,
  assigneeIds: [], tagIds: [], startDate: null, dueDate: null, priority: null, estimate: null, coverAttachmentId: null,
  checklist: { done: 0, total: 0 }, commentCount: 0, attachmentCount: 0, timeMinutes: 0, watching: false, blockerIds: [], fields: {},
  createdBy: null, createdByName: null, createdAt: '2026-10-01T12:00:00.000Z', ...over,
})
const columns: Column[] = [
  { id: 'c1', title: 'To do', position: 1, color: null, wipLimit: null, rules: [] },
  { id: 'c2', title: 'Done', position: 2, color: null, wipLimit: null, rules: [] },
]
const members: Member[] = [{ userId: 'u1', name: 'Alice', email: 'a@x', avatarUrl: null, role: 'owner', boardRole: 'owner', teamRole: null }]
const fields: BoardField[] = [
  { id: 'f1', name: 'Customer', kind: 'text', options: [], position: 1, showOnCard: true },
  { id: 'f2', name: 'Secret', kind: 'text', options: [], position: 2, showOnCard: false },
]
const cards = [
  card('b', { createdBy: 'u9', createdByName: 'Carol', priority: 'low', estimate: 2, timeMinutes: 90, assigneeIds: ['u1'], fields: { f1: 'Acme', f2: 'hidden' } }),
  card('a', { priority: 'urgent', columnId: 'c2', dueDate: '2026-10-01' }),
]
const mount = (canEdit = true, selectedIds = new Set<string>()) =>
  mountSuspended(BoardListView, { props: { cards, columns, members, tags: [], fields, canEdit, today: '2026-10-14', selectedIds } })
// Editors get a selection checkbox before the title.
const titles = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('tbody tr').map(r => r.findAll('td')[w.props('canEdit') ? 1 : 0]!.text())

describe('BoardListView', () => {
  it('shows a row per card with its details and custom fields on cards', async () => {
    const w = await mount()
    expect(titles(w)).toEqual(['Card b', 'Card a'])
    const text = w.text()
    expect(text).toContain('Customer')
    expect(text).toContain('Acme')
    expect(text).not.toContain('Secret')
    expect(text).toContain('1h 30m')
    expect(text).toContain('Alice')
    expect(text).toContain('Urgent')
    expect(text).toContain('Created by')
    expect(text).toContain('Carol')
  })

  it('sorts by a column header: ascending, descending, then board order', async () => {
    const w = await mount()
    const header = () => w.find('[aria-label^="Sort by Priority"]')
    await header().trigger('click')
    expect(titles(w)).toEqual(['Card a', 'Card b'])
    await header().trigger('click')
    expect(titles(w)).toEqual(['Card b', 'Card a'])
    await header().trigger('click')
    expect(titles(w)).toEqual(['Card b', 'Card a'])
    await w.find('[aria-label^="Sort by Title"]').trigger('click')
    expect(titles(w)).toEqual(['Card a', 'Card b'])
  })

  it('strikes through titles of completed cards only', async () => {
    const w = await mountSuspended(BoardListView, { props: {
      cards: [card('x', { completedAt: '2026-10-13T10:00:00.000Z' }), card('y', { columnId: 'c2' })],
      columns, members, tags: [], fields, canEdit: false, today: '2026-10-14', selectedIds: new Set<string>(),
    } })
    const button = (title: string) => w.findAll('tbody button').find(b => b.text() === title)!
    expect(button('Card x').classes()).toContain('line-through')
    expect(button('Card y').classes()).not.toContain('line-through')
  })

  it('opens a card from its title', async () => {
    const w = await mount()
    await w.findAll('tbody button').find(b => b.text() === 'Card a')!.trigger('click')
    expect(w.emitted('open')).toEqual([['a']])
  })

  it('offers a status select to editors only', async () => {
    const w = await mount()
    expect(w.find('[aria-label="Status of Card b"]').exists()).toBe(true)
    const viewer = await mount(false)
    expect(viewer.find('[aria-label="Status of Card b"]').exists()).toBe(false)
    expect(viewer.text()).toContain('Done')
  })

  it('offers a priority select to editors only and emits the new priority', async () => {
    const w = await mount()
    const trigger = w.find('[aria-label="Priority of Card b"]')
    expect(trigger.exists()).toBe(true)
    expect(trigger.text()).toContain('Low')
    // No chevron and no truncation: the badge has to fit the narrow Priority column.
    expect(trigger.find('[data-slot="trailing"]').exists()).toBe(false)
    expect(trigger.find('[data-slot="value"]').classes()).toContain('overflow-visible!')
    expect(w.find('[aria-label="Priority of Card a"]').text()).toContain('Urgent')
    const select = w.findAllComponents({ name: 'USelect' }).find(c => c.vm.$attrs['aria-label'] === 'Priority of Card b')!
    select.vm.$emit('update:modelValue', 'high')
    select.vm.$emit('update:modelValue', null)
    select.vm.$emit('update:modelValue', 'low')
    expect(w.emitted('priority')).toEqual([[cards[0], 'high'], [cards[0], null]])
    // The menu is at least as wide as its labels, not just as wide as the small badge.
    await trigger.trigger('pointerdown', { button: 0, pointerType: 'mouse' })
    await flushPromises()
    const content = document.body.querySelector('[role="listbox"]')?.closest('[data-slot="content"]')
    expect(content?.classList.contains('min-w-fit')).toBe(true)
    await trigger.trigger('keydown', { key: 'Escape' })
    const viewer = await mount(false)
    expect(viewer.find('[aria-label="Priority of Card b"]').exists()).toBe(false)
    expect(viewer.text()).toContain('Low')
  })

  it('selects single cards and whole groups for bulk actions, editors only', async () => {
    const w = await mount(true, new Set(['a']))
    expect(w.find('[aria-label="Select Card a"]').attributes('data-state')).toBe('checked')
    await w.find('[aria-label="Select Card b"]').trigger('click')
    await w.find('[aria-label="Select all cards in this group"]').trigger('click')
    expect(w.emitted('select')).toEqual([[['b'], true], [['b', 'a'], true]])
    expect((await mount(false)).find('[aria-label="Select Card b"]').exists()).toBe(false)
  })
  it('resizes columns with the handles between them and keeps the widths', async () => {
    localStorage.removeItem('kanban:list-widths:test')
    const w = await mountSuspended(BoardListView, { props: { cards, columns, members, tags: [], fields, canEdit: true, today: '2026-10-14', selectedIds: new Set<string>(), widthsKey: 'kanban:list-widths:test' } })
    const handle = () => w.find('[role="separator"][aria-label="Resize column Title"]')
    expect(handle().exists()).toBe(true)
    expect(w.find('[aria-label="Resize column Customer"]').exists()).toBe(true)
    expect(w.find('table').classes()).not.toContain('table-fixed')
    await handle().trigger('keydown', { key: 'ArrowRight' })
    expect(w.find('table').classes()).toContain('table-fixed')
    const stored = JSON.parse(localStorage.getItem('kanban:list-widths:test')!)
    expect(stored.title).toBeGreaterThan(0)
    const th = handle().element.closest('th')!
    expect(th.style.width).toBe(`${stored.title}px`)
    // The reset button drops every width.
    const reset = w.findAll('button').find(b => b.text() === 'Reset column widths')!
    await reset.trigger('click')
    expect(w.find('table').classes()).not.toContain('table-fixed')
    expect(localStorage.getItem('kanban:list-widths:test')).toBeNull()
  })
})
