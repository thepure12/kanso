import { describe, expect, it } from 'vitest'
import { homeTileStep, moveHomeTile, orderHomeTiles, parseHomeTiles, pruneHomeTiles, serializeHomeTiles } from '../../app/utils/homeTiles'

const items = (...ids: string[]) => ids.map(id => ({ id }))
const ids = (list: { id: string }[]) => list.map(x => x.id)

describe('orderHomeTiles', () => {
  it('keeps the server order without a saved one', () => {
    const list = items('a', 'b', 'c')
    expect(orderHomeTiles(list, undefined)).toBe(list)
    expect(orderHomeTiles(list, [])).toBe(list)
  })

  it('puts saved ids first in their order, drops unknown ones and adds new tiles at the end', () => {
    expect(ids(orderHomeTiles(items('a', 'b', 'c', 'd'), ['c', 'gone', 'a']))).toEqual(['c', 'a', 'b', 'd'])
  })
})

describe('moveHomeTile', () => {
  it('moves a tile by one place and refuses to move past the ends', () => {
    const list = ['a', 'b', 'c']
    expect(moveHomeTile(list, 'b', -1)).toEqual(['b', 'a', 'c'])
    expect(moveHomeTile(list, 'b', 1)).toEqual(['a', 'c', 'b'])
    expect(moveHomeTile(list, 'a', -1)).toBe(list)
    expect(moveHomeTile(list, 'c', 1)).toBe(list)
    expect(moveHomeTile(list, 'x', 1)).toBe(list)
  })
})

describe('homeTileStep', () => {
  const key = (key: string, mods: Partial<KeyboardEvent> = { altKey: true, shiftKey: true }) => ({ key, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, ...mods }) as KeyboardEvent
  it('answers Alt+Shift+arrows only', () => {
    expect(homeTileStep(key('ArrowLeft'))).toBe(-1)
    expect(homeTileStep(key('ArrowUp'))).toBe(-1)
    expect(homeTileStep(key('ArrowRight'))).toBe(1)
    expect(homeTileStep(key('ArrowDown'))).toBe(1)
    expect(homeTileStep(key('ArrowLeft', { altKey: true }))).toBe(0)
    expect(homeTileStep(key('ArrowLeft', { altKey: true, shiftKey: true, ctrlKey: true }))).toBe(0)
    expect(homeTileStep(key('Enter'))).toBe(0)
  })
})

describe('stored tile orders', () => {
  it('round-trips for the same user only and skips bad entries', () => {
    const raw = serializeHomeTiles({ 'personal': ['a', 'b'], 'team:t1': ['c'] }, 'u1')
    expect(parseHomeTiles(raw, 'u1')).toEqual({ 'personal': ['a', 'b'], 'team:t1': ['c'] })
    expect(parseHomeTiles(raw, 'u2')).toEqual({})
    expect(parseHomeTiles('not json', 'u1')).toEqual({})
    expect(parseHomeTiles(null, 'u1')).toEqual({})
    expect(parseHomeTiles(JSON.stringify({ userId: 'u1', orders: { personal: 'a', views: [1, 'v'], starred: [] } }), 'u1')).toEqual({ views: ['v'] })
  })

  it('forgets sections of teams that are gone', () => {
    expect(pruneHomeTiles({ 'personal': ['a'], 'team:t1': ['b'], 'team:t2': ['c'] }, ['t2'])).toEqual({ 'personal': ['a'], 'team:t2': ['c'] })
  })
})
