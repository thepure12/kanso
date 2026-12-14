/**
 * Whether board owners see the token usage of a column's cards in its header
 * (board view and column page). A personal choice for all boards, on unless
 * localStorage `kanban:column-tokens` is `0`; shown on the server and during
 * hydration, `loadColumnTokens()` reads the stored choice after mount.
 */
const storeKey = 'kanban:column-tokens'

export const useColumnTokens = () => useState<boolean>('column-tokens', () => true)

export function loadColumnTokens() {
  const state = useColumnTokens()
  try {
    state.value = localStorage.getItem(storeKey) !== '0'
  }
  catch { /* storage unavailable */ }
}

export function setColumnTokens(on: boolean) {
  useColumnTokens().value = on
  try {
    if (on) localStorage.removeItem(storeKey)
    else localStorage.setItem(storeKey, '0')
  }
  catch { /* storage unavailable */ }
}
