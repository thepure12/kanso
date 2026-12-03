import type { Ref } from 'vue'

/**
 * Resizable columns of the list view: drag the handle between two header cells,
 * arrow keys on the focused handle, double-click or Home resets that column.
 * Personal, kept in localStorage under `key` (none = not kept); loaded after mount,
 * so the server renders the automatic layout.
 */
export function useListColumnWidths(key: Ref<string | undefined>, columnIds: Ref<string[]>) {
  const widths = ref<ListColumnWidths>({})
  const resizing = ref<string | null>(null)

  function load() {
    try {
      widths.value = key.value ? parseListColumnWidths(localStorage.getItem(key.value)) : {}
    }
    catch { /* storage unavailable */ }
  }
  onMounted(load)
  watch(key, load)

  function save() {
    if (!key.value) return
    try {
      const pruned = pruneListColumnWidths(widths.value, columnIds.value)
      if (Object.keys(pruned).length) localStorage.setItem(key.value, JSON.stringify(pruned))
      else localStorage.removeItem(key.value)
    }
    catch { /* storage unavailable */ }
  }

  /** True once any width is set: the table then uses fixed widths for every column. */
  const fixed = computed(() => Object.keys(widths.value).length > 0)

  /** Freezes every shown column at its current on-screen width, so the first drag does not reflow the table. */
  function freeze(table: HTMLTableElement | null) {
    if (fixed.value || !table) return
    const next: ListColumnWidths = {}
    for (const handle of table.querySelectorAll<HTMLElement>('thead [data-list-resize]')) {
      const id = handle.dataset.listResize!
      const th = handle.closest('th')
      if (th) next[id] = clampListColumnWidth(th.getBoundingClientRect().width, id)
    }
    widths.value = next
  }

  const widthOf = (id: string) => widths.value[id] ?? defaultListColumnWidth(id)

  function setWidth(id: string, px: number) {
    widths.value = { ...widths.value, [id]: clampListColumnWidth(px, id) }
  }

  /** Pointer drag on a handle: follows the pointer until release, then saves. */
  function startResize(id: string, e: PointerEvent) {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const handle = e.currentTarget as HTMLElement
    freeze(handle.closest('table'))
    const startX = e.clientX
    const startWidth = widthOf(id)
    resizing.value = id
    handle.setPointerCapture?.(e.pointerId)
    const prevCursor = document.body.style.cursor
    document.body.style.cursor = 'col-resize'

    const onMove = (ev: PointerEvent) => setWidth(id, startWidth + ev.clientX - startX)
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', onUp)
      handle.removeEventListener('pointercancel', onUp)
      document.body.style.cursor = prevCursor
      resizing.value = null
      save()
    }
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', onUp)
    handle.addEventListener('pointercancel', onUp)
  }

  /** Arrow keys on the focused handle; Home resets. */
  function onResizeKey(id: string, e: KeyboardEvent) {
    const step = e.shiftKey ? LIST_COLUMN_STEP * 4 : LIST_COLUMN_STEP
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      freeze((e.currentTarget as HTMLElement).closest('table'))
      setWidth(id, widthOf(id) + (e.key === 'ArrowLeft' ? -step : step))
    }
    else if (e.key === 'Home') resetWidth(id)
    else return
    e.preventDefault()
    save()
  }

  /** Back to the column's default width. */
  function resetWidth(id: string) {
    if (!(id in widths.value)) return
    const { [id]: _, ...rest } = widths.value
    // The last stored width gone: back to the automatic layout.
    widths.value = rest
    save()
  }

  function resetAll() {
    widths.value = {}
    save()
  }

  return { widths, resizing, fixed, widthOf, startResize, onResizeKey, resetWidth, resetAll }
}
