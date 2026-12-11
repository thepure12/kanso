import { mountSuspended } from '@nuxt/test-utils/runtime'
import { afterEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import BoardCalendarView from '~/components/BoardCalendarView.vue'
import type { Card } from '#shared/types/board'

const card = (id: string, over: Partial<Card> = {}): Card => ({
  id, columnId: 'col', title: `Card ${id}`, description: '', position: 1,
  assigneeIds: [], tagIds: [], startDate: null, dueDate: null, priority: null, estimate: null, coverAttachmentId: null,
  checklist: { done: 0, total: 0 }, commentCount: 0, attachmentCount: 0, timeMinutes: 0, watching: false, blockerIds: [], fields: {}, ...over,
})
const cards = [card('a', { dueDate: '2026-10-20', startDate: '2026-10-02' }), card('b')]
const mount = (canEdit = true) =>
  mountSuspended(BoardCalendarView, { props: { cards, tags: [], canEdit, today: '2026-10-14' } })

describe('BoardCalendarView', () => {
  it('places cards on their due date and lists undated ones in the tray', async () => {
    const w = await mount()
    expect(w.find('[data-date="2026-10-20"]').text()).toContain('Card a')
    expect(w.find('[data-date="2026-09-28"]').exists()).toBe(true)
    expect(w.find('[data-date="none"]').text()).toContain('Card b')
    expect(w.find('[data-date="none"]').text()).not.toContain('Card a')
  })

  it('moves between months and back to today', async () => {
    const w = await mount()
    await w.find('[aria-label="Next month"]').trigger('click')
    expect(w.find('[data-date="2026-11-30"]').exists()).toBe(true)
    expect(w.find('[data-card="a"]').exists()).toBe(false)
    await w.findAll('button').find(b => b.text() === 'Today')!.trigger('click')
    expect(w.find('[data-card="a"]').exists()).toBe(true)
  })

  it('opens a card on click', async () => {
    const w = await mount()
    await w.find('[data-card="a"]').trigger('click')
    expect(w.emitted('open')).toEqual([['a']])
  })

  it('drags a card to another day or to the tray', async () => {
    const w = await mount()
    await w.find('[data-card="a"]').trigger('dragstart')
    await w.find('[data-date="2026-10-23"]').trigger('dragover')
    await w.find('[data-date="2026-10-23"]').trigger('drop')
    await w.find('[data-card="a"]').trigger('dragstart')
    await w.find('[data-date="none"]').trigger('drop')
    await w.find('[data-card="b"]').trigger('dragstart')
    await w.find('[data-date="2026-10-01"]').trigger('drop')
    expect(w.emitted('set-date')!.map(([c, patch]) => [(c as Card).id, patch])).toEqual([
      ['a', { dueDate: '2026-10-23' }],
      ['a', { dueDate: null }],
      ['b', { dueDate: '2026-10-01' }],
    ])
    expect(w.emitted('dragging')![0]).toEqual([true])
  })

  it('does not let viewers drag', async () => {
    const w = await mount(false)
    expect(w.find('[data-card="a"]').attributes('draggable')).toBe('false')
  })

  describe('tray width', () => {
    afterEach(() => localStorage.removeItem('kanban:calendar-tray-width'))
    const trayWidth = (w: Awaited<ReturnType<typeof mount>>) =>
      (w.find('[data-calendar-tray]').element as HTMLElement).style.getPropertyValue('--tray-width')

    it('loads the stored width', async () => {
      localStorage.setItem('kanban:calendar-tray-width', '400')
      const w = await mount()
      await nextTick()
      expect(trayWidth(w)).toBe('400px')
      expect(w.find('[data-tray-resize]').attributes('aria-valuenow')).toBe('400')
    })

    it('resizes with the keyboard, saves, and resets with Home', async () => {
      const w = await mount()
      const handle = w.find('[data-tray-resize]')
      expect(trayWidth(w)).toBe('256px')
      await handle.trigger('keydown', { key: 'ArrowLeft' })
      expect(trayWidth(w)).toBe('272px')
      expect(localStorage.getItem('kanban:calendar-tray-width')).toBe('272')
      await handle.trigger('keydown', { key: 'ArrowRight', shiftKey: true })
      expect(trayWidth(w)).toBe('208px')
      await handle.trigger('keydown', { key: 'Home' })
      expect(trayWidth(w)).toBe('256px')
      expect(localStorage.getItem('kanban:calendar-tray-width')).toBeNull()
    })

    it('widens when the left edge is dragged left', async () => {
      const w = await mount()
      const handle = w.find('[data-tray-resize]')
      await handle.trigger('pointerdown', { button: 0, clientX: 500, pointerId: 1 })
      handle.element.dispatchEvent(new PointerEvent('pointermove', { clientX: 400, pointerId: 1 }))
      handle.element.dispatchEvent(new PointerEvent('pointerup', { clientX: 400, pointerId: 1 }))
      await nextTick()
      // happy-dom draws no layout, so the drag starts from the stored width.
      expect(trayWidth(w)).toBe('356px')
      expect(localStorage.getItem('kanban:calendar-tray-width')).toBe('356')
      await handle.trigger('dblclick')
      expect(trayWidth(w)).toBe('256px')
    })
  })

  it('shows full card titles once switched on and remembers it', async () => {
    localStorage.removeItem('kanban:calendar-full-titles')
    const w = await mount()
    expect(w.find('[data-card="a"]').classes()).toContain('truncate')
    expect(w.find('[data-full-titles] [data-slot="trailingIcon"]').exists()).toBe(false)
    await w.find('[data-full-titles]').trigger('click')
    expect(w.find('[data-card="a"]').classes()).not.toContain('truncate')
    expect(w.find('[data-card="b"]').classes()).toContain('wrap-break-word')
    expect(w.find('[data-full-titles]').attributes('aria-pressed')).toBe('true')
    expect(w.find('[data-full-titles]').text()).toContain('Full titles')
    expect(w.find('[data-full-titles]').classes()).toContain('bg-primary')
    expect(w.find('[data-full-titles] [data-slot="trailingIcon"]').exists()).toBe(true)
    expect(localStorage.getItem('kanban:calendar-full-titles')).toBe('1')
    await w.find('[data-full-titles]').trigger('click')
    expect(w.find('[data-card="a"]').classes()).toContain('truncate')
    expect(localStorage.getItem('kanban:calendar-full-titles')).toBeNull()
  })

  it('reads the stored choice after mount', async () => {
    localStorage.setItem('kanban:calendar-full-titles', '1')
    const w = await mount()
    await nextTick()
    expect(w.find('[data-card="a"]').classes()).not.toContain('truncate')
    await w.find('[data-full-titles]').trigger('click')
    expect(localStorage.getItem('kanban:calendar-full-titles')).toBeNull()
  })
})
