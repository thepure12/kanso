import { mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it } from 'vitest'
import LookPicker from '~/components/LookPicker.vue'
import { uiStyles } from '#shared/uiStyle'

describe('LookPicker', () => {
  it('shows a styled preview per look and emits the picked one', async () => {
    const w = await mountSuspended(LookPicker, { props: { modelValue: 'depth' } })
    const radios = w.findAll('input[type="radio"]')
    expect(radios).toHaveLength(uiStyles.length)
    // Each preview carries its own style, so main.css draws it in that look.
    expect(w.findAll('[data-ui-style]').map(e => e.attributes('data-ui-style'))).toEqual([...uiStyles])
    expect((radios[1]!.element as HTMLInputElement).checked).toBe(true)
    expect(w.text()).toContain('Soft')
    expect(w.text()).toContain('Glass')
    expect(w.text()).toContain('Retro')

    await radios[2]!.setValue(true)
    expect(w.emitted('update:modelValue')).toEqual([['raised']])
  })
})

describe('LookMockBoard', () => {
  it('draws a mock board in the given look', async () => {
    const LookMockBoard = (await import('~/components/LookMockBoard.vue')).default
    const w = await mountSuspended(LookMockBoard, { props: { look: 'retro' } })
    expect(w.find('[data-look-mock]').attributes('data-ui-style')).toBe('retro')
    expect(w.findAll('.ui-column')).toHaveLength(3)
    expect(w.findAll('.ui-surface').length).toBeGreaterThanOrEqual(4)
    expect(w.text()).toContain('Preview: Retro')

    await w.setProps({ look: 'glass' })
    expect(w.find('[data-look-mock]').attributes('data-ui-style')).toBe('glass')
  })
})
