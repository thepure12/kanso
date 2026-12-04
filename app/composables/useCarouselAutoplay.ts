import type { Ref } from 'vue'

/**
 * Auto-playing carousel columns (`app/utils/carouselColumns.ts`): seconds between cards per
 * column. Personal, per board, localStorage `kanban:carousel-autoplay:<boardId>`; loads after mount.
 */
export function useCarouselAutoplay(boardId: string, columnIds: Ref<string[]>) {
  const key = carouselAutoplayKey(boardId)
  const autoplay = ref<Record<string, number>>({})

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

  /** Seconds between cards, or null when the column does not play by itself. */
  const secondsOf = (columnId: string): number | null => autoplay.value[columnId] ?? null

  /** Turns auto-play on with the given seconds, or off with null. */
  function setAutoplay(columnId: string, seconds: number | null) {
    const next = { ...autoplay.value }
    if (seconds) next[columnId] = seconds
    else delete next[columnId]
    autoplay.value = next
    save()
  }

  return { autoplay, secondsOf, setAutoplay }
}
