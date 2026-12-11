import type { Tag } from '#shared/types/board'
import type { ViewColumn } from '#shared/types/customViews'
import type { CardFilter } from './cardFilter'

/**
 * New column order of a custom view after the shown columns were dragged into
 * `shownOrder`. Columns of the view that are not shown (their board did not
 * load) keep their slots; the shown ones fill the other slots in their new order.
 */
export function reorderViewColumnIds(allIds: string[], shownOrder: string[]): string[] {
  const shown = new Set(shownOrder)
  const next = [...shownOrder]
  return allIds.map(id => shown.has(id) ? next.shift()! : id)
}

/** A picker shortcut that adds every column of a board, or of every board of a team. */
export interface ViewColumnShortcut {
  kind: 'board' | 'team'
  id: string
  name: string
  /** Boards it covers (1 for a board). */
  boardCount: number
  columnIds: string[]
}

/**
 * Shortcuts for the custom view column picker: one per team with boards among
 * `columns` (by team name), then one per board, in the order of `columns`.
 */
export function viewColumnShortcuts(columns: readonly ViewColumn[]): ViewColumnShortcut[] {
  const boards = new Map<string, ViewColumnShortcut>()
  const teams = new Map<string, ViewColumnShortcut & { boards: Set<string> }>()
  for (const c of columns) {
    const board = boards.get(c.boardId) ?? { kind: 'board' as const, id: c.boardId, name: c.boardName, boardCount: 1, columnIds: [] }
    board.columnIds.push(c.columnId)
    boards.set(c.boardId, board)
    if (!c.teamId) continue
    const team = teams.get(c.teamId) ?? { kind: 'team' as const, id: c.teamId, name: c.teamName ?? '', boardCount: 0, columnIds: [], boards: new Set<string>() }
    team.columnIds.push(c.columnId)
    team.boards.add(c.boardId)
    team.boardCount = team.boards.size
    teams.set(c.teamId, team)
  }
  const teamList = [...teams.values()]
    .map(({ boards: _, ...team }) => team)
    .sort((a, b) => a.name.localeCompare(b.name))
  return [...teamList, ...boards.values()]
}

/** `current` plus the ids of `add` not in it yet, at the end and in their order, up to `max` columns. */
export function addViewColumns(current: readonly string[], add: readonly string[], max: number): string[] {
  const have = new Set(current)
  const next = [...current]
  for (const id of add) {
    if (next.length >= max) break
    if (have.has(id)) continue
    have.add(id)
    next.push(id)
  }
  return next
}

/**
 * Card tags of several boards for one filter: tags with the same name (case-insensitively) become
 * one entry (the first one's id and colour), and `sameName` gives every tag id behind an entry.
 */
export function mergeTagsByName(tags: readonly Tag[]): { tags: Tag[], sameName: Map<string, string[]> } {
  const byName = new Map<string, Tag>()
  const sameName = new Map<string, string[]>()
  for (const tag of tags) {
    const key = tag.name.trim().toLowerCase()
    const first = byName.get(key)
    if (first) {
      sameName.get(first.id)!.push(tag.id)
      continue
    }
    byName.set(key, tag)
    sameName.set(tag.id, [tag.id])
  }
  return { tags: [...byName.values()], sameName }
}

/** The filter with each picked merged tag expanded to every tag id of that name (see mergeTagsByName). */
export function expandTagFilter(filter: CardFilter, sameName: ReadonlyMap<string, string[]>): CardFilter {
  if (!filter.tagIds.length) return filter
  return { ...filter, tagIds: filter.tagIds.flatMap(id => sameName.get(id) ?? [id]) }
}
