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
