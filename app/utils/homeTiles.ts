/**
 * Order of the board and custom view tiles inside each home page section,
 * chosen by dragging them (personal, per device, localStorage
 * `kanban:home-tiles` with the user id so another account starts with the
 * default order).
 *
 * Each section keeps its own order (`HomeTileSection`), so a starred board has
 * one place under Starred and another in its team or Personal section. A
 * section without a saved order keeps the server's order (by name); tiles the
 * saved order does not know (new boards, newly starred ones) go at the end.
 */
export const homeTilesKey = 'kanban:home-tiles'

/** `starred` / `starred-views` (the two grids of Starred), `views`, `personal`, `team:<id>`. */
export type HomeTileSection = 'starred' | 'starred-views' | 'views' | 'personal' | `team:${string}`

export type HomeTileOrders = Record<string, string[]>

/** `items` in the saved order: known saved ids first, the rest after them in their own order. */
export function orderHomeTiles<T extends { id: string }>(items: T[], saved: string[] | undefined): T[] {
  if (!saved?.length) return items
  const rank = new Map(saved.map((id, i) => [id, i]))
  const known = items.filter(item => rank.has(item.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!)
  return [...known, ...items.filter(item => !rank.has(item.id))]
}

/** Moves `id` by `delta` places in `ids`; the same list when it cannot move. */
export function moveHomeTile(ids: string[], id: string, delta: number): string[] {
  const i = ids.indexOf(id)
  const j = i + delta
  if (i < 0 || j < 0 || j >= ids.length) return ids
  const next = [...ids]
  next.splice(i, 1)
  next.splice(j, 0, id)
  return next
}

/** Drops sections of teams the user is no longer in; other sections stay. */
export function pruneHomeTiles(orders: HomeTileOrders, teamIds: Iterable<string>): HomeTileOrders {
  const teams = new Set(teamIds)
  return Object.fromEntries(Object.entries(orders).filter(([key]) => !key.startsWith('team:') || teams.has(key.slice(5))))
}

export function parseHomeTiles(raw: string | null, userId: string): HomeTileOrders {
  if (!raw) return {}
  try {
    const value = JSON.parse(raw) as { userId?: unknown, orders?: unknown }
    if (value?.userId !== userId || !value.orders || typeof value.orders !== 'object' || Array.isArray(value.orders)) return {}
    const orders: HomeTileOrders = {}
    for (const [key, ids] of Object.entries(value.orders as Record<string, unknown>)) {
      if (!Array.isArray(ids)) continue
      const list = ids.filter((id): id is string => typeof id === 'string')
      if (list.length) orders[key] = list
    }
    return orders
  }
  catch {
    return {}
  }
}

export function serializeHomeTiles(orders: HomeTileOrders, userId: string): string {
  return JSON.stringify({ userId, orders })
}

/** Places a tile moves for Alt+Shift+arrow on a focused tile (left/up earlier, right/down later), else 0. */
export function homeTileStep(e: KeyboardEvent): number {
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return 0
  return e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : 0
}
