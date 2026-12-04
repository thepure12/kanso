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
 * Auto-play of carousel columns: the shown card moves on by itself every few seconds, round
 * in a loop. Personal, per board, localStorage `kanban:carousel-autoplay:<boardId>`:
 * a map column id → seconds between cards.
 */
export const carouselAutoplayKey = (boardId: string) => `kanban:carousel-autoplay:${boardId}`

/** Seconds between cards the column menu offers; the first one is the default. */
export const carouselAutoplaySeconds = [5, 3, 10, 20, 60] as const
export const CAROUSEL_AUTOPLAY_DEFAULT = carouselAutoplaySeconds[0]

/** Reads stored auto-play settings, keeping only ids with a whole number of seconds (1-3600). */
export function parseCarouselAutoplay(raw: string | null): Record<string, number> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, number> = {}
    for (const [id, seconds] of Object.entries(parsed)) {
      if (id && Number.isInteger(seconds) && (seconds as number) >= 1 && (seconds as number) <= 3600) out[id] = seconds as number
    }
    return out
  }
  catch {
    return {}
  }
}

/** Keeps only entries of columns that still exist. */
export function pruneCarouselAutoplay(autoplay: Record<string, number>, columnIds: Iterable<string>): Record<string, number> {
  const keep = new Set(columnIds)
  return Object.fromEntries(Object.entries(autoplay).filter(([id]) => keep.has(id)))
}
