/**
 * How the board activity of a digest run is shown (DigestRunView): `card`
 * groups it by board and card (default), `newest` lists every entry in one
 * list, newest first. A personal choice for all digests, kept in localStorage
 * `kanban:digest-activity-order` (`newest`); grouped on the server and until
 * `loadDigestActivityOrder()` runs after mount.
 */
export type DigestActivityOrder = 'card' | 'newest'

const storeKey = 'kanban:digest-activity-order'

export const useDigestActivityOrder = () => useState<DigestActivityOrder>('digest-activity-order', () => 'card')

export function loadDigestActivityOrder() {
  const state = useDigestActivityOrder()
  try {
    state.value = localStorage.getItem(storeKey) === 'newest' ? 'newest' : 'card'
  }
  catch { /* storage unavailable */ }
}

export function setDigestActivityOrder(order: DigestActivityOrder) {
  useDigestActivityOrder().value = order
  try {
    if (order === 'newest') localStorage.setItem(storeKey, 'newest')
    else localStorage.removeItem(storeKey)
  }
  catch { /* storage unavailable */ }
}
