/**
 * Board tabs: the boards and custom views a person has open on this device,
 * shown as a tab strip on the board and view pages to switch between them
 * quickly. Personal, kept in localStorage `kanban:board-tabs` together with the
 * user id, so another account on the same browser starts with no tabs.
 */
export interface BoardTab {
  id: string
  name: string
  /** `view` for a custom view (`/views/:id`); absent for a board. */
  kind?: 'view'
  /** The tab group it belongs to (`BoardTabGroup.id`); absent = not grouped. */
  groupId?: string
}

/**
 * A named, coloured set of tabs, like a browser's tab groups. Its tabs always
 * sit next to each other in the strip; a collapsed group shows only its chip
 * (and the current tab, when that is one of them).
 */
export interface BoardTabGroup {
  id: string
  /** May be empty: the chip then shows only its colour. */
  name: string
  color: TabGroupColor
  collapsed?: boolean
}

export const tabGroupColors = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'] as const
export type TabGroupColor = typeof tabGroupColors[number]

/** CSS colour of a group colour (works on light and dark backgrounds). */
export const tabGroupColorValues: Record<TabGroupColor, string> = {
  grey: '#71717a',
  blue: '#3b82f6',
  red: '#ef4444',
  yellow: '#eab308',
  green: '#22c55e',
  pink: '#ec4899',
  purple: '#a855f7',
  cyan: '#06b6d4',
  orange: '#f97316',
}

export const TAB_GROUP_NAME_MAX = 50

/** The page a tab opens. */
export function boardTabPath(tab: BoardTab): string {
  return tab.kind === 'view' ? `/views/${tab.id}` : `/boards/${tab.id}`
}

export const boardTabsKey = 'kanban:board-tabs'
/** Opening more boards than this drops the oldest-opened tab. */
export const BOARD_TABS_MAX = 12

interface StoredBoardTabs { userId: string, tabs: BoardTab[], groups?: BoardTabGroup[] }

export interface BoardTabsState { tabs: BoardTab[], groups: BoardTabGroup[] }

/** Reads stored tabs and groups for `userId`; anything malformed or stored by someone else gives none. */
export function parseBoardTabsState(raw: string | null, userId: string): BoardTabsState {
  const empty = { tabs: [], groups: [] }
  if (!raw) return empty
  try {
    const parsed = JSON.parse(raw) as Partial<StoredBoardTabs> | null
    if (!parsed || parsed.userId !== userId || !Array.isArray(parsed.tabs)) return empty
    const groups: BoardTabGroup[] = []
    const groupIds = new Set<string>()
    for (const g of Array.isArray(parsed.groups) ? parsed.groups as unknown[] : []) {
      if (!g || typeof g !== 'object') continue
      const { id, name, color, collapsed } = g as Record<string, unknown>
      if (typeof id !== 'string' || !id || groupIds.has(id) || typeof name !== 'string') continue
      groupIds.add(id)
      groups.push({
        id,
        name: name.slice(0, TAB_GROUP_NAME_MAX),
        color: tabGroupColors.includes(color as TabGroupColor) ? color as TabGroupColor : 'grey',
        ...(collapsed === true ? { collapsed: true } : {}),
      })
    }
    const seen = new Set<string>()
    const tabs: BoardTab[] = []
    for (const t of parsed.tabs as unknown[]) {
      if (!t || typeof t !== 'object') continue
      const { id, name, kind, groupId } = t as Record<string, unknown>
      if (typeof id !== 'string' || typeof name !== 'string' || seen.has(id)) continue
      seen.add(id)
      const tab: BoardTab = kind === 'view' ? { id, name, kind } : { id, name }
      if (typeof groupId === 'string' && groupIds.has(groupId)) tab.groupId = groupId
      tabs.push(tab)
    }
    return normalizeTabGroups(tabs.slice(-BOARD_TABS_MAX), groups)
  }
  catch {
    return empty
  }
}

/** Reads stored tabs for `userId` (see `parseBoardTabsState`). */
export function parseBoardTabs(raw: string | null, userId: string): BoardTab[] {
  return parseBoardTabsState(raw, userId).tabs
}

export function serializeBoardTabs(tabs: BoardTab[], userId: string, groups: BoardTabGroup[] = []): string {
  return JSON.stringify({ userId, tabs, ...(groups.length ? { groups } : {}) } satisfies StoredBoardTabs)
}

