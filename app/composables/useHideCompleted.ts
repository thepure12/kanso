import type { Ref } from 'vue'
import type { Card } from '#shared/types/board'

/**
 * Hide completed cards on a board (every view) or in single columns. Personal, per board
 * (localStorage, see `app/utils/hideCompleted.ts`), shared by the board page and the column
 * page. Everything shows on the server and during hydration; stored state loads after mount.
 */
export function useHideCompleted(boardId: string, columnIds: Ref<string[]>) {
  const key = hideCompletedKey(boardId)
  const board = ref(false)
  const columns = useCollapsedColumns(boardId, columnIds, { key: hideCompletedColumnsKey(boardId) })

  onMounted(() => {
    try {
      board.value = localStorage.getItem(key) === '1'
    }
    catch { /* storage unavailable */ }
  })

  function setBoard(value: boolean) {
    board.value = value
    try {
      if (value) localStorage.setItem(key, '1')
      else localStorage.removeItem(key)
    }
    catch { /* storage unavailable */ }
  }

  /** Whether completed cards of this column are hidden, by the board setting or its own. */
  const inColumn = (columnId: string) => board.value || columns.isCollapsed(columnId)
  const hides = (card: Card) => hidesCompleted(card, board.value, columns.collapsed.value)

  return {
    board,
    setBoard,
    column: (columnId: string) => columns.isCollapsed(columnId),
    setColumn: columns.setCollapsed,
    inColumn,
    hides,
  }
}
