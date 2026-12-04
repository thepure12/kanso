import { describe, expect, it } from 'vitest'
import { carouselColumnsKey, carouselIndex, carouselStep } from '../../app/utils/carouselColumns'

describe('carouselIndex', () => {
  const ids = ['a', 'b', 'c']
  it('starts at the first card and is -1 for an empty column', () => {
    expect(carouselIndex(ids, undefined)).toBe(0)
    expect(carouselIndex([], { id: 'a', index: 0 })).toBe(-1)
  })
  it('follows the remembered card when it moves', () => {
    expect(carouselIndex(['x', 'a', 'b', 'c'], { id: 'b', index: 1 })).toBe(2)
  })
  it('falls back to the clamped index once the card is gone', () => {
    expect(carouselIndex(['a', 'c'], { id: 'b', index: 1 })).toBe(1)
    expect(carouselIndex(['a'], { id: 'c', index: 2 })).toBe(0)
  })
})

describe('carouselStep', () => {
  const ids = ['a', 'b', 'c']
  it('steps forward and back', () => {
    expect(carouselStep(ids, { id: 'b', index: 1 }, 1)).toEqual({ id: 'c', index: 2 })
    expect(carouselStep(ids, { id: 'b', index: 1 }, -1)).toEqual({ id: 'a', index: 0 })
    expect(carouselStep(ids, undefined, 1)).toEqual({ id: 'b', index: 1 })
  })
  it('stops at either end', () => {
    expect(carouselStep(ids, { id: 'c', index: 2 }, 1)).toBeNull()
    expect(carouselStep(ids, undefined, -1)).toBeNull()
    expect(carouselStep([], undefined, 1)).toBeNull()
  })
})

it('keys the stored list per board', () => {
  expect(carouselColumnsKey('b1')).toBe('kanban:carousel-columns:b1')
})
