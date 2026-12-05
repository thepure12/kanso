/**
 * Folded sections of the home page (digests, starred, custom views, each team,
 * personal boards). Personal, per device, kept in localStorage `kanban:home-collapsed`
 * and shared by every component on the page. Everything renders expanded on the
 * server and during hydration; the stored state loads after mount.
 */
export function useHomeSections() {
  const collapsed = useState<string[]>('home-collapsed', () => [])
  const loaded = useState('home-collapsed-loaded', () => false)

  onMounted(() => {
    if (loaded.value) return
    loaded.value = true
    try {
      collapsed.value = parseCollapsedColumns(localStorage.getItem(HOME_COLLAPSED_KEY))
    }
    catch { /* storage unavailable */ }
  })

  function save(list: string[]) {
    collapsed.value = list
    try {
      if (list.length) localStorage.setItem(HOME_COLLAPSED_KEY, JSON.stringify(list))
      else localStorage.removeItem(HOME_COLLAPSED_KEY)
    }
    catch { /* storage unavailable */ }
  }

  const isCollapsed = (key: HomeSectionKey) => collapsed.value.includes(key)

  function toggle(key: HomeSectionKey) {
    save(isCollapsed(key) ? collapsed.value.filter(k => k !== key) : [...collapsed.value, key])
  }

  /** Forgets folded sections of teams that are gone. */
  function prune(teamIds: string[]) {
    const next = pruneHomeSections(collapsed.value, teamIds)
    if (next.length !== collapsed.value.length) save(next)
  }

  return { isCollapsed, toggle, prune }
}
