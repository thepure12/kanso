import { mountSuspended } from '@nuxt/test-utils/runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'

type Listener = (e: { matches: boolean }) => void

function fakeMatchMedia() {
  const listeners = new Set<Listener>()
  const mql = {
    matches: false,
    addEventListener: vi.fn((_: string, l: Listener) => listeners.add(l)),
    removeEventListener: vi.fn((_: string, l: Listener) => listeners.delete(l)),
  }
  const matchMedia = vi.fn(() => mql)
  vi.stubGlobal('matchMedia', matchMedia)
  return { mql, matchMedia, listeners, fire: (matches: boolean) => { for (const l of listeners) l({ matches }) } }
}

const Probe = defineComponent({
  setup() {
    const coarse = useCoarsePointer()
    return () => h('span', coarse.value ? 'coarse' : 'fine')
  },
})

afterEach(() => vi.unstubAllGlobals())

describe('useMediaMatch', () => {
  it('shares one listener per query between components and drops it with the last one', async () => {
    const media = fakeMatchMedia()
    const a = await mountSuspended(Probe)
    const b = await mountSuspended(Probe)
    expect(media.matchMedia).toHaveBeenCalledTimes(1)
    expect(media.listeners.size).toBe(1)

    media.fire(true)
    await nextTick()
    expect(a.text()).toBe('coarse')
    expect(b.text()).toBe('coarse')

    a.unmount()
    expect(media.listeners.size).toBe(1)
    b.unmount()
    expect(media.listeners.size).toBe(0)
  })
})
