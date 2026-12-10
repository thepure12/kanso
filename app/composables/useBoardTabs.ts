import type { BoardTab, BoardTabGroup, BoardTabsState, ClosedBoardTabs } from '~/utils/boardTabs'
import {
  addTabToGroup, boardTabsKey, closeBoardTab, dropBoardTab, forgetClosedTabs, moveBoardTab, normalizeTabGroups, openBoardTab,
  parseBoardTabsState, parseClosedBoardTabs, rememberClosedTabs, removeTabFromGroup, reopenClosedTabs, serializeBoardTabs,
  ungroupTabs, updateTabGroup,
} from '~/utils/boardTabs'

let listening = false

/**
 * Open board and custom view tabs of the signed-in user on this device, and
 * their tab groups (see `app/utils/boardTabs.ts`), plus the tabs closed by hand
 * so they can be reopened (Alt+Shift+T, like a browser's Ctrl+Shift+T).
 * Call during setup; the returned functions work in later callbacks too. Empty
 * during SSR; storage is read after mount. Other browser tabs follow changes
 * through the `storage` event.
 */
export function useBoardTabs() {
  const tabs = useState<BoardTab[]>('board-tabs', () => [])
  const groups = useState<BoardTabGroup[]>('board-tab-groups', () => [])
  const closed = useState<ClosedBoardTabs[]>('board-tabs-closed', () => [])
  const { user } = useUserSession()

  function load(): BoardTabsState {
    if (!import.meta.client) return { tabs: tabs.value, groups: groups.value }
    const userId = user.value?.id
    let state: BoardTabsState = { tabs: [], groups: [] }
    let recent: ClosedBoardTabs[] = []
    try {
      if (userId) {
        const raw = localStorage.getItem(boardTabsKey)
        state = parseBoardTabsState(raw, userId)
        recent = parseClosedBoardTabs(raw, userId)
      }
    }
    catch { /* storage unavailable */ }
    tabs.value = state.tabs
    groups.value = state.groups
    closed.value = recent
    return state
  }

  /** Saves tabs and groups, and the closed tabs when given (else the loaded ones stay). */
  function save(next: BoardTabsState, nextClosed = closed.value) {
    const state = normalizeTabGroups(next.tabs, next.groups)
    tabs.value = state.tabs
    groups.value = state.groups
    closed.value = nextClosed
    const userId = user.value?.id
    if (!userId) return
    try {
      localStorage.setItem(boardTabsKey, serializeBoardTabs(state.tabs, userId, state.groups, nextClosed))
    }
    catch { /* storage unavailable */ }
  }

  /** Reads storage, applies `change` and saves when it returns a new state. */
  function apply(change: (state: BoardTabsState) => BoardTabsState) {
    if (!import.meta.client) return
    const state = load()
    const next = change(state)
    if (next.tabs !== state.tabs || next.groups !== state.groups) save(next)
  }

  if (import.meta.client && !listening) {
    listening = true
    window.addEventListener('storage', (e) => {
      if (e.key === boardTabsKey || e.key === null) load()
    })
  }

  return {
    tabs,
    groups,
    /** Adds the board or view as a tab (or updates its name). */
    remember(tab: BoardTab) {
      apply(s => ({ ...s, tabs: openBoardTab(s.tabs, tab) }))
    },
    /**
     * Closes a tab; returns the tab to show instead, if any. `reopenable`: closed
     * by hand, so it can be reopened; otherwise (the board or view is gone) it is
     * also dropped from the closed tabs.
     */
    forget(id: string, { reopenable = false } = {}): BoardTab | null {
      if (!import.meta.client) return null
      const state = load()
      const { tabs: rest, next } = closeBoardTab(state.tabs, id)
      const recent = reopenable ? rememberClosedTabs(closed.value, state, [id]) : forgetClosedTabs(closed.value, [id])
      if (rest !== state.tabs || recent !== closed.value) save({ ...state, tabs: rest }, recent)
      return next
    },
    /** Closes every tab of a group; returns the tab to show instead of `activeId` when it was one of them. */
    forgetGroup(groupId: string, activeId: string): BoardTab | null {
      if (!import.meta.client) return null
      const state = load()
      const i = state.tabs.findIndex(t => t.id === activeId)
      const rest = state.tabs.filter(t => t.groupId !== groupId)
      const recent = rememberClosedTabs(closed.value, state, state.tabs.filter(t => t.groupId === groupId).map(t => t.id))
      save({ tabs: rest, groups: state.groups.filter(g => g.id !== groupId) }, recent)
      if (i < 0 || state.tabs[i]!.groupId !== groupId) return null
      // The nearest remaining tab to the right, else to the left.
      const after = state.tabs.slice(i + 1).find(t => t.groupId !== groupId)
      const before = state.tabs.slice(0, i).reverse().find(t => t.groupId !== groupId)
      return after ?? before ?? null
    },
    /** Whether a tab closed by hand can be reopened. */
    canReopen: computed(() => closed.value.length > 0),
    /** Reopens the most recently closed tab (or group) in its old place; returns the tab to show, null when none is left. */
    reopen(): BoardTab | null {
      if (!import.meta.client) return null
      const state = load()
      const { state: next, closed: recent, reopened } = reopenClosedTabs(state, closed.value)
      if (recent !== closed.value) save(next, recent)
      return reopened
    },
    /** Moves a tab one or more places left (negative) or right; like a drop, it may join or leave a group. */
    move(id: string, step: number) {
      apply((s) => {
        const moved = moveBoardTab(s.tabs, id, step)
        return moved === s.tabs ? s : dropBoardTab(s, moved.map(t => t.id), id)
      })
    },
    /** Puts the tabs in the order of `ids` after tab `movedId` was dragged (it may join or leave a group). */
    drop(ids: string[], movedId: string) {
      apply(s => dropBoardTab(s, ids, movedId))
    },
    /** Adds a tab to a group, or to a new one (`null`); returns the group id. */
    group(id: string, groupId: string | null): string {
      const newGroupId = groupId ?? crypto.randomUUID()
      apply(s => addTabToGroup(s, id, groupId ? { groupId } : { newGroupId }))
      return newGroupId
    },
    ungroupTab(id: string) {
      apply(s => removeTabFromGroup(s, id))
    },
    ungroup(groupId: string) {
      apply(s => ungroupTabs(s, groupId))
    },
    updateGroup(groupId: string, patch: Partial<Omit<BoardTabGroup, 'id'>>) {
      apply(s => ({ ...s, groups: updateTabGroup(s.groups, groupId, patch) }))
    },
  }
}
