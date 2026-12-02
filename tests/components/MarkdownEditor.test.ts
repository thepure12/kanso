import { mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it, vi } from 'vitest'
import MarkdownEditor from '~/components/MarkdownEditor.vue'
import type { Member } from '#shared/types/board'

const greg: Member = { userId: '4385ab65-48dd-4b89-a114-69fc47d07513', name: 'Greg Beeley', email: 'greg@example.com', avatarUrl: null, role: 'editor' } as Member

describe('MarkdownEditor', () => {
  it('replaces the typed @query with one mention token', async () => {
    let value = 'Hi '
    const w = await mountSuspended(MarkdownEditor, {
      props: { 'modelValue': value, 'members': [greg], 'onUpdate:modelValue': (v: string) => { value = v; w.setProps({ modelValue: v }) } },
    })
    const el = w.find('textarea')
    for (const text of ['Hi @', 'Hi @G', 'Hi @Gr']) {
      ;(el.element as HTMLTextAreaElement).value = text
      ;(el.element as HTMLTextAreaElement).setSelectionRange(text.length, text.length)
      await el.trigger('input')
    }
    await w.find('[role="option"]').trigger('mousedown')
    expect(value).toBe(`Hi @[Greg Beeley](user:${greg.userId}) `)
    const area = el.element as HTMLTextAreaElement
    expect(area.value).toBe('Hi @Greg Beeley ')
    expect(w.find('mark.mention-mark').text()).toBe('@Greg Beeley')

    // Typing on keeps the token; Backspace at the mention's end deletes all of it.
    area.value = 'Hi @Greg Beeley ok'
    area.setSelectionRange(18, 18)
    await el.trigger('input')
    expect(value).toBe(`Hi @[Greg Beeley](user:${greg.userId}) ok`)
    area.setSelectionRange(15, 15)
    await el.trigger('keydown', { key: 'Backspace' })
    expect([area.selectionStart, area.selectionEnd]).toEqual([3, 15])
  })

  it('shows stored tokens as @Name and suggests nothing right after one', async () => {
    const short = { ...greg, name: 'Greg' }
    let value = `Ask @[Greg](user:${greg.userId})`
    const w = await mountSuspended(MarkdownEditor, {
      props: { 'modelValue': value, 'members': [short], 'onUpdate:modelValue': (v: string) => { value = v } },
    })
    const el = w.find('textarea')
    const area = el.element as HTMLTextAreaElement
    expect(area.value).toBe('Ask @Greg')
    area.setSelectionRange(9, 9)
    await el.trigger('click')
    expect(w.find('[role="option"]').exists()).toBe(false)
    expect(value).toBe(`Ask @[Greg](user:${greg.userId})`)
  })

  it('opens on Preview with previewWhenFilled unless the text is empty', async () => {
    const filled = await mountSuspended(MarkdownEditor, { props: { modelValue: 'Some **text**', previewWhenFilled: true } })
    expect(filled.find('textarea').exists()).toBe(false)
    expect(filled.html()).toContain('<strong>text</strong>')
    const empty = await mountSuspended(MarkdownEditor, { props: { modelValue: '  ', previewWhenFilled: true } })
    expect(empty.find('textarea').exists()).toBe(true)
    const plain = await mountSuspended(MarkdownEditor, { props: { modelValue: 'Some text' } })
    expect(plain.find('textarea').exists()).toBe(true)
  })

  it('grows with its text, measuring only when it no longer fits, and shrinks when cut', async () => {
    let value = ''
    const w = await mountSuspended(MarkdownEditor, {
      props: { 'modelValue': value, 'rows': 3, 'onUpdate:modelValue': (v: string) => { value = v; w.setProps({ modelValue: v }) } },
    })
    const el = w.find('textarea')
    const area = el.element as HTMLTextAreaElement
    const computed = window.getComputedStyle
    vi.spyOn(window, 'getComputedStyle').mockImplementation(e => e === area ? { lineHeight: '20px', paddingTop: '0px', paddingBottom: '0px' } as CSSStyleDeclaration : computed(e))
    // No layout in happy-dom: one 20px line per 10 characters, the box as tall as its rows.
    let reads = 0
    Object.defineProperty(area, 'scrollHeight', { get: () => { reads++; return Math.max(1, Math.ceil(area.value.length / 10)) * 20 } })
    Object.defineProperty(area, 'clientHeight', { get: () => Number(area.rows) * 20 })
    expect(Number(area.rows)).toBe(3)

    const type = async (text: string) => {
      area.value = text
      await el.trigger('input')
    }
    await type('short')
    expect(Number(area.rows)).toBe(3)
    await type('x'.repeat(55))
    expect(Number(area.rows)).toBe(6)
    reads = 0
    await type('x'.repeat(56))
    expect(Number(area.rows)).toBe(6)
    expect(reads).toBe(1)
    await type('x'.repeat(12))
    expect(Number(area.rows)).toBe(3)
    expect(value).toBe('x'.repeat(12))
    vi.restoreAllMocks()
  })
})
