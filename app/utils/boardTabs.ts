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

/**
 * Tabs closed by hand (the x, middle click, the menus), newest last, so they
 * can be reopened like a browser's recently closed tabs: one entry per close,
 * a whole group's tabs together. `index` is where the first one stood; `group`
 * is a copy of the tabs' group, recreated when it is gone by then.
 */
export interface ClosedBoardTabs {
  tabs: BoardTab[]
  index: number
  group?: BoardTabGroup
}

/** How many closes are remembered for reopening. */
export const CLOSED_TABS_MAX = 10

interface StoredBoardTabs { userId: string, tabs: BoardTab[], groups?: BoardTabGroup[], closed?: ClosedBoardTabs[] }

export interface BoardTabsState { tabs: BoardTab[], groups: BoardTabGroup[] }

function readGroup(g: unknown): BoardTabGroup | null {
  if (!g || typeof g !== 'object') return null
  const { id, name, color, collapsed } = g as Record<string, unknown>
  if (typeof id !== 'string' || !id || typeof name !== 'string') return null
  return {
    id,
    name: name.slice(0, TAB_GROUP_NAME_MAX),
    color: tabGroupColors.includes(color as TabGroupColor) ? color as TabGroupColor : 'grey',
    ...(collapsed === true ? { collapsed: true } : {}),
  }
}

/** A stored tab; `groupId` is kept only when `groupOk` accepts it. */
function readTab(t: unknown, groupOk: (id: string) => boolean): BoardTab | null {
  if (!t || typeof t !== 'object') return null
  const { id, name, kind, groupId } = t as Record<string, unknown>
  if (typeof id !== 'string' || typeof name !== 'string') return null
  const tab: BoardTab = kind === 'view' ? { id, name, kind } : { id, name }
  if (typeof groupId === 'string' && groupOk(groupId)) tab.groupId = groupId
  return tab
}

function readStored(raw: string | null, userId: string): Partial<StoredBoardTabs> | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredBoardTabs> | null
    return parsed && parsed.userId === userId && Array.isArray(parsed.tabs) ? parsed : null
  }
  catch {
    return null
  }
}

/** Reads stored tabs and groups for `userId`; anything malformed or stored by someone else gives none. */
export function parseBoardTabsState(raw: string | null, userId: string): BoardTabsState {
  const parsed = readStored(raw, userId)
  if (!parsed) return { tabs: [], groups: [] }
  const groups: BoardTabGroup[] = []
  const groupIds = new Set<string>()
  for (const g of Array.isArray(parsed.groups) ? parsed.groups as unknown[] : []) {
    const group = readGroup(g)
    if (!group || groupIds.has(group.id)) continue
    groupIds.add(group.id)
    groups.push(group)
  }
  const seen = new Set<string>()
  const tabs: BoardTab[] = []
  for (const t of parsed.tabs as unknown[]) {
    const tab = readTab(t, id => groupIds.has(id))
    if (!tab || seen.has(tab.id)) continue
    seen.add(tab.id)
    tabs.push(tab)
  }
  return normalizeTabGroups(tabs.slice(-BOARD_TABS_MAX), groups)
}

/** Reads stored tabs for `userId` (see `parseBoardTabsState`). */
export function parseBoardTabs(raw: string | null, userId: string): BoardTab[] {
  return parseBoardTabsState(raw, userId).tabs
}

/** Reads the remembered closed tabs for `userId`; bad entries are dropped. */
export function parseClosedBoardTabs(raw: string | null, userId: string): ClosedBoardTabs[] {
  const parsed = readStored(raw, userId)
  if (!parsed || !Array.isArray(parsed.closed)) return []
  const closed: ClosedBoardTabs[] = []
  for (const e of parsed.closed as unknown[]) {
    if (!e || typeof e !== 'object') continue
    const { tabs, index, group } = e as Record<string, unknown>
    if (!Array.isArray(tabs)) continue
    const g = group === undefined ? null : readGroup(group)
    const read = tabs.map(t => readTab(t, id => id === g?.id)).filter((t): t is BoardTab => !!t)
    if (!read.length) continue
    closed.push({
      tabs: read,
      index: typeof index === 'number' && Number.isInteger(index) && index >= 0 ? index : 0,
      ...(g ? { group: g } : {}),
    })
  }
  return closed.slice(-CLOSED_TABS_MAX)
}

