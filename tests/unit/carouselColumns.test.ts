import { describe, expect, it } from 'vitest'
import { AUTOPLAY_DEFAULT, AUTOPLAY_MAX, AUTOPLAY_MIN, carouselAutoplayKey, carouselColumnsKey, carouselIndex, carouselStep, carouselStepSeconds, loopScroll, parseCarouselAutoplay, pruneCarouselAutoplay, scrollPixelsPerSecond, serializeCarouselAutoplay } from '../../app/utils/carouselColumns'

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
    expect(parseCarouselAutoplay('{"a":1,"b":10,"c":0,"d":11,"e":2.5,"f":"warp","g":null}')).toEqual({ a: { speed: 1, reverse: false }, b: { speed: 10, reverse: false } })
  })
  it('reads the old named speeds as levels', () => {
    expect(parseCarouselAutoplay('{"a":"slow","b":"normal","c":"fast"}')).toEqual({ a: { speed: 3, reverse: false }, b: { speed: 5, reverse: false }, c: { speed: 7, reverse: false } })
    expect(parseCarouselAutoplay('{"a":{"speed":"slow","reverse":true}}')).toEqual({ a: { speed: 3, reverse: true } })
  })
  it('reads and writes the direction, keeping the bare speed for forward columns', () => {
    const autoplay = { a: { speed: 2, reverse: true }, b: { speed: 8, reverse: false } }
    const raw = serializeCarouselAutoplay(autoplay)
    expect(JSON.parse(raw)).toEqual({ a: { speed: 2, reverse: true }, b: 8 })
    expect(parseCarouselAutoplay(raw)).toEqual(autoplay)
    expect(parseCarouselAutoplay('{"a":{"speed":"warp","reverse":true},"b":{"speed":4,"reverse":"yes"}}')).toEqual({ b: { speed: 4, reverse: false } })
  })
  it('prunes gone columns', () => {
    expect(pruneCarouselAutoplay({ a: 2, b: 8 }, ['b'])).toEqual({ b: 8 })
  })
  it('has a board key, a default among the speeds and a rate for each', () => {
    expect(carouselAutoplayKey('x')).toBe('kanban:carousel-autoplay:x')
    expect(AUTOPLAY_DEFAULT).toBeGreaterThanOrEqual(AUTOPLAY_MIN)
    expect(AUTOPLAY_DEFAULT).toBeLessThanOrEqual(AUTOPLAY_MAX)
    // The default and the old named speeds keep their rates.
    expect(carouselStepSeconds(5)).toBe(5)
    expect(scrollPixelsPerSecond(5)).toBe(40)
    expect(scrollPixelsPerSecond(3)).toBe(20)
    expect(scrollPixelsPerSecond(7)).toBe(80)
    expect(carouselStepSeconds(3)).toBe(8)
    expect(carouselStepSeconds(7)).toBeCloseTo(3.1)
    for (let speed = AUTOPLAY_MIN; speed < AUTOPLAY_MAX; speed++) {
      expect(scrollPixelsPerSecond(speed)).toBeLessThan(scrollPixelsPerSecond(speed + 1))
      expect(carouselStepSeconds(speed)).toBeGreaterThan(carouselStepSeconds(speed + 1))
      expect(carouselStepSeconds(speed + 1)).toBeGreaterThan(0)
    }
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
