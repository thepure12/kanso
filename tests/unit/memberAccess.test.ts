import { describe, expect, it } from 'vitest'
import { cardAccess, columnAccess } from '../../app/utils/memberAccess'

const limits = { defaultAccess: 'none' as const, columns: { a: 'edit' as const, b: 'read' as const }, cards: { x: 'edit' as const, y: 'none' as const }, tags: { t1: 'read' as const, t2: 'edit' as const, t3: 'none' as const }, columnGroups: {} as Record<string, 'none' | 'read' | 'edit'> }

describe('member access', () => {
  it('puts card tags between the card and its column, most generous tag first', () => {
    expect(cardAccess(limits, 'editor', { id: 'z', columnId: 'a', tagIds: ['t1'] })).toBe('read')
    expect(cardAccess(limits, 'editor', { id: 'z', columnId: 'c', tagIds: ['t1', 't2'] })).toBe('edit')
    expect(cardAccess(limits, 'editor', { id: 'z', columnId: 'a', tagIds: ['t3'] })).toBe('none')
    expect(cardAccess(limits, 'editor', { id: 'z', columnId: 'b', tagIds: ['other'] })).toBe('read')
    expect(cardAccess(limits, 'editor', { id: 'y', columnId: 'c', tagIds: ['t2'] })).toBe('none')
    expect(cardAccess(limits, 'viewer', { id: 'z', columnId: 'c', tagIds: ['t2'] })).toBe('read')
  })

  it('follows card, then column, then default', () => {
    expect(cardAccess(limits, 'editor', { id: 'x', columnId: 'c' })).toBe('edit')
    expect(cardAccess(limits, 'editor', { id: 'y', columnId: 'a' })).toBe('none')
    expect(cardAccess(limits, 'editor', { id: 'z', columnId: 'b' })).toBe('read')
    expect(cardAccess(limits, 'editor', { id: 'z', columnId: 'c' })).toBe('none')
    expect(columnAccess(limits, 'editor', 'a')).toBe('edit')
  })

  it('caps viewers at read and ignores limits without them or for owners', () => {
    expect(cardAccess(limits, 'viewer', { id: 'x', columnId: 'c' })).toBe('read')
    expect(cardAccess(null, 'viewer', { id: 'x', columnId: 'c' })).toBe('read')
    expect(cardAccess(null, 'editor', { id: 'x', columnId: 'c' })).toBe('edit')
    expect(columnAccess(limits, 'owner', 'zzz')).toBe('edit')
  })

  it('caps commenters at read like viewers', () => {
    expect(cardAccess(limits, 'commenter', { id: 'x', columnId: 'c' })).toBe('read')
    expect(cardAccess(limits, 'commenter', { id: 'y', columnId: 'a' })).toBe('none')
    expect(cardAccess(null, 'commenter', { id: 'x', columnId: 'c' })).toBe('read')
  })

  it('puts column tags between the column and the default, most generous first', () => {
    const l = { ...limits, columnGroups: { g1: 'read' as const, g2: 'edit' as const } }
    const groups = [{ id: 'g1', columnIds: ['a', 'c', 'd'] }, { id: 'g2', columnIds: ['d', 'e'] }, { id: 'g3', columnIds: ['f'] }]
    expect(columnAccess(l, 'editor', 'c', groups)).toBe('read')
    expect(columnAccess(l, 'editor', 'd', groups)).toBe('edit')
    expect(columnAccess(l, 'editor', 'a', groups)).toBe('edit') // own entry wins
    expect(columnAccess(l, 'editor', 'f', groups)).toBe('none') // group without entry
    expect(columnAccess(l, 'editor', 'c')).toBe('none') // groups unknown
    expect(cardAccess(l, 'editor', { id: 'z', columnId: 'e' }, groups)).toBe('edit')
    expect(cardAccess(l, 'editor', { id: 'z', columnId: 'e', tagIds: ['t3'] }, groups)).toBe('none') // card tag wins
    expect(cardAccess(l, 'viewer', { id: 'z', columnId: 'e' }, groups)).toBe('read')
  })
})
