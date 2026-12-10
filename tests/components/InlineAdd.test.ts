import { mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import InlineAdd from '~/components/InlineAdd.vue'

describe('InlineAdd', () => {
  it('uses a wrapping textarea, adds on Enter and turns line breaks into spaces', async () => {
    const w = await mountSuspended(InlineAdd, { props: { label: 'Add card', placeholder: 'Title' } })
    await w.find('button').trigger('click')
    const area = w.find('textarea')
    expect(area.exists()).toBe(true)
    await area.setValue('A long\ntitle')
    expect((area.element as HTMLTextAreaElement).value).toBe('A long title')
    await area.trigger('keydown', { key: 'Enter' })
    expect(w.emitted('add')).toEqual([['A long title', false]])
    expect((area.element as HTMLTextAreaElement).value).toBe('')
  })
})

describe('InlineAdd rows', () => {
  it('grows with the title up to six rows, measuring once per key, and shrinks when cut', async () => {
    const w = await mountSuspended(InlineAdd, { props: { label: 'Add card', placeholder: 'Title' } })
    await w.find('button').trigger('click')
    const el = w.find('textarea')
    const area = el.element as HTMLTextAreaElement
    const computed = window.getComputedStyle
    vi.spyOn(window, 'getComputedStyle').mockImplementation(e => e === area ? { lineHeight: '20px', paddingTop: '0px', paddingBottom: '0px' } as CSSStyleDeclaration : computed(e))
    // No layout in happy-dom: one 20px line per 10 characters, the box as tall as its rows.
    let reads = 0
    Object.defineProperty(area, 'scrollHeight', { get: () => { reads++; return Math.max(1, Math.ceil(area.value.length / 10)) * 20 } })
    Object.defineProperty(area, 'clientHeight', { get: () => Number(area.rows) * 20 })
    // Count every rows change: UTextarea's autoresize set them twice per keystroke.
    let rowWrites = 0
    const rowsDescriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'rows')!
    Object.defineProperty(area, 'rows', {
      get: () => rowsDescriptor.get!.call(area),
      set: (v: number) => { rowWrites++; rowsDescriptor.set!.call(area, v) },
    })

    const type = async (text: string) => {
      await el.setValue(text)
      await nextTick()
    }
    reads = 0
    await type('short')
    expect(Number(area.rows)).toBe(1)
    expect(rowWrites).toBe(0)
    expect(reads).toBe(1)

    await type('x'.repeat(35))
    expect(Number(area.rows)).toBe(4)
    rowWrites = 0
    await type('x'.repeat(36))
    expect(Number(area.rows)).toBe(4)
    expect(rowWrites).toBe(0)

    await type('x'.repeat(200))
    expect(Number(area.rows)).toBe(6)

    await type('x'.repeat(12))
    expect(Number(area.rows)).toBe(2)
    vi.restoreAllMocks()
  })
})
