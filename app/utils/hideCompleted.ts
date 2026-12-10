import type { Card } from '#shared/types/board'

/**
 * Hiding completed cards (marked complete, `completedAt` set): for the whole board or per
 * column. Personal, per board, kept in localStorage: `kanban:hide-completed:<boardId>` = `1`
 * for the board, `kanban:hide-completed-columns:<boardId>` (same list format as collapsed
 * columns) for single columns.
 */
export const hideCompletedKey = (boardId: string) => `kanban:hide-completed:${boardId}`
export const hideCompletedColumnsKey = (boardId: string) => `kanban:hide-completed-columns:${boardId}`

/** Whether the setting hides this card: complete, and hidden for the board or its column. */
export function hidesCompleted(card: Pick<Card, 'completedAt' | 'columnId'>, board: boolean, columns: ReadonlySet<string>): boolean {
  return !!card.completedAt && (board || columns.has(card.columnId))
}
