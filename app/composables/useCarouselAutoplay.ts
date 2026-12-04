import type { Ref } from 'vue'
import type { AutoplaySpeed } from '~/utils/carouselColumns'

/**
 * Auto-playing columns (`app/utils/carouselColumns.ts`): speed per column. Carousels step
 * through their cards, other columns scroll in an endless loop. Personal, per board,
 * localStorage `kanban:carousel-autoplay:<boardId>`; loads after mount.
 */
export function useCarouselAutoplay(boardId: string, columnIds: Ref<string[]>) {
  const key = carouselAutoplayKey(boardId)
  const autoplay = ref<Record<string, AutoplaySpeed>>({})

  onMounted(() => {
    try {
      autoplay.value = parseCarouselAutoplay(localStorage.getItem(key))
    }
    catch { /* storage unavailable */ }
  })

  function save() {
    try {
      const pruned = pruneCarouselAutoplay(autoplay.value, columnIds.value)
      if (Object.keys(pruned).length) localStorage.setItem(key, JSON.stringify(pruned))
      else localStorage.removeItem(key)
    }
    catch { /* storage unavailable */ }
  }

  /** The column's speed, or null when it does not play by itself. */
  const speedOf = (columnId: string): AutoplaySpeed | null => autoplay.value[columnId] ?? null

  /** Turns auto-play on at the given speed, or off with null. */
  function setAutoplay(columnId: string, speed: AutoplaySpeed | null) {
    const next = { ...autoplay.value }
    if (speed) next[columnId] = speed
    else delete next[columnId]
    autoplay.value = next
    save()
  }

  return { autoplay, speedOf, setAutoplay }
}
