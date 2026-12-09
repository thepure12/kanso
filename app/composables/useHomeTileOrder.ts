import { type HomeTileOrders, homeTileStep, homeTilesKey, moveHomeTile, orderHomeTiles, parseHomeTiles, pruneHomeTiles, serializeHomeTiles } from '~/utils/homeTiles'

/**
 * The order of the tiles in each home page section (see `app/utils/homeTiles.ts`).
 * Server order during SSR; storage is read after mount.
 */
export function useHomeTileOrder() {
  const { user } = useUserSession()
  const orders = ref<HomeTileOrders>({})

  onMounted(() => {
    const userId = user.value?.id
    if (!userId) return
    try { orders.value = parseHomeTiles(localStorage.getItem(homeTilesKey), userId) }
    catch { /* storage unavailable */ }
  })

  function store(next: HomeTileOrders) {
    orders.value = next
    const userId = user.value?.id
    if (!userId) return
    try {
      if (Object.keys(next).length) localStorage.setItem(homeTilesKey, serializeHomeTiles(next, userId))
      else localStorage.removeItem(homeTilesKey)
    }
    catch { /* storage unavailable */ }
  }

  return {
    /** `items` in the section's order. */
    ordered: <T extends { id: string }>(section: string, items: T[]) => orderHomeTiles(items, orders.value[section]),
    /** Whether any of `sections` has its own order. */
    customized: (...sections: string[]) => sections.some(s => !!orders.value[s]),
    /** Keeps `ids` (every tile of the section, in the new order). */
    save: (section: string, ids: string[]) => store({ ...orders.value, [section]: ids }),
    /** Back to the default order (by name) for `sections`. */
    reset: (...sections: string[]) => store(Object.fromEntries(Object.entries(orders.value).filter(([key]) => !sections.includes(key)))),
    /** Forgets the sections of teams the user left. */
    prune: (teamIds: string[]) => {
      const next = pruneHomeTiles(orders.value, teamIds)
      if (Object.keys(next).length !== Object.keys(orders.value).length) store(next)
    },
  }
}

/** Moves a tile for `homeTileStep(e)` and keeps focus on it (moving the node can drop focus). */
export function onHomeTileKey(e: KeyboardEvent, ids: string[], id: string, reorder: (ids: string[]) => void) {
  const step = homeTileStep(e)
  if (!step) return
  e.preventDefault()
  const next = moveHomeTile(ids, id, step)
  if (next === ids) return
  const grid = (e.currentTarget as HTMLElement | null)?.parentElement
  reorder(next)
  nextTick(() => grid?.querySelector<HTMLElement>(`[data-tile-id="${id}"]`)?.focus())
}
