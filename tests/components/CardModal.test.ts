import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import CardModal from '~/components/CardModal.vue'
import type { Card, CardDetail, Column, Tag } from '#shared/types/board'

const detail: CardDetail = {
  checklists: [], matrixThread: null, comments: [], attachments: [], activity: [], timeEntries: [], timeTotal: 0, tokenUsage: [],
  watchers: [], watching: false, links: [], fields: {}, reminders: [],
}
registerEndpoint('/api/cards/c1', () => detail)

const columns: Column[] = [
  { id: 'col1', title: 'To do' } as Column,
  { id: 'col2', title: 'Doing' } as Column,
]
const card = (patch: Partial<Card> = {}): Card => ({
  id: 'c1', columnId: 'col1', title: 'Fix login', description: '', position: 1024, assigneeIds: [], tagIds: [],
  startDate: null, dueDate: null, priority: null, estimate: null, coverAttachmentId: null,
  checklist: { done: 0, total: 0 }, commentCount: 0, attachmentCount: 0, timeMinutes: 0, watching: false,
  blockerIds: [], fields: {}, stickers: [], createdBy: null, createdByName: null,
  createdAt: '2026-11-24T12:00:00Z', completedAt: null, ...patch,
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('CardModal', () => {
  it('keeps a description draft when someone else moves the card', async () => {
    const w = await mountSuspended(CardModal, {
      props: {
        open: true, card: card(), members: [], tags: [], fields: [], cards: [card()], columns,
        canEdit: true, isOwner: false, createTag: async () => undefined, remoteVersion: 0,
      },
    })
    await flushPromises()
    const textarea = () => document.body.querySelector<HTMLTextAreaElement>('textarea[placeholder="Add more detail (Markdown)"]')!
    const input = textarea()
    input.value = 'Half-written description'
    input.dispatchEvent(new Event('input'))
    await flushPromises()

    // A board reload after a remote move hands the dialog a new object for the same card.
    const moved = card({ columnId: 'col2', position: 2048 })
    await w.setProps({ card: moved, cards: [moved], remoteVersion: 1 })
    await flushPromises()

    expect(textarea().value).toBe('Half-written description')
  })

  it('shows the other card\'s description when it switches cards', async () => {
    const other = card({ id: 'c2', description: 'Other text' })
    registerEndpoint('/api/cards/c2', () => detail)
    const w = await mountSuspended(CardModal, {
      props: {
        open: true, card: card(), members: [], tags: [], fields: [], cards: [card(), other], columns,
        canEdit: true, isOwner: false, createTag: async () => undefined, remoteVersion: 0,
      },
    })
    await flushPromises()
    await w.setProps({ card: other })
    await flushPromises()
    expect(document.body.textContent).toContain('Other text')
  })

  it('toggles complete with Ctrl/Cmd+Shift+Enter while typing, and saves nothing', async () => {
    const props = {
      open: true, card: card(), members: [], tags: [], fields: [], cards: [card()], columns,
      isOwner: false, createTag: async () => undefined, remoteVersion: 0,
    }
    const w = await mountSuspended(CardModal, { props: { ...props, canEdit: true } })
    await flushPromises()
    const title = document.body.querySelector<HTMLTextAreaElement>('textarea')!
    title.focus()
    const press = () => title.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', code: 'Enter', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true,
    }))
    press()
    await flushPromises()
    expect(w.emitted('complete')).toEqual([[true]])
    expect(w.emitted('save')).toBeUndefined()

    await w.setProps({ card: card({ completedAt: '2026-12-02T10:00:00Z' }) })
    press()
    await flushPromises()
    expect(w.emitted('complete')).toEqual([[true], [false]])

    await w.setProps({ canEdit: false })
    press()
    await flushPromises()
    expect(w.emitted('complete')).toHaveLength(2)
  })

  it('saves tags at once, keeping the rest of the draft unsaved', async () => {
    const tags: Tag[] = [{ id: 't1', name: 'Bug', color: '#ef4444' }, { id: 't2', name: 'UI', color: '#3b82f6' }]
    const created: Tag = { id: 't3', name: 'New', color: '#22c55e' }
    const w = await mountSuspended(CardModal, {
      props: {
        open: true, card: card({ tagIds: ['t1'] }), members: [], tags, fields: [], cards: [card()], columns,
        canEdit: true, isOwner: false, createTag: async () => created, remoteVersion: 0,
      },
    })
    await flushPromises()
    const title = document.body.querySelector<HTMLTextAreaElement>('textarea')!
    title.value = 'Unsaved title'
    title.dispatchEvent(new Event('input'))
    await flushPromises()

    const select = w.findAllComponents({ name: 'USelectMenu' }).find(c => JSON.stringify(c.props('items')) === JSON.stringify(tags))!
    select.vm.$emit('update:modelValue', ['t1', 't2'])
    await flushPromises()
    expect(w.emitted('save')).toEqual([[{ tagIds: ['t1', 't2'] }]])

    // The parent applies it; the title draft is still there.
    await w.setProps({ card: card({ tagIds: ['t1', 't2'] }) })
    await flushPromises()
    expect(document.body.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Unsaved title')

    // A tag created from the select is added and saved too.
    select.vm.$emit('create', 'New')
    await flushPromises()
    document.body.querySelector<HTMLFormElement>('form[aria-label="New card tag"]')!.requestSubmit()
    await flushPromises()
    expect(w.emitted('save')).toEqual([[{ tagIds: ['t1', 't2'] }], [{ tagIds: ['t1', 't2', 't3'] }]])
  })

  it('saves no tags for people who cannot edit', async () => {
    const tags: Tag[] = [{ id: 't1', name: 'Bug', color: '#ef4444' }]
    const w = await mountSuspended(CardModal, {
      props: {
        open: true, card: card(), members: [], tags, fields: [], cards: [card()], columns,
        canEdit: false, isOwner: false, createTag: async () => undefined, remoteVersion: 0,
      },
    })
    await flushPromises()
    w.findAllComponents({ name: 'USelectMenu' }).find(c => JSON.stringify(c.props('items')) === JSON.stringify(tags))!.vm.$emit('update:modelValue', ['t1'])
    await flushPromises()
    expect(w.emitted('save')).toBeUndefined()
  })
})
