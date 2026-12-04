/**
 * Carousel columns: a column of the board view that shows one card at a time with
 * previous/next buttons. Personal, per board, kept in localStorage
 * `kanban:carousel-columns:<boardId>` (same list format as collapsed columns).
 */
export const carouselColumnsKey = (boardId: string) => `kanban:carousel-columns:${boardId}`

/** The card a carousel shows: remembered by id, with its index as fallback once that card is gone. */
export interface CarouselSpot {
  id: string
  index: number
}

/**
 * Index of the shown card among `ids` (the column's shown cards in order): the remembered
 * card while it is still there, else the remembered index clamped to the list, else the first.
 * -1 when the column shows no cards.
 */
export function carouselIndex(ids: readonly string[], spot: CarouselSpot | undefined): number {
  if (!ids.length) return -1
  if (!spot) return 0
  const at = ids.indexOf(spot.id)
  if (at >= 0) return at
  return Math.min(Math.max(spot.index, 0), ids.length - 1)
}

/**
 * The spot `step` cards away from the current one, or null at either end.
 * With `wrap` it goes round (past the last card to the first and back), null only without cards.
 */
export function carouselStep(ids: readonly string[], spot: CarouselSpot | undefined, step: number, wrap = false): CarouselSpot | null {
  const current = carouselIndex(ids, spot)
  if (current < 0) return null
  let next = current + step
  if (wrap) next = ((next % ids.length) + ids.length) % ids.length
  else if (next < 0 || next >= ids.length) return null
  return { id: ids[next]!, index: next }
}

/**
 * Auto-play of a column: a carousel column steps to the next card every few seconds, any
 * other column scrolls its cards on by itself in an endless loop. Personal, per board,
 * localStorage `kanban:carousel-autoplay:<boardId>`: a map column id → speed.
 */
export const carouselAutoplayKey = (boardId: string) => `kanban:carousel-autoplay:${boardId}`

/** Auto-play speed: a level from slowest to fastest, picked with a slider in the column menu. */
export type AutoplaySpeed = number
export const AUTOPLAY_MIN = 1
export const AUTOPLAY_MAX = 10
export const AUTOPLAY_DEFAULT: AutoplaySpeed = 5
/** Levels of the three named speeds kept by earlier versions. */
const legacySpeeds: Record<string, AutoplaySpeed> = { slow: 3, normal: 5, fast: 7 }

/** Seconds between cards of an auto-playing carousel: 5 s at the default, about 1.6 times longer or shorter every two levels. */
export function carouselStepSeconds(speed: AutoplaySpeed): number {
  return Math.round(5 * 1.6 ** ((AUTOPLAY_DEFAULT - speed) / 2) * 10) / 10
}
/** Pixels per second an auto-playing column scrolls: 40 at the default, doubling every two levels. */
export function scrollPixelsPerSecond(speed: AutoplaySpeed): number {
  return 40 * 2 ** ((speed - AUTOPLAY_DEFAULT) / 2)
}

/** A stored speed as a level: whole numbers in range, or one of the old names; else null. */
export function toAutoplaySpeed(value: unknown): AutoplaySpeed | null {
  if (typeof value === 'string') return legacySpeeds[value] ?? null
  if (typeof value === 'number' && Number.isInteger(value) && value >= AUTOPLAY_MIN && value <= AUTOPLAY_MAX) return value
  return null
}

/**
 * Auto-play of one column: its speed, and `reverse` to run the other way (a carousel steps
 * back through its cards, a scrolling column scrolls up, or left when columns are rows).
 */
export interface AutoplaySetting {
  speed: AutoplaySpeed
  reverse: boolean
}

/**
 * Reads stored auto-play settings, keeping only ids with a known speed. A column is stored as
 * its speed (forward, the older format) or as `{speed, reverse: true}`.
 */
export function parseCarouselAutoplay(raw: string | null): Record<string, AutoplaySetting> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, AutoplaySetting> = {}
    for (const [id, value] of Object.entries(parsed)) {
      if (!id) continue
      const speed = value && typeof value === 'object' ? toAutoplaySpeed((value as { speed?: unknown }).speed) : toAutoplaySpeed(value)
      if (speed === null) continue
      const reverse = !!value && typeof value === 'object' && (value as { reverse?: unknown }).reverse === true
      out[id] = { speed, reverse }
    }
    return out
  }
  catch {
    return {}
  }
}

/** The stored form of auto-play settings: the bare speed unless reversed. */
export function serializeCarouselAutoplay(autoplay: Record<string, AutoplaySetting>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(autoplay)
    .map(([id, { speed, reverse }]) => [id, reverse ? { speed, reverse: true } : speed])))
}

/** Keeps only entries of columns that still exist. */
export function pruneCarouselAutoplay<T>(autoplay: Record<string, T>, columnIds: Iterable<string>): Record<string, T> {
  const keep = new Set(columnIds)
  return Object.fromEntries(Object.entries(autoplay).filter(([id]) => keep.has(id)))
}

/**
 * Next scroll offset of an endlessly scrolling list: `pos` moves on by `step` and goes back by
 * `loop` (the length of one set of cards, gap included) once past it, where the copies after
 * the real cards look the same as the start.
 */
export function loopScroll(pos: number, step: number, loop: number): number {
  if (loop <= 0) return 0
  const next = pos + step
  return ((next % loop) + loop) % loop
}

/** A custom view's own carousel columns and auto-play settings (same formats as a board's). */
export const viewCarouselColumnsKey = (viewId: string) => `kanban:custom-view:carousel-columns:${viewId}`
export const viewCarouselAutoplayKey = (viewId: string) => `kanban:custom-view:carousel-autoplay:${viewId}`