export function serializeBoardTabs(tabs: BoardTab[], userId: string, groups: BoardTabGroup[] = [], closed: ClosedBoardTabs[] = []): string {
  return JSON.stringify({
    userId,
    tabs,
    ...(groups.length ? { groups } : {}),
    ...(closed.length ? { closed } : {}),
  } satisfies StoredBoardTabs)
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

/**
 * Remembers tabs `ids` (about to be closed by hand) for reopening, as one
 * entry at the end of `closed`. They leave older entries, and only the newest
 * `max` entries are kept. Returns `closed` itself when none of them is open.
 */
export function rememberClosedTabs(closed: ClosedBoardTabs[], state: BoardTabsState, ids: string[], max = CLOSED_TABS_MAX): ClosedBoardTabs[] {
  const wanted = new Set(ids)
  const tabs = state.tabs.filter(t => wanted.has(t.id))
  if (!tabs.length) return closed
  const groupId = tabs[0]!.groupId
  const group = groupId && tabs.every(t => t.groupId === groupId) ? state.groups.find(g => g.id === groupId) : undefined
  const entry: ClosedBoardTabs = {
    tabs: tabs.map((t) => {
      if (!t.groupId || t.groupId === group?.id) return { ...t }
      const { groupId: _other, ...plain } = t
      return plain
    }),
    index: state.tabs.indexOf(tabs[0]!),
    ...(group ? { group: { ...group } } : {}),
  }
  const next = [...forgetClosedTabs(closed, tabs.map(t => t.id)), entry]
  return next.slice(-max)
}

/** Drops tabs `ids` from the remembered closed tabs (a board or view that is gone); empty entries go. Returns `closed` itself when none was there. */
export function forgetClosedTabs(closed: ClosedBoardTabs[], ids: string[]): ClosedBoardTabs[] {
  const gone = new Set(ids)
  if (!closed.some(e => e.tabs.some(t => gone.has(t.id)))) return closed
  return closed
    .map(e => e.tabs.some(t => gone.has(t.id)) ? { ...e, tabs: e.tabs.filter(t => !gone.has(t.id)) } : e)
    .filter(e => e.tabs.length)
}

/**
 * Reopens the newest remembered close: its tabs go back where they stood (into
 * their group, which is recreated when it is gone meanwhile and expanded), tabs
 * open again in the meantime stay where they are. Past `BOARD_TABS_MAX` the
 * first other tabs are dropped. `reopened` is the first tab of the entry (the
 * one to show), null when nothing is remembered.
 */
export function reopenClosedTabs(state: BoardTabsState, closed: ClosedBoardTabs[], max = BOARD_TABS_MAX): { state: BoardTabsState, closed: ClosedBoardTabs[], reopened: BoardTab | null } {
  const entry = closed.at(-1)
  if (!entry) return { state, closed, reopened: null }
  const rest = closed.slice(0, -1)
  let groups = state.groups
  const group = entry.group
  if (group) {
    const current = groups.find(g => g.id === group.id)
    if (!current) {
      const { collapsed: _collapsed, ...expanded } = group
      groups = [...groups, expanded]
    }
    else if (current.collapsed) groups = updateTabGroup(groups, group.id, { collapsed: false })
  }
  const open = new Set(state.tabs.map(t => t.id))
  const back = entry.tabs.filter(t => !open.has(t.id)).map(t => ({ ...t }))
  const tabs = [...state.tabs]
  tabs.splice(Math.min(entry.index, tabs.length), 0, ...back)
  const reopenedIds = new Set(back.map(t => t.id))
  while (tabs.length > max) {
    const drop = tabs.findIndex(t => !reopenedIds.has(t.id))
    if (drop < 0) break
    tabs.splice(drop, 1)
  }
  const reopened = state.tabs.find(t => t.id === entry.tabs[0]!.id) ?? tabs.find(t => t.id === entry.tabs[0]!.id) ?? null
  return { state: normalizeTabGroups(tabs, groups), closed: rest, reopened }
}
