import { describe, expect, it } from 'vitest'
import { CAROUSEL_AUTOPLAY_DEFAULT, carouselAutoplayKey, carouselAutoplaySeconds, carouselColumnsKey, carouselIndex, carouselStep, parseCarouselAutoplay, pruneCarouselAutoplay } from '../../app/utils/carouselColumns'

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

describe('carouselStep with wrap', () => {
  const ids = ['a', 'b', 'c']
  it('goes round past either end', () => {
    expect(carouselStep(ids, { id: 'c', index: 2 }, 1, true)).toEqual({ id: 'a', index: 0 })
    expect(carouselStep(ids, { id: 'a', index: 0 }, -1, true)).toEqual({ id: 'c', index: 2 })
    expect(carouselStep(ids, { id: 'a', index: 0 }, 1, true)).toEqual({ id: 'b', index: 1 })
  })
  it('is null without cards', () => {
    expect(carouselStep([], undefined, 1, true)).toBeNull()
  })
})

describe('carousel auto-play settings', () => {
  it('reads only whole seconds per column', () => {
    expect(parseCarouselAutoplay(null)).toEqual({})
    expect(parseCarouselAutoplay('nope')).toEqual({})
    expect(parseCarouselAutoplay('[1]')).toEqual({})
    expect(parseCarouselAutoplay('{"a":5,"b":"5","c":0,"d":2.5,"e":3600,"f":3601}')).toEqual({ a: 5, e: 3600 })
  })
  it('prunes gone columns', () => {
    expect(pruneCarouselAutoplay({ a: 5, b: 10 }, ['b'])).toEqual({ b: 10 })
  })
  it('has a board key and a default among the choices', () => {
    expect(carouselAutoplayKey('x')).toBe('kanban:carousel-autoplay:x')
    expect(carouselAutoplaySeconds).toContain(CAROUSEL_AUTOPLAY_DEFAULT)
  })
})
