/** localStorage key of the home page sections the user folded (personal, this device). */
export const HOME_COLLAPSED_KEY = 'kanban:home-collapsed'

/** Section keys: fixed ones, plus `team:<id>` per team. */
export type HomeSectionKey = 'digests' | 'starred' | 'views' | 'personal' | `team:${string}`

export const teamSectionKey = (teamId: string): HomeSectionKey => `team:${teamId}`

/** Drops folded team sections of teams the user is no longer in; other keys stay. */
export function pruneHomeSections(collapsed: Iterable<string>, teamIds: Iterable<string>): string[] {
  const teams = new Set(teamIds)
  return [...new Set(collapsed)].filter(key => !key.startsWith('team:') || teams.has(key.slice(5)))
}

/**
 * Order of the home page's sections, chosen by the user (personal, per device,
 * localStorage `kanban:home-sections` with the user id so another account
 * starts with the default order).
 *
 * Keys: `digests`, `starred`, `views`, `team:<id>`, `personal`, `archived`.
 * The order covers every known section, shown or not, so a section that is
 * empty for a while (no starred boards) comes back where it was.
 */
export const homeSectionsKey = 'kanban:home-sections'

/** The default order: digests, starred, custom views, teams, personal, archived. */
export function defaultHomeSections(teamIds: string[]): string[] {
  return ['digests', 'starred', 'views', ...teamIds.map(teamSectionKey), 'personal', 'archived']
}

/**
 * The saved order applied to the known sections: saved keys first (unknown ones
 * dropped), each new section put after the section before it in the default
 * order (or first).
 */
export function orderHomeSections(known: string[], saved: string[]): string[] {
  const knownSet = new Set(known)
  const order = [...new Set(saved)].filter(k => knownSet.has(k))
  known.forEach((key, i) => {
    if (order.includes(key)) return
    let at = 0
    for (let j = i - 1; j >= 0; j--) {
      const before = order.indexOf(known[j]!)
      if (before >= 0) {
        at = before + 1
        break
      }
    }
    order.splice(at, 0, key)
  })
  return order
}

/**
 * Moves `key` so that the shown sections read `shown` (the shown keys in their
 * new order); hidden sections keep their places.
 */
export function applyShownOrder(order: string[], shown: string[]): string[] {
  const shownSet = new Set(shown)
  const queue = [...shown]
  return order.map(k => shownSet.has(k) ? queue.shift()! : k)
}

/** Moves one shown section by `delta` places among the shown ones. */
export function moveHomeSection(order: string[], shown: string[], key: string, delta: number): string[] {
  const i = shown.indexOf(key)
  const j = i + delta
  if (i < 0 || j < 0 || j >= shown.length) return order
  const next = [...shown]
  next.splice(i, 1)
  next.splice(j, 0, key)
  return applyShownOrder(order, next)
}

export function parseHomeSections(raw: string | null, userId: string): string[] {
  if (!raw) return []
  try {
    const value = JSON.parse(raw) as { userId?: unknown, order?: unknown }
    if (value?.userId !== userId || !Array.isArray(value.order)) return []
    return value.order.filter((k): k is string => typeof k === 'string')
  }
  catch {
    return []
  }
}

export function serializeHomeSections(order: string[], userId: string): string {
  return JSON.stringify({ userId, order })
}
