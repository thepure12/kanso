import { describe, expect, it } from 'vitest'
import { applyShownOrder, defaultHomeSections, moveHomeSection, orderHomeSections, parseHomeSections, pruneHomeSections, serializeHomeSections } from '../../app/utils/homeSections'

describe('pruneHomeSections', () => {
  it('drops folded sections of teams that are gone and keeps the rest', () => {
    expect(pruneHomeSections(['starred', 'team:a', 'team:b', 'personal', 'starred'], ['b'])).toEqual(['starred', 'team:b', 'personal'])
  })
})

const known = defaultHomeSections(['t1', 't2'])

describe('home sections', () => {
  it('starts with the default order', () => {
    expect(known).toEqual(['digests', 'starred', 'views', 'team:t1', 'team:t2', 'personal', 'archived'])
    expect(orderHomeSections(known, [])).toEqual(known)
  })

  it('applies a saved order, drops unknown keys and puts new sections after their default predecessor', () => {
    const saved = ['personal', 'team:gone', 'starred', 'digests', 'team:t1', 'views', 'archived']
    expect(orderHomeSections(known, saved)).toEqual(['personal', 'starred', 'digests', 'team:t1', 'team:t2', 'views', 'archived'])
    expect(orderHomeSections(known, ['archived', 'starred'])).toEqual(['digests', 'archived', 'starred', 'views', 'team:t1', 'team:t2', 'personal'])
  })

  it('reorders the shown sections and leaves hidden ones in place', () => {
    const order = ['digests', 'starred', 'views', 'personal', 'archived']
    // digests and archived hidden
    expect(applyShownOrder(order, ['personal', 'starred', 'views'])).toEqual(['digests', 'personal', 'starred', 'views', 'archived'])
    expect(moveHomeSection(order, ['starred', 'views', 'personal'], 'personal', -1)).toEqual(['digests', 'starred', 'personal', 'views', 'archived'])
    expect(moveHomeSection(order, ['starred', 'views', 'personal'], 'starred', -1)).toBe(order)
    expect(moveHomeSection(order, ['starred', 'views', 'personal'], 'personal', 1)).toBe(order)
  })

  it('keeps the order per user', () => {
    const raw = serializeHomeSections(['personal', 'starred'], 'u1')
    expect(parseHomeSections(raw, 'u1')).toEqual(['personal', 'starred'])
    expect(parseHomeSections(raw, 'u2')).toEqual([])
    expect(parseHomeSections('not json', 'u1')).toEqual([])
    expect(parseHomeSections(null, 'u1')).toEqual([])
  })
})
