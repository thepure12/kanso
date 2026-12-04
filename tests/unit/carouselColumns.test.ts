import { describe, expect, it } from 'vitest'
import { AUTOPLAY_DEFAULT, autoplaySpeeds, carouselAutoplayKey, carouselColumnsKey, carouselIndex, carouselStep, carouselStepSeconds, loopScroll, parseCarouselAutoplay, pruneCarouselAutoplay, scrollPixelsPerSecond, serializeCarouselAutoplay } from '../../app/utils/carouselColumns'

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

describe('auto-play settings', () => {
  it('reads only known speeds per column', () => {
    expect(parseCarouselAutoplay(null)).toEqual({})
    expect(parseCarouselAutoplay('nope')).toEqual({})
    expect(parseCarouselAutoplay('[1]')).toEqual({})
    expect(parseCarouselAutoplay('{"a":"slow","b":5,"c":"fast","d":"warp"}')).toEqual({ a: { speed: 'slow', reverse: false }, c: { speed: 'fast', reverse: false } })
  })
  it('reads and writes the direction, keeping the bare speed for forward columns', () => {
    const autoplay = { a: { speed: 'slow' as const, reverse: true }, b: { speed: 'fast' as const, reverse: false } }
    const raw = serializeCarouselAutoplay(autoplay)
    expect(JSON.parse(raw)).toEqual({ a: { speed: 'slow', reverse: true }, b: 'fast' })
    expect(parseCarouselAutoplay(raw)).toEqual(autoplay)
    expect(parseCarouselAutoplay('{"a":{"speed":"warp","reverse":true},"b":{"speed":"slow","reverse":"yes"}}')).toEqual({ b: { speed: 'slow', reverse: false } })
  })
  it('prunes gone columns', () => {
    expect(pruneCarouselAutoplay({ a: 'slow', b: 'fast' }, ['b'])).toEqual({ b: 'fast' })
  })
  it('has a board key, a default among the speeds and a rate for each', () => {
    expect(carouselAutoplayKey('x')).toBe('kanban:carousel-autoplay:x')
    expect(autoplaySpeeds).toContain(AUTOPLAY_DEFAULT)
    for (const speed of autoplaySpeeds) {
      expect(carouselStepSeconds[speed]).toBeGreaterThan(0)
      expect(scrollPixelsPerSecond[speed]).toBeGreaterThan(0)
    }
    expect(scrollPixelsPerSecond.slow).toBeLessThan(scrollPixelsPerSecond.fast)
    expect(carouselStepSeconds.slow).toBeGreaterThan(carouselStepSeconds.fast)
  })
})

describe('loopScroll', () => {
  it('moves on and goes back by one loop past its end', () => {
    expect(loopScroll(10, 5, 100)).toBe(15)
    expect(loopScroll(98, 5, 100)).toBe(3)
    expect(loopScroll(100, 0, 100)).toBe(0)
    expect(loopScroll(250, 0, 100)).toBe(50)
  })
  it('runs backwards round the start into the copies', () => {
    expect(loopScroll(10, -5, 100)).toBe(5)
    expect(loopScroll(2, -5, 100)).toBe(97)
  })
  it('stays at the start without a loop', () => {
    expect(loopScroll(10, 5, 0)).toBe(0)
  })
})
