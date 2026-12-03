/**
 * Whether the header shows the Digests button next to My work. A per-device
 * choice (switch on /account, Notifications tab), kept in the cookie
 * `kanso-header-digests` (`off` hides it) so the server render already knows
 * and the button never flashes. Shown by default.
 */
const cookieName = 'kanso-header-digests'
const maxAge = 400 * 24 * 60 * 60

export function useHeaderDigests() {
  const cookie = useCookie<string | null>(cookieName, { path: basePath() || '/', maxAge, sameSite: 'lax' })
  const shown = useState('header-digests', () => cookie.value !== 'off')
  function setShown(value: boolean) {
    shown.value = value
    cookie.value = value ? null : 'off'
  }
  return { shown: readonly(shown), setShown }
}
