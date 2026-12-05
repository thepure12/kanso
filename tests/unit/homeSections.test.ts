import { describe, expect, it } from 'vitest'
import { pruneHomeSections } from '../../app/utils/homeSections'

describe('pruneHomeSections', () => {
  it('drops folded sections of teams that are gone and keeps the rest', () => {
    expect(pruneHomeSections(['starred', 'team:a', 'team:b', 'personal', 'starred'], ['b'])).toEqual(['starred', 'team:b', 'personal'])
  })
})
