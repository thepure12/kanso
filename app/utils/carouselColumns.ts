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

export const autoplaySpeeds = ['slow', 'normal', 'fast'] as const
export type AutoplaySpeed = typeof autoplaySpeeds[number]
export const AUTOPLAY_DEFAULT: AutoplaySpeed = 'normal'

/** Seconds between cards of an auto-playing carousel. */
export const carouselStepSeconds: Record<AutoplaySpeed, number> = { slow: 8, normal: 5, fast: 3 }
/** Pixels per second an auto-playing column scrolls. */
export const scrollPixelsPerSecond: Record<AutoplaySpeed, number> = { slow: 20, normal: 40, fast: 80 }

/**
 * Auto-play of one column: its speed, and `reverse` to run the other way (a carousel steps
 * back through its cards, a scrolling column scrolls up, or left when columns are rows).
 */
export interface AutoplaySetting {
  speed: AutoplaySpeed
  reverse: boolean
}

const isSpeed = (value: unknown): value is AutoplaySpeed => (autoplaySpeeds as readonly unknown[]).includes(value)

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
      if (isSpeed(value)) out[id] = { speed: value, reverse: false }
      else if (value && typeof value === 'object' && isSpeed((value as { speed?: unknown }).speed)) {
        out[id] = { speed: (value as { speed: AutoplaySpeed }).speed, reverse: (value as { reverse?: unknown }).reverse === true }
      }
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
