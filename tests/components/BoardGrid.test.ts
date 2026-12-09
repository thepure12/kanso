import { mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it } from 'vitest'
import BoardGrid from '~/components/BoardGrid.vue'
import type { BoardSummary } from '#shared/types/board'

const board = (over: Partial<BoardSummary> = {}): BoardSummary => ({
  id: 'b1', name: 'Roadmap', teamId: null, role: 'owner', memberCount: 2, starred: false, archivedAt: null, ...over,
})

describe('BoardGrid', () => {
  it('emits star for the clicked board without following the link', async () => {
    const w = await mountSuspended(BoardGrid, { props: { boards: [board(), board({ id: 'b2', name: 'Ops', starred: true })] } })
    expect(w.find('[aria-label="Star board"]').exists()).toBe(true)
    await w.find('[aria-label="Unstar board"]').trigger('click')
    expect(w.emitted('star')?.[0]?.[0]).toMatchObject({ id: 'b2' })
  })

  it('marks archived boards', async () => {
    const w = await mountSuspended(BoardGrid, { props: { boards: [board({ archivedAt: '2026-10-01T00:00:00.000Z' })] } })
    expect(w.text()).toContain('Archived')
  })
})

describe('BoardGrid ordering', () => {
  const boards = [board(), board({ id: 'b2', name: 'Ops' }), board({ id: 'b3', name: 'Zoo' })]

  it('moves a focused tile with Alt+Shift+arrows when sortable', async () => {
    const w = await mountSuspended(BoardGrid, { props: { boards, sortable: true } })
    await w.find('[data-tile-id="b2"]').trigger('keydown', { key: 'ArrowRight', altKey: true, shiftKey: true })
    await w.find('[data-tile-id="b2"]').trigger('keydown', { key: 'ArrowUp', altKey: true, shiftKey: true })
    await w.find('[data-tile-id="b1"]').trigger('keydown', { key: 'ArrowLeft', altKey: true, shiftKey: true })
    expect(w.emitted('reorder')).toEqual([[['b1', 'b3', 'b2']], [['b2', 'b1', 'b3']]])
  })

  it('ignores the keys when not sortable', async () => {
    const w = await mountSuspended(BoardGrid, { props: { boards } })
    await w.find('[data-tile-id="b2"]').trigger('keydown', { key: 'ArrowRight', altKey: true, shiftKey: true })
    expect(w.emitted('reorder')).toBeUndefined()
    expect(w.find('[data-tile-id="b2"]').attributes('aria-keyshortcuts')).toBeUndefined()
  })
})
