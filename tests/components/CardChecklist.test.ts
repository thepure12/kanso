import { mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it } from 'vitest'
import CardChecklist from '~/components/CardChecklist.vue'
import type { Checklist, ChecklistItem, Member } from '#shared/types/board'
import type { CardDetailApi } from '~/composables/useCardDetail'

const members: Member[] = [
  { userId: 'u1', name: 'Bea', avatarUrl: null, role: 'editor', boardRole: 'editor', teamRole: null } as Member,
]
const items: ChecklistItem[] = [
  { id: 'a', checklistId: 'l', text: 'Assigned', done: false, position: 1, assigneeId: 'u1', dueDate: '2025-01-05' },
  { id: 'b', checklistId: 'l', text: 'Plain', done: false, position: 2, assigneeId: null, dueDate: null },
]
const list: Checklist = { id: 'l', name: 'Checklist', position: 1, items }
const cd = { detail: ref(null), cardId: ref('c') } as unknown as CardDetailApi

describe('CardChecklist', () => {
  it('shows assignees and due dates read-only', async () => {
    const w = await mountSuspended(CardChecklist, { props: { list, group: 'g', canEdit: false, cd, members } })
    expect(w.text()).toContain('Jan 5, 2025')
    expect(w.find('button[aria-label="Assign item"]').exists()).toBe(false)
    expect(w.find('button[aria-label="Assigned to Bea"]').exists()).toBe(false)
  })

  it('offers date and assignee buttons to editors, not on templates', async () => {
    const w = await mountSuspended(CardChecklist, { props: { list, group: 'g', canEdit: true, cd, members } })
    expect(w.find('button[aria-label="Assigned to Bea"]').exists()).toBe(true)
    expect(w.find('button[aria-label="Assign item"]').exists()).toBe(true)
    expect(w.find('button[aria-label="Set due date"]').exists()).toBe(true)
    expect(w.find('button[aria-label="Due Jan 5, 2025"]').exists()).toBe(true)

    const tpl = await mountSuspended(CardChecklist, { props: { list, group: 'g', canEdit: true, cd, members, template: true } })
    expect(tpl.find('button[aria-label="Assign item"]').exists()).toBe(false)
    expect(tpl.find('button[aria-label="Set due date"]').exists()).toBe(false)
  })
})

describe('CardChecklist item text', () => {
  const long = 'this takes a VERY long time to load and if it can be sped up that would be great for everyone'
  const longList: Checklist = { ...list, items: [{ ...items[1]!, text: long }] }

  it('edits item text in a textarea, so long items wrap', async () => {
    const w = await mountSuspended(CardChecklist, { props: { list: longList, group: 'g', canEdit: true, cd, members } })
    const field = w.find(`textarea[aria-label="Checklist item ${long}"]`)
    expect(field.exists()).toBe(true)
    expect((field.element as HTMLTextAreaElement).value).toBe(long)
    expect(w.find('input[aria-label^="Checklist item"]').exists()).toBe(false)
  })

  it('wraps long words read-only', async () => {
    const w = await mountSuspended(CardChecklist, { props: { list: longList, group: 'g', canEdit: false, cd, members } })
    const text = w.findAll('span').find(s => s.text() === long)
    expect(text?.classes()).toContain('wrap-break-word')
  })
})
