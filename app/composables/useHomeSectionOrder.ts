import { homeSectionsKey, orderHomeSections, parseHomeSections, serializeHomeSections } from '~/utils/homeSections'

/**
 * The home page's section order (see `app/utils/homeSections.ts`) for the
 * known sections `known`. Default order during SSR; storage is read after mount.
 */
export function useHomeSectionOrder(known: Ref<string[]>) {
  const { user } = useUserSession()
  const saved = ref<string[]>([])
  const order = computed(() => orderHomeSections(known.value, saved.value))

  onMounted(() => {
    const userId = user.value?.id
    if (!userId) return
    try { saved.value = parseHomeSections(localStorage.getItem(homeSectionsKey), userId) }
    catch { /* storage unavailable */ }
  })

  function save(next: string[] | null) {
    saved.value = next ?? []
    const userId = user.value?.id
    if (!userId) return
    try {
      if (next) localStorage.setItem(homeSectionsKey, serializeHomeSections(next, userId))
      else localStorage.removeItem(homeSectionsKey)
    }
    catch { /* storage unavailable */ }
  }

  return {
    order,
    /** Whether the user changed the order. */
    customized: computed(() => saved.value.length > 0),
    save: (next: string[]) => save(next),
    reset: () => save(null),
  }
}
