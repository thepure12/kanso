import { describe, expect, it } from 'vitest'
import { addTabToGroup, BOARD_TABS_MAX, type BoardTab, type BoardTabGroup, boardTabPath, CLOSED_TABS_MAX, closeBoardTab, forgetClosedTabs, parseClosedBoardTabs, rememberClosedTabs, reopenClosedTabs, dropBoardTab, moveBoardTab, nextTabGroupColor, normalizeTabGroups, openBoardTab, parseBoardTabs, parseBoardTabsState, removeTabFromGroup, reorderBoardTabs, serializeBoardTabs, shownBoardTabs, stepBoardTab, TAB_GROUP_NAME_MAX, ungroupTabs, updateTabGroup } from '../../app/utils/boardTabs'

const a = { id: 'a', name: 'A' }
const b = { id: 'b', name: 'B' }
const c = { id: 'c', name: 'C' }

describe('board tabs', () => {
  it('reads only the same user\'s tabs and drops bad entries', () => {
    const raw = serializeBoardTabs([a, b], 'u1')
    expect(parseBoardTabs(raw, 'u1')).toEqual([a, b])
    expect(parseBoardTabs(raw, 'u2')).toEqual([])
    expect(parseBoardTabs(null, 'u1')).toEqual([])
    expect(parseBoardTabs('nope', 'u1')).toEqual([])
    expect(parseBoardTabs(JSON.stringify({ userId: 'u1', tabs: [a, { id: 1 }, null, a, b] }), 'u1')).toEqual([a, b])
  })

  it('keeps custom view tabs apart from board tabs', () => {
    const v = { id: 'v', name: 'V', kind: 'view' as const }
    const raw = serializeBoardTabs([a, v], 'u1')
    expect(parseBoardTabs(raw, 'u1')).toEqual([a, v])
    expect(parseBoardTabs(JSON.stringify({ userId: 'u1', tabs: [{ id: 'x', name: 'X', kind: 'other' }] }), 'u1')).toEqual([{ id: 'x', name: 'X' }])
    expect(boardTabPath(a)).toBe('/boards/a')
    expect(boardTabPath(v)).toBe('/views/v')
    expect(openBoardTab([a, v], v)).toEqual([a, v])
    expect(stepBoardTab([a, v], 'a', 1)).toBe(v)
  })

  it('opens new tabs at the end and renames known ones in place', () => {
    const tabs = [a, b]
    expect(openBoardTab(tabs, c)).toEqual([a, b, c])
    expect(openBoardTab(tabs, { id: 'a', name: 'A2' })).toEqual([{ id: 'a', name: 'A2' }, b])
    expect(openBoardTab(tabs, a)).toBe(tabs)
  })

  it('drops the first tabs past the limit', () => {
    const many = Array.from({ length: BOARD_TABS_MAX }, (_, i) => ({ id: `t${i}`, name: `T${i}` }))
    const next = openBoardTab(many, c)
    expect(next).toHaveLength(BOARD_TABS_MAX)
    expect(next[0]!.id).toBe('t1')
    expect(next.at(-1)).toEqual(c)
  })

  it('closes a tab and picks its right neighbour, else the left one', () => {
    expect(closeBoardTab([a, b, c], 'b')).toEqual({ tabs: [a, c], next: c })
    expect(closeBoardTab([a, b, c], 'c')).toEqual({ tabs: [a, b], next: b })
    expect(closeBoardTab([a], 'a')).toEqual({ tabs: [], next: null })
    expect(closeBoardTab([a], 'x')).toEqual({ tabs: [a], next: null })
  })

  it('steps through tabs, wrapping around', () => {
    expect(stepBoardTab([a, b, c], 'c', 1)).toBe(a)
    expect(stepBoardTab([a, b, c], 'a', -1)).toBe(c)
    expect(stepBoardTab([a], 'a', 1)).toBeNull()
    expect(stepBoardTab([a, b], 'x', 1)).toBeNull()
  })

  it('reorders tabs by id, keeping tabs missing from the list at the end', () => {
    const tabs = [a, b, c]
    expect(reorderBoardTabs(tabs, ['c', 'a', 'b'])).toEqual([c, a, b])
    expect(reorderBoardTabs(tabs, ['b', 'x', 'b', 'a'])).toEqual([b, a, c])
    expect(reorderBoardTabs(tabs, ['a', 'b', 'c'])).toBe(tabs)
  })

  it('moves a tab left or right, stopping at the ends', () => {
    const tabs = [a, b, c]
    expect(moveBoardTab(tabs, 'a', 1)).toEqual([b, a, c])
    expect(moveBoardTab(tabs, 'c', -2)).toEqual([c, a, b])
    expect(moveBoardTab(tabs, 'b', 5)).toEqual([a, c, b])
    expect(moveBoardTab(tabs, 'a', -1)).toBe(tabs)
    expect(moveBoardTab(tabs, 'x', 1)).toBe(tabs)
  })
})

