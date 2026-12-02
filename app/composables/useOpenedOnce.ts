import type { Ref } from 'vue'

/**
 * Latches `true` per key once its `open` ref has been true.
 * Use with `v-if` and `Lazy*` components so a dialog's code loads and mounts
 * only when first opened, then stays mounted (close animations still play).
 */
export function useOpenedOnce<K extends string>(sources: Record<K, Ref<boolean>>): Readonly<Record<K, boolean>> {
  const opened = reactive({}) as Record<K, boolean>
  for (const key of Object.keys(sources) as K[]) {
    opened[key] = false
    // sync: the flag flips in the same tick as `open`, so the first render already mounts the dialog open.
    watch(sources[key], (isOpen) => { if (isOpen) opened[key] = true }, { immediate: true, flush: 'sync' })
  }
  return readonly(opened) as Readonly<Record<K, boolean>>
}
