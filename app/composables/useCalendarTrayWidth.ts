/**
 * Width of the calendar view's "No date" tray on wide screens, resized by dragging
 * its left edge (arrow keys on the focused handle, double-click or Home resets).
 * Personal, one width for every board and custom view, kept in localStorage
 * `kanban:calendar-tray-width`; the default renders on the server, the stored one loads after mount.
 */
export function useCalendarTrayWidth() {
  const width = ref(CALENDAR_TRAY_DEFAULT)
  const resizing = ref(false)

  onMounted(() => {
    try {
      width.value = parseCalendarTrayWidth(localStorage.getItem(CALENDAR_TRAY_KEY))
    }
    catch { /* storage unavailable */ }
  })

  function save() {
    try {
      if (width.value === CALENDAR_TRAY_DEFAULT) localStorage.removeItem(CALENDAR_TRAY_KEY)
      else localStorage.setItem(CALENDAR_TRAY_KEY, String(width.value))
    }
    catch { /* storage unavailable */ }
  }

  const setWidth = (px: number) => { width.value = clampCalendarTrayWidth(px) }

  /** Pointer drag on the handle (the tray's left edge, so moving left widens it); saves on release. */
  function startResize(e: PointerEvent) {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const handle = e.currentTarget as HTMLElement
    const startX = e.clientX
    // Start from the drawn width: the tray may be narrower than the stored one on a small window.
    const startWidth = handle.parentElement?.getBoundingClientRect().width || width.value
    resizing.value = true
    handle.setPointerCapture?.(e.pointerId)
    const prevCursor = document.body.style.cursor
    document.body.style.cursor = 'col-resize'

    const onMove = (ev: PointerEvent) => setWidth(startWidth - (ev.clientX - startX))
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', onUp)
      handle.removeEventListener('pointercancel', onUp)
      document.body.style.cursor = prevCursor
      resizing.value = false
      save()
    }
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', onUp)
    handle.addEventListener('pointercancel', onUp)
  }

  /** Arrow keys on the focused handle (left widens, as the handle moves left); Home resets. */
  function onResizeKey(e: KeyboardEvent) {
    const step = e.shiftKey ? CALENDAR_TRAY_STEP * 4 : CALENDAR_TRAY_STEP
    if (e.key === 'ArrowLeft') setWidth(width.value + step)
    else if (e.key === 'ArrowRight') setWidth(width.value - step)
    else if (e.key === 'Home') width.value = CALENDAR_TRAY_DEFAULT
    else return
    e.preventDefault()
    save()
  }

  function resetWidth() {
    width.value = CALENDAR_TRAY_DEFAULT
    save()
  }

  return { width, resizing, startResize, onResizeKey, resetWidth }
}