describe('board tab groups', () => {
  const d = { id: 'd', name: 'D' }
  const state = (tabs: BoardTab[], groups: BoardTabGroup[] = []) => ({ tabs, groups })

  it('stores groups with the tabs and drops bad or empty ones', () => {
    const g: BoardTabGroup = { id: 'g', name: 'Work', color: 'blue', collapsed: true }
    const raw = serializeBoardTabs([{ ...a, groupId: 'g' }, b], 'u1', [g])
    expect(parseBoardTabsState(raw, 'u1')).toEqual({ tabs: [{ ...a, groupId: 'g' }, b], groups: [g] })
    // Old storage without groups still reads.
    expect(parseBoardTabsState(serializeBoardTabs([a], 'u1'), 'u1')).toEqual({ tabs: [a], groups: [] })
    const messy = JSON.stringify({
      userId: 'u1',
      tabs: [{ ...a, groupId: 'gone' }, { ...b, groupId: 'g' }, { ...c, groupId: 'g' }],
      groups: [{ id: 'g', name: 'G', color: 'nope' }, { id: 'empty', name: 'E', color: 'red' }, { id: 1 }],
    })
    expect(parseBoardTabsState(messy, 'u1')).toEqual({
      tabs: [a, { ...b, groupId: 'g' }, { ...c, groupId: 'g' }],
      groups: [{ id: 'g', name: 'G', color: 'grey' }],
    })
  })

  it('keeps a group\'s tabs together', () => {
    const g: BoardTabGroup = { id: 'g', name: '', color: 'red' }
    const s = normalizeTabGroups([{ ...a, groupId: 'g' }, b, { ...c, groupId: 'g' }], [g])
    expect(s.tabs.map(t => t.id)).toEqual(['a', 'c', 'b'])
    const same = state([a, b], [])
    expect(normalizeTabGroups(same.tabs, same.groups).tabs).toBe(same.tabs)
  })

  it('adds tabs to new and existing groups and takes them out again', () => {
    let s = addTabToGroup(state([a, b, c, d]), 'b', { newGroupId: 'g' })
    expect(s.groups).toEqual([{ id: 'g', name: '', color: 'grey' }])
    expect(s.tabs).toEqual([a, { ...b, groupId: 'g' }, c, d])
    s = addTabToGroup(s, 'd', { groupId: 'g' })
    expect(s.tabs.map(t => [t.id, t.groupId])).toEqual([['a', undefined], ['b', 'g'], ['d', 'g'], ['c', undefined]])
    s = addTabToGroup(s, 'a', { newGroupId: 'h' })
    expect(s.groups.map(g => g.color)).toEqual(['grey', 'blue'])
    s = removeTabFromGroup(s, 'b')
    expect(s.tabs.map(t => [t.id, t.groupId])).toEqual([['a', 'h'], ['d', 'g'], ['b', undefined], ['c', undefined]])
    s = removeTabFromGroup(s, 'd')
    expect(s.groups.map(g => g.id)).toEqual(['h'])
    s = ungroupTabs(s, 'h')
    expect(s).toEqual({ tabs: [a, d, b, c], groups: [] })
  })

  it('keeps the group when a tab is renamed', () => {
    expect(openBoardTab([{ ...a, groupId: 'g' }], { id: 'a', name: 'A2' })).toEqual([{ id: 'a', name: 'A2', groupId: 'g' }])
  })

  it('renames, recolours and collapses groups', () => {
    const groups: BoardTabGroup[] = [{ id: 'g', name: '', color: 'grey' }]
    expect(updateTabGroup(groups, 'g', { name: `  ${'x'.repeat(60)} ` })[0]!.name).toHaveLength(TAB_GROUP_NAME_MAX)
    expect(updateTabGroup(groups, 'g', { color: 'pink', collapsed: true })[0]).toEqual({ id: 'g', name: '', color: 'pink', collapsed: true })
    expect(updateTabGroup([{ ...groups[0]!, collapsed: true }], 'g', { collapsed: false })[0]).toEqual(groups[0])
  })

  it('joins or leaves groups by where a tab is dropped', () => {
    const groups: BoardTabGroup[] = [{ id: 'g', name: '', color: 'grey' }]
    const s = state([a, { ...b, groupId: 'g' }, { ...c, groupId: 'g' }, d], groups)
    // Between two tabs of the group: joins it.
    expect(dropBoardTab(s, ['b', 'a', 'c', 'd'], 'a').tabs.map(t => [t.id, t.groupId])).toEqual([['b', 'g'], ['a', 'g'], ['c', 'g'], ['d', undefined]])
    // Next to its group: stays in it.
    expect(dropBoardTab(s, ['a', 'c', 'b', 'd'], 'c').tabs.map(t => [t.id, t.groupId])).toEqual([['a', undefined], ['c', 'g'], ['b', 'g'], ['d', undefined]])
    // Away from its group: leaves it.
    expect(dropBoardTab(s, ['a', 'b', 'd', 'c'], 'c').tabs.map(t => [t.id, t.groupId])).toEqual([['a', undefined], ['b', 'g'], ['d', undefined], ['c', undefined]])
  })

  it('hides collapsed groups\' tabs except the current one', () => {
    const tabs = [a, { ...b, groupId: 'g' }, { ...c, groupId: 'g' }]
    const groups: BoardTabGroup[] = [{ id: 'g', name: '', color: 'grey', collapsed: true }]
    expect([...shownBoardTabs(tabs, groups, 'a')]).toEqual(['a'])
    expect([...shownBoardTabs(tabs, groups, 'c')]).toEqual(['a', 'c'])
    expect(nextTabGroupColor(groups)).toBe('blue')
  })

  describe('closed tabs', () => {
    const g: BoardTabGroup = { id: 'g', name: 'Work', color: 'blue' }

    it('remembers a closed tab with its place and reopens it there', () => {
      const state = { tabs: [a, b, c], groups: [] }
      const closed = rememberClosedTabs([], state, ['b'])
      expect(closed).toEqual([{ tabs: [b], index: 1 }])
      const { state: next, closed: rest, reopened } = reopenClosedTabs({ tabs: [a, c], groups: [] }, closed)
      expect(next.tabs).toEqual([a, b, c])
      expect(rest).toEqual([])
      expect(reopened).toEqual(b)
    })

    it('reopens the newest close first, and nothing when none is left', () => {
      let closed = rememberClosedTabs([], { tabs: [a, b, c], groups: [] }, ['a'])
      closed = rememberClosedTabs(closed, { tabs: [b, c], groups: [] }, ['c'])
      const first = reopenClosedTabs({ tabs: [b], groups: [] }, closed)
      expect(first.reopened).toEqual(c)
      expect(first.state.tabs).toEqual([b, c])
      const second = reopenClosedTabs(first.state, first.closed)
      expect(second.reopened).toEqual(a)
      expect(second.state.tabs).toEqual([a, b, c])
      const none = reopenClosedTabs(second.state, second.closed)
      expect(none.reopened).toBeNull()
      expect(none.state).toBe(second.state)
    })

    it('keeps only the newest closes and moves a tab closed again to the end', () => {
      const many = Array.from({ length: CLOSED_TABS_MAX + 2 }, (_, i) => ({ id: `t${i}`, name: `T${i}` }))
      let closed: ReturnType<typeof rememberClosedTabs> = []
      for (const tab of many) closed = rememberClosedTabs(closed, { tabs: [tab], groups: [] }, [tab.id])
      expect(closed).toHaveLength(CLOSED_TABS_MAX)
      expect(closed[0]!.tabs[0]!.id).toBe('t2')
      const again = rememberClosedTabs(closed, { tabs: [many[5]!], groups: [] }, ['t5'])
      expect(again.filter(e => e.tabs[0]!.id === 't5')).toHaveLength(1)
      expect(again.at(-1)!.tabs[0]!.id).toBe('t5')
      expect(rememberClosedTabs(closed, { tabs: [], groups: [] }, ['x'])).toBe(closed)
    })

    it('reopens a closed group as a group, recreated and expanded when gone', () => {
      const state = { tabs: [a, { ...b, groupId: 'g' }, { ...c, groupId: 'g' }], groups: [{ ...g, collapsed: true }] }
      const closed = rememberClosedTabs([], state, ['b', 'c'])
      expect(closed).toEqual([{ tabs: [{ ...b, groupId: 'g' }, { ...c, groupId: 'g' }], index: 1, group: { ...g, collapsed: true } }])
      const { state: next, reopened } = reopenClosedTabs({ tabs: [a], groups: [] }, closed)
      expect(next.tabs).toEqual(state.tabs)
      expect(next.groups).toEqual([g])
      expect(reopened).toEqual({ ...b, groupId: 'g' })
    })

    it('puts a tab back into its group while the group still exists', () => {
      const state = { tabs: [{ ...a, groupId: 'g' }, { ...b, groupId: 'g' }, c], groups: [g] }
      const closed = rememberClosedTabs([], state, ['a'])
      const { state: next } = reopenClosedTabs({ tabs: [c, { ...b, groupId: 'g' }], groups: [g] }, closed)
      // Back at its old place (first), the group gathering behind it.
      expect(next.tabs).toEqual([{ ...a, groupId: 'g' }, { ...b, groupId: 'g' }, c])
      expect(next.groups).toEqual([g])
    })

    it('leaves tabs open meanwhile in place and drops the first others past the limit', () => {
      const closed = rememberClosedTabs([], { tabs: [a, b], groups: [] }, ['b'])
      const open = reopenClosedTabs({ tabs: [b, a], groups: [] }, closed)
      expect(open.state.tabs).toEqual([b, a])
      expect(open.reopened).toEqual(b)
      const many = Array.from({ length: BOARD_TABS_MAX }, (_, i) => ({ id: `t${i}`, name: `T${i}` }))
      const full = reopenClosedTabs({ tabs: many, groups: [] }, [{ tabs: [c], index: 0 }])
      expect(full.state.tabs).toHaveLength(BOARD_TABS_MAX)
      expect(full.state.tabs[0]).toEqual(c)
      expect(full.state.tabs[1]!.id).toBe('t1')
    })

    it('forgets gone boards and views among the closed tabs', () => {
      const closed = [{ tabs: [a], index: 0 }, { tabs: [b, c], index: 1 }]
      expect(forgetClosedTabs(closed, ['a', 'b'])).toEqual([{ tabs: [c], index: 1 }])
      expect(forgetClosedTabs(closed, ['x'])).toBe(closed)
    })

    it('stores closed tabs with the tabs and reads back only good entries', () => {
      const closed = [{ tabs: [{ ...b, groupId: 'g' }], index: 2, group: g }]
      const raw = serializeBoardTabs([a], 'u1', [], closed)
      expect(parseClosedBoardTabs(raw, 'u1')).toEqual(closed)
      expect(parseClosedBoardTabs(raw, 'u2')).toEqual([])
      expect(parseBoardTabs(raw, 'u1')).toEqual([a])
      expect(parseClosedBoardTabs(serializeBoardTabs([a], 'u1'), 'u1')).toEqual([])
      const bad = JSON.stringify({ userId: 'u1', tabs: [], closed: [null, { tabs: [] }, { tabs: [{ id: 1 }] }, { tabs: [{ ...c, groupId: 'x' }], index: -3 }] })
      expect(parseClosedBoardTabs(bad, 'u1')).toEqual([{ tabs: [c], index: 0 }])
    })
  })
})