/** Adds a tab at the end, or renames the existing one in place (keeping its group). Drops the first tabs past the limit. */
export function openBoardTab(tabs: BoardTab[], tab: BoardTab, max = BOARD_TABS_MAX): BoardTab[] {
  const i = tabs.findIndex(t => t.id === tab.id)
  if (i >= 0) {
    const old = tabs[i]!
    if (old.name === tab.name && old.kind === tab.kind) return tabs
    const renamed: BoardTab = tab.kind === 'view' ? { id: tab.id, name: tab.name, kind: 'view' } : { id: tab.id, name: tab.name }
    if (old.groupId) renamed.groupId = old.groupId
    return tabs.map((t, j) => j === i ? renamed : t)
  }
  const next = [...tabs, { ...tab }]
  return next.length > max ? next.slice(next.length - max) : next
}

/**
 * Makes tabs and groups consistent: tabs pointing at an unknown group lose it,
 * a group's tabs are gathered at the place of its first tab, and groups without
 * tabs are dropped. Returns the same arrays when nothing changes.
 */
export function normalizeTabGroups(tabs: BoardTab[], groups: BoardTabGroup[]): BoardTabsState {
  const known = new Set(groups.map(g => g.id))
  let cleaned = tabs
  if (tabs.some(t => t.groupId && !known.has(t.groupId))) {
    cleaned = tabs.map((t) => {
      if (!t.groupId || known.has(t.groupId)) return t
      const { groupId: _gone, ...rest } = t
      return rest
    })
  }
  const ordered: BoardTab[] = []
  const placed = new Set<string>()
  for (const tab of cleaned) {
    if (!tab.groupId) {
      ordered.push(tab)
      continue
    }
    if (placed.has(tab.groupId)) continue
    placed.add(tab.groupId)
    ordered.push(...cleaned.filter(t => t.groupId === tab.groupId))
  }
  const nextTabs = ordered.every((t, i) => t === tabs[i]) && ordered.length === tabs.length ? tabs : ordered
  const nextGroups = groups.every(g => placed.has(g.id)) ? groups : groups.filter(g => placed.has(g.id))
  return { tabs: nextTabs, groups: nextGroups }
}

/** The first colour no group uses yet, else cycling through the list. */
export function nextTabGroupColor(groups: BoardTabGroup[]): TabGroupColor {
  const used = new Set(groups.map(g => g.color))
  return tabGroupColors.find(c => !used.has(c)) ?? tabGroupColors[groups.length % tabGroupColors.length]!
}

/**
 * Puts tab `id` into a group: an existing one (`groupId`), or a new one with
 * id `newGroupId` (unnamed, next free colour) created where the tab is. The
 * tab joins at the end of the group's run.
 */
export function addTabToGroup(state: BoardTabsState, id: string, target: { groupId: string } | { newGroupId: string }): BoardTabsState {
  const tab = state.tabs.find(t => t.id === id)
  if (!tab) return state
  if ('groupId' in target) {
    const group = state.groups.find(g => g.id === target.groupId)
    if (!group || tab.groupId === group.id) return state
    const rest = state.tabs.filter(t => t.id !== id)
    const last = rest.findLastIndex(t => t.groupId === group.id)
    rest.splice(last + 1, 0, { ...tab, groupId: group.id })
    return normalizeTabGroups(rest, state.groups)
  }
  const group: BoardTabGroup = { id: target.newGroupId, name: '', color: nextTabGroupColor(state.groups) }
  const groups = [...state.groups, group]
  // Leaving an old group first: put the tab right after that group's run.
  const rest = state.tabs.filter(t => t.id !== id)
  let at = state.tabs.indexOf(tab)
  const lastOfOld = tab.groupId ? rest.findLastIndex(t => t.groupId === tab.groupId) : -1
  if (lastOfOld >= 0) at = lastOfOld + 1
  rest.splice(at, 0, { ...tab, groupId: group.id })
  return normalizeTabGroups(rest, groups)
}

/** Takes tab `id` out of its group, placing it just after the group's other tabs. */
export function removeTabFromGroup(state: BoardTabsState, id: string): BoardTabsState {
  const tab = state.tabs.find(t => t.id === id)
  if (!tab?.groupId) return state
  const rest = state.tabs.filter(t => t.id !== id)
  const { groupId, ...plain } = tab
  const last = rest.findLastIndex(t => t.groupId === groupId)
  rest.splice(last < 0 ? state.tabs.indexOf(tab) : last + 1, 0, plain)
  return normalizeTabGroups(rest, state.groups)
}

