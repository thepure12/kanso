/**
 * Whether the calendar view shows card titles in full (wrapped over several lines)
 * instead of cut to one line. A personal choice for all boards and custom views,
 * kept in localStorage `kanban:calendar-full-titles` (`1`); one line on the server
 * and until `loadCalendarFullTitles()` runs after mount.
 */
const storeKey = 'kanban:calendar-full-titles'

export const useCalendarFullTitles = () => useState<boolean>('calendar-full-titles', () => false)

export function loadCalendarFullTitles() {
  const state = useCalendarFullTitles()
  try {
    state.value = localStorage.getItem(storeKey) === '1'
  }
  catch { /* storage unavailable */ }
}

export function setCalendarFullTitles(full: boolean) {
  useCalendarFullTitles().value = full
  try {
    if (full) localStorage.setItem(storeKey, '1')
    else localStorage.removeItem(storeKey)
  }
  catch { /* storage unavailable */ }
}
