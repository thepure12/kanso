import type { Ref } from 'vue'

/** One MediaQueryList listener per query, shared by every component using it (a board renders hundreds of cards). */
const queries = new Map<string, { mql: MediaQueryList, refs: Set<Ref<boolean>>, onChange: (e: MediaQueryListEvent) => void }>()

function subscribe(query: string, matches: Ref<boolean>) {
  let entry = queries.get(query)
  if (!entry) {
    const mql = window.matchMedia(query)
    const refs = new Set<Ref<boolean>>()
    const onChange = (e: MediaQueryListEvent) => { for (const r of refs) r.value = e.matches }
    mql.addEventListener('change', onChange)
    entry = { mql, refs, onChange }
    queries.set(query, entry)
  }
  entry.refs.add(matches)
  matches.value = entry.mql.matches
  const current = entry
  return () => {
    current.refs.delete(matches)
    if (current.refs.size) return
    current.mql.removeEventListener('change', current.onChange)
    queries.delete(query)
  }
}

/**
 * Reactive `matchMedia`. False during SSR and hydration, so markup renders for
 * desktop first; prefer Tailwind variants (`sm:`, `pointer-coarse:`) where CSS can do it.
 */
export function useMediaMatch(query: string) {
  const matches = ref(false)
  if (import.meta.client) {
    onMounted(() => {
      const unsubscribe = subscribe(query, matches)
      onBeforeUnmount(unsubscribe)
    })
  }
  return matches
}

/** Phone-sized viewport (below Tailwind `sm`). */
export const useIsMobile = () => useMediaMatch('(max-width: 639px)')

/** Touch screen as the primary pointer. */
export const useCoarsePointer = () => useMediaMatch('(pointer: coarse)')
