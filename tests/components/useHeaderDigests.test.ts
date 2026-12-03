import { mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'

describe('useHeaderDigests', () => {
  it('is shown by default and hides through a cookie', async () => {
    let state: ReturnType<typeof useHeaderDigests> | undefined
    const Probe = defineComponent({
      setup() {
        state = useHeaderDigests()
        return () => h('span', state!.shown.value ? 'shown' : 'hidden')
      },
    })
    const wrapper = await mountSuspended(Probe)
    expect(wrapper.text()).toBe('shown')

    state!.setShown(false)
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toBe('hidden')
    expect(document.cookie).toContain('kanso-header-digests=off')

    state!.setShown(true)
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toBe('shown')
    // Cleared (happy-dom keeps the expired name with an empty value).
    expect(document.cookie).not.toContain('kanso-header-digests=off')
  })
})
