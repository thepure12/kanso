import { mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it } from 'vitest'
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
})