/** Dissolves a group; its tabs stay where they are, ungrouped. */
export function ungroupTabs(state: BoardTabsState, groupId: string): BoardTabsState {
  if (!state.groups.some(g => g.id === groupId)) return state
  return normalizeTabGroups(state.tabs, state.groups.filter(g => g.id !== groupId))
}

/** Changes a group's name (trimmed, cut to `TAB_GROUP_NAME_MAX`), colour or collapsed state. */
export function updateTabGroup(groups: BoardTabGroup[], groupId: string, patch: Partial<Omit<BoardTabGroup, 'id'>>): BoardTabGroup[] {
  return groups.map((g) => {
    if (g.id !== groupId) return g
    const next = { ...g, ...patch }
    if (patch.name !== undefined) next.name = patch.name.trim().slice(0, TAB_GROUP_NAME_MAX)
    if (!next.collapsed) delete next.collapsed
    return next
  })
}

/**
 * After a drag put tab `movedId` at its place in `ids`: it joins the group its
 * two new neighbours share, stays in its own group while next to one of its
 * tabs, and otherwise leaves it. Then the groups are gathered again.
 */
export function dropBoardTab(state: BoardTabsState, ids: string[], movedId: string): BoardTabsState {
  const tabs = reorderBoardTabs(state.tabs, ids)
  const i = tabs.findIndex(t => t.id === movedId)
  if (i < 0) return normalizeTabGroups(tabs, state.groups)
  const tab = tabs[i]!
  const left = tabs[i - 1]?.groupId
  const right = tabs[i + 1]?.groupId
  let groupId: string | undefined
  if (left && left === right) groupId = left
  else if (tab.groupId && (left === tab.groupId || right === tab.groupId)) groupId = tab.groupId
  if (groupId === tab.groupId) return normalizeTabGroups(tabs, state.groups)
  const { groupId: _old, ...plain } = tab
  const moved: BoardTab = groupId ? { ...plain, groupId } : plain
  return normalizeTabGroups(tabs.map((t, j) => j === i ? moved : t), state.groups)
}

/** Tabs the strip shows: those of collapsed groups only when current (`activeId`). */
export function shownBoardTabs(tabs: BoardTab[], groups: BoardTabGroup[], activeId: string): Set<string> {
  const collapsed = new Set(groups.filter(g => g.collapsed).map(g => g.id))
  return new Set(tabs.filter(t => !t.groupId || !collapsed.has(t.groupId) || t.id === activeId).map(t => t.id))
}

/** Removes a tab; `next` is the tab to show instead (the one to its right, else its left; null when none is left). */
export function closeBoardTab(tabs: BoardTab[], id: string): { tabs: BoardTab[], next: BoardTab | null } {
  const i = tabs.findIndex(t => t.id === id)
  if (i < 0) return { tabs, next: null }
  const rest = tabs.filter(t => t.id !== id)
  return { tabs: rest, next: rest[i] ?? rest[i - 1] ?? null }
}

/** The tab `step` places from `id` (wrapping), or null with fewer than two tabs or an unknown id. */
export function stepBoardTab(tabs: BoardTab[], id: string, step: number): BoardTab | null {
  const i = tabs.findIndex(t => t.id === id)
  if (i < 0 || tabs.length < 2) return null
  return tabs[((i + step) % tabs.length + tabs.length) % tabs.length]!
}

/**
 * Puts the tabs in the order of `ids` (a drag in the strip). Unknown ids are
 * ignored; tabs missing from `ids` (opened meanwhile in another browser tab)
 * keep their order after the others. Returns `tabs` itself when nothing moves.
 */
export function reorderBoardTabs(tabs: BoardTab[], ids: string[]): BoardTab[] {
  const byId = new Map(tabs.map(t => [t.id, t]))
  const seen = new Set<string>()
  const next: BoardTab[] = []
  for (const id of ids) {
    const tab = byId.get(id)
    if (!tab || seen.has(id)) continue
    seen.add(id)
    next.push(tab)
  }
  for (const tab of tabs) if (!seen.has(tab.id)) next.push(tab)
  return next.every((t, i) => t === tabs[i]) ? tabs : next
}

/** Moves a tab `step` places left (negative) or right, stopping at the ends. Returns `tabs` itself when it cannot move. */
export function moveBoardTab(tabs: BoardTab[], id: string, step: number): BoardTab[] {
  const i = tabs.findIndex(t => t.id === id)
  if (i < 0) return tabs
  const to = Math.min(tabs.length - 1, Math.max(0, i + step))
  if (to === i) return tabs
  const next = tabs.filter(t => t.id !== id)
  next.splice(to, 0, tabs[i]!)
  return next
}
