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

/** The spot `step` cards away from the current one, or null at either end. */
export function carouselStep(ids: readonly string[], spot: CarouselSpot | undefined, step: number): CarouselSpot | null {
  const current = carouselIndex(ids, spot)
  const next = current + step
  if (current < 0 || next < 0 || next >= ids.length) return null
  return { id: ids[next]!, index: next }
}
