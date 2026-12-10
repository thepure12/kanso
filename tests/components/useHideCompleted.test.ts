import { mountSuspended } from '@nuxt/test-utils/runtime'
import { afterEach, describe, expect, it } from 'vitest'
import type { Card } from '#shared/types/board'

const card = (id: string, columnId: string, completedAt: string | null) => ({ id, columnId, completedAt }) as Card

async function mountHide(boardId: string, columnIds: string[]) {
  let api!: ReturnType<typeof useHideCompleted>
  await mountSuspended(defineComponent({
    setup() {
      api = useHideCompleted(boardId, ref(columnIds))
      return () => h('div')
    },
  }))
  return api
}

describe('useHideCompleted', () => {
  afterEach(() => localStorage.clear())

  it('loads the stored board and column settings after mount', async () => {
    localStorage.setItem('kanban:hide-completed:b1', '1')
    localStorage.setItem('kanban:hide-completed-columns:b2', JSON.stringify(['c2']))
    const b1 = await mountHide('b1', ['c1'])
    expect(b1.board.value).toBe(true)
    expect(b1.hides(card('x', 'c1', '2026-12-10T10:00:00Z'))).toBe(true)
    expect(b1.hides(card('y', 'c1', null))).toBe(false)

    const b2 = await mountHide('b2', ['c1', 'c2'])
    expect(b2.board.value).toBe(false)
    expect(b2.inColumn('c2')).toBe(true)
    expect(b2.hides(card('x', 'c1', '2026-12-10T10:00:00Z'))).toBe(false)
    expect(b2.hides(card('y', 'c2', '2026-12-10T10:00:00Z'))).toBe(true)
  })

  it('stores changes per board and column', async () => {
    const api = await mountHide('b3', ['c1', 'c2'])
    api.setColumn('c1', true)
    expect(JSON.parse(localStorage.getItem('kanban:hide-completed-columns:b3')!)).toEqual(['c1'])
    expect(api.column('c1')).toBe(true)
    expect(api.inColumn('c2')).toBe(false)
    api.setBoard(true)
    expect(localStorage.getItem('kanban:hide-completed:b3')).toBe('1')
    expect(api.inColumn('c2')).toBe(true)
    // The column's own setting stays for when the board-wide one goes off.
    api.setBoard(false)
    expect(localStorage.getItem('kanban:hide-completed:b3')).toBeNull()
    expect(api.inColumn('c1')).toBe(true)
    expect(api.inColumn('c2')).toBe(false)
  })
})
