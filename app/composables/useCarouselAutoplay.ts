import type { Ref } from 'vue'
import type { AutoplaySetting, AutoplaySpeed } from '~/utils/carouselColumns'

/**
 * Auto-playing columns (`app/utils/carouselColumns.ts`): speed and direction per column.
 * Carousels step through their cards, other columns scroll in an endless loop. Personal,
 * per board, localStorage `kanban:carousel-autoplay:<boardId>` (or `opts.key`, e.g. a custom
 * view's); loads after mount.
 */
export function useCarouselAutoplay(boardId: string, columnIds: Ref<string[]>, opts: { key?: string } = {}) {
  const key = opts.key ?? carouselAutoplayKey(boardId)
  const autoplay = ref<Record<string, AutoplaySetting>>({})

  onMounted(() => {
    try {
      autoplay.value = parseCarouselAutoplay(localStorage.getItem(key))
    }
    catch { /* storage unavailable */ }
  })

  function save() {
    try {
      const pruned = pruneCarouselAutoplay(autoplay.value, columnIds.value)
      if (Object.keys(pruned).length) localStorage.setItem(key, serializeCarouselAutoplay(pruned))
      else localStorage.removeItem(key)
    }
    catch { /* storage unavailable */ }
  }

  /** The column's speed, or null when it does not play by itself. */
  const speedOf = (columnId: string): AutoplaySpeed | null => autoplay.value[columnId]?.speed ?? null

  /** Whether the column plays backwards (up, left, or back through a carousel). */
  const reversed = (columnId: string): boolean => autoplay.value[columnId]?.reverse ?? false

  /** Turns auto-play on at the given speed (keeping the direction), or off with null. */
  function setAutoplay(columnId: string, speed: AutoplaySpeed | null) {
    const next = { ...autoplay.value }
    if (speed) next[columnId] = { speed, reverse: next[columnId]?.reverse ?? false }
    else delete next[columnId]
    autoplay.value = next
    save()
  }

  /** Sets the direction of a playing column. */
  function setReversed(columnId: string, reverse: boolean) {
    const current = autoplay.value[columnId]
    if (!current || current.reverse === reverse) return
    autoplay.value = { ...autoplay.value, [columnId]: { ...current, reverse } }
    save()
  }

  return { autoplay, speedOf, reversed, setAutoplay, setReversed }
}
