import { describe, expect, it } from 'vitest'
import type { ViewColumn } from '#shared/types/customViews'
import { addViewColumns, expandTagFilter, mergeTagsByName, reorderViewColumnIds, viewColumnShortcuts } from '../../app/utils/customViews'
import { emptyFilter } from '../../app/utils/cardFilter'

describe('reorderViewColumnIds', () => {
  it('puts the shown columns in their new order', () => {
    expect(reorderViewColumnIds(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual(['c', 'a', 'b'])
  })

  it('keeps columns that are not shown in their slots', () => {
    expect(reorderViewColumnIds(['a', 'x', 'b', 'c'], ['c', 'b', 'a'])).toEqual(['c', 'x', 'b', 'a'])
  })
})

describe('viewColumnShortcuts', () => {
  const col = (columnId: string, boardId: string, boardName: string, teamId: string | null = null, teamName: string | null = null): ViewColumn =>
    ({ columnId, boardId, boardName, title: columnId, color: null, teamId, teamName })

  it('offers each team with boards (by name), then each board in list order', () => {
    const shortcuts = viewColumnShortcuts([
      col('a1', 'a', 'Alpha', 't2', 'Zeta team'),
      col('a2', 'a', 'Alpha', 't2', 'Zeta team'),
      col('b1', 'b', 'Beta', 't1', 'Ops'),
      col('p1', 'p', 'Personal'),
      col('c1', 'c', 'Gamma', 't2', 'Zeta team'),
    ])
    expect(shortcuts.map(s => [s.kind, s.name, s.boardCount, s.columnIds])).toEqual([
      ['team', 'Ops', 1, ['b1']],
      ['team', 'Zeta team', 2, ['a1', 'a2', 'c1']],
      ['board', 'Alpha', 1, ['a1', 'a2']],
      ['board', 'Beta', 1, ['b1']],
      ['board', 'Personal', 1, ['p1']],
      ['board', 'Gamma', 1, ['c1']],
    ])
  })
})

describe('addViewColumns', () => {
  it('appends the columns not in the view yet, in their order', () => {
    expect(addViewColumns(['b', 'x'], ['a', 'b', 'c'], 50)).toEqual(['b', 'x', 'a', 'c'])
  })

  it('stops at the column limit', () => {
    expect(addViewColumns(['a'], ['b', 'c', 'd'], 3)).toEqual(['a', 'b', 'c'])
  })
})

describe('mergeTagsByName', () => {
  it('makes tags of the same name one entry and expands a picked one to all of them', () => {
    const { tags, sameName } = mergeTagsByName([
      { id: 't1', name: 'Bug', color: '#f00' },
      { id: 't2', name: 'Feature', color: '#0f0' },
      { id: 't3', name: ' bug ', color: '#00f' },
    ])
    expect(tags.map(t => t.id)).toEqual(['t1', 't2'])
    expect(expandTagFilter({ ...emptyFilter(), tagIds: ['t1'] }, sameName).tagIds).toEqual(['t1', 't3'])
    expect(expandTagFilter({ ...emptyFilter(), tagIds: ['t2', 'gone'] }, sameName).tagIds).toEqual(['t2', 'gone'])
  })
})
