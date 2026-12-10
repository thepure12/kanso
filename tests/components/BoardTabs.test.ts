import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import BoardTabs from '~/components/BoardTabs.vue'
import type { BoardTab, BoardTabGroup } from '~/utils/boardTabs'

const m = vi.hoisted(() => ({
  tabs: null as unknown as { value: BoardTab[] },
  groups: null as unknown as { value: BoardTabGroup[] },
  updateGroup: vi.fn(),
  forget: vi.fn(),
}))

mockNuxtImport('useBoardTabs', () => () => ({
  tabs: m.tabs,
  groups: m.groups,
  forget: m.forget,
  canReopen: { value: false },
  reopen: vi.fn(),
  forgetGroup: vi.fn(),
  move: vi.fn(),
  drop: vi.fn(),
  group: vi.fn(),
  ungroupTab: vi.fn(),
  ungroup: vi.fn(),
  updateGroup: m.updateGroup,
}))

function setup(collapsed: boolean) {
  m.tabs = ref<BoardTab[]>([
    { id: 'a', name: 'Alpha' },
    { id: 'b', name: 'Beta', groupId: 'g' },
    { id: 'c', name: 'Gamma', groupId: 'g' },
  ])
  m.groups = ref<BoardTabGroup[]>([{ id: 'g', name: 'Work', color: 'blue', ...(collapsed ? { collapsed: true } : {}) }])
  m.updateGroup.mockClear()
}

describe('BoardTabs groups', () => {
  it('shows a chip before the group and collapses it on click', async () => {
    setup(false)
    const w = await mountSuspended(BoardTabs, { props: { activeId: 'a' } })
    const chip = w.find('button[aria-expanded]')
    expect(chip.text()).toBe('Work')
    expect(chip.attributes('aria-expanded')).toBe('true')
    expect(w.findAll('[data-tab-id]').map(l => l.text())).toEqual(['Alpha', 'In group Work:Beta', 'In group Work:Gamma'])
    await chip.trigger('click')
    expect(m.updateGroup).toHaveBeenCalledWith('g', { collapsed: true })
  })

  it('hides a collapsed group\'s tabs but keeps the current one', async () => {
    setup(true)
    const w = await mountSuspended(BoardTabs, { props: { activeId: 'c' } })
    expect(w.find('button[aria-expanded]').attributes('aria-expanded')).toBe('false')
    expect(w.findAll('[data-tab-id]').map(l => l.attributes('data-tab-id'))).toEqual(['a', 'c'])
    expect(w.findAll('li').map(li => li.classes('hidden'))).toEqual([false, false, false])
    const w2 = await mountSuspended(BoardTabs, { props: { activeId: 'a' } })
    expect(w2.findAll('[data-tab-id]').map(l => l.attributes('data-tab-id'))).toEqual(['a'])
    // The first tab's item still carries the chip; the other is hidden.
    expect(w2.findAll('li').map(li => li.classes('hidden'))).toEqual([false, false, true])
  })

  it('closes a tab so it can be reopened', async () => {
    setup(false)
    m.forget.mockClear()
    const w = await mountSuspended(BoardTabs, { props: { activeId: 'a' } })
    await w.find('button[aria-label="Close Beta"]').trigger('click')
    expect(m.forget).toHaveBeenCalledWith('b', { reopenable: true })
  })
})
