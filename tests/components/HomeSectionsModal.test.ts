import { mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it } from 'vitest'
import HomeSectionsModal from '~/components/HomeSectionsModal.vue'

const sections = [
  { key: 'starred', label: 'Starred', icon: 'i-lucide-star' },
  { key: 'team:t1', label: 'Design', icon: 'i-lucide-users' },
  { key: 'personal', label: 'Personal and shared with you', icon: 'i-lucide-kanban' },
]

describe('HomeSectionsModal', () => {
  it('lists the sections and moves one with the arrow buttons', async () => {
    const w = await mountSuspended(HomeSectionsModal, { props: { open: true, sections, customized: false }, attachTo: document.body })
    const rows = [...document.querySelectorAll('[data-section]')].map(r => r.getAttribute('data-section'))
    expect(rows).toEqual(['starred', 'team:t1', 'personal'])
    const up = document.querySelector<HTMLButtonElement>('button[aria-label="Move Design up"]')!
    up.click()
    expect(w.emitted('move')).toEqual([['team:t1', -1]])
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="Move Starred up"]')!.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="Move Personal and shared with you down"]')!.disabled).toBe(true)
    const reset = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Default order'))!
    expect(reset.disabled).toBe(true)
    w.unmount()
  })
})
