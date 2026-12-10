/**
 * Column widths of the list view (`BoardListView`), in px, keyed by table column id
 * (`title`, `due`, `field:<id>`, ...). Until someone resizes a column the table lays
 * itself out; once any width is stored every shown column gets a fixed width
 * (stored, else its default) so dragging one edge never makes the others jump.
 */
export const LIST_COLUMN_MIN = 48
export const LIST_COLUMN_MAX = 1000
/** Keyboard step for the resize handle (arrow keys; Shift for a bigger step). */
export const LIST_COLUMN_STEP = 16

export type ListColumnWidths = Record<string, number>

export const listWidthsKey = (boardId: string) => `kanban:list-widths:${boardId}`
export const viewListWidthsKey = (viewId: string) => `kanban:custom-view:list-widths:${viewId}`

/** Widths of columns without a stored one, once the table has fixed widths. */
const DEFAULTS: Record<string, number> = {
  select: 48,
  title: 320,
  column: 176,
  assignees: 200,
  tags: 224,
  priority: 136,
  start: 128,
  due: 128,
  estimate: 104,
  time: 104,
  createdBy: 160,
  created: 136,
}
const FIELD_DEFAULT = 160

export function defaultListColumnWidth(id: string): number {
  return DEFAULTS[id] ?? FIELD_DEFAULT
}

export function clampListColumnWidth(px: number, id = ''): number {
  if (!Number.isFinite(px)) return defaultListColumnWidth(id)
  return Math.round(Math.min(LIST_COLUMN_MAX, Math.max(LIST_COLUMN_MIN, px)))
}

/** Reads a stored `{columnId: px}` map, dropping anything that is not a number. */
export function parseListColumnWidths(raw: string | null): ListColumnWidths {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: ListColumnWidths = {}
    for (const [id, px] of Object.entries(parsed)) {
      if (typeof px === 'number' && Number.isFinite(px)) out[id] = clampListColumnWidth(px, id)
    }
    return out
  }
  catch {
    return {}
  }
}

/** Drops widths of columns that no longer exist (gone custom fields). */
export function pruneListColumnWidths(widths: ListColumnWidths, ids: Iterable<string>): ListColumnWidths {
  const keep = new Set(ids)
  return Object.fromEntries(Object.entries(widths).filter(([id]) => keep.has(id)))
}

/** Width of every shown column once fixed: stored, else default. */
export function fixedListColumnWidths(widths: ListColumnWidths, ids: string[]): ListColumnWidths {
  return Object.fromEntries(ids.map(id => [id, widths[id] ?? defaultListColumnWidth(id)]))
}
