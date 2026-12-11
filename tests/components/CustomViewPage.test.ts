import { clearNuxtData } from '#app'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BoardDetail, Card } from '#shared/types/board'
import type { CustomView, ViewColumn } from '#shared/types/customViews'
import ViewPage from '~/pages/views/[id].vue'
import CustomViewModal from '~/components/CustomViewModal.vue'

// Mounted directly, the page gets no route params.
const route = vi.hoisted(() => ({ query: {} as Record<string, string> }))
mockNuxtImport('useRoute', () => () => ({ params: { id: 'v1' }, query: route.query, path: '/views/v1' }))
// No event stream in tests.
mockNuxtImport('useLiveEvents', () => () => ({ subscribeBoard: () => () => {} }))

const card = (id: string, columnId: string, title: string) => ({
  id, columnId, title, description: '', position: 1, startDate: null, dueDate: null, priority: null, estimate: null,
  coverAttachmentId: null, skipAutomations: false, tagIds: [], assigneeIds: [], commentCount: 0, attachmentCount: 0,
  timeMinutes: 0, watching: false, blockerIds: [], fields: {}, checklist: { done: 0, total: 0 },
}) as unknown as Card

const board = (id: string, name: string, columns: [string, string][], cards: Card[]) => ({
  id, name, role: 'editor', columns: columns.map(([cid, title], i) => ({ id: cid, title, position: i, color: null, wipLimit: null, outline: null, rules: [] })),
  cards, tags: [], fields: [], members: [], buttons: [], buttonAlign: null, assistantEnabled: false, columnGroups: [], myAccess: null, archivedAt: null,
  templates: [], recurrences: [], automations: [], rules: [], agentRules: [], scheduledActions: [], savedViews: [], assigneeGroups: [],
}) as unknown as BoardDetail

const col = (columnId: string, boardId: string, boardName: string, title: string): ViewColumn => ({ columnId, boardId, boardName, title, color: null })
const view: CustomView = { id: 'v1', name: 'My mix', columns: [col('b2c1', 'b2', 'Beta', 'Doing'), col('b1c2', 'b1', 'Alpha', 'Review')] }

let patched: unknown
// One handler per path (a second registration replaces the first): GET, and the modal's PATCH.
registerEndpoint('/api/views/v1', async (event) => {
  if (event.method === 'PATCH') {
    const { readBody } = await import('h3')
    patched = await readBody(event)
    // A column drag sends only the new order; the view comes back in it.
    const ids = (patched as { name?: string, columnIds?: string[] }).columnIds
    if (ids && !(patched as { name?: string }).name) return { ...view, columns: ids.map(c => view.columns.find(vc => vc.columnId === c)!) }
  }
  return view
})
const b1Cards = [card('c1', 'b1c1', 'Hidden one'), card('c2', 'b1c2', 'Review me')]
registerEndpoint('/api/boards/b1', () => board('b1', 'Alpha', [['b1c1', 'Todo'], ['b1c2', 'Review']], b1Cards))
let viewerOnly = false
// Appearance of Beta's column, set by the appearance test.
let b2Column: Record<string, unknown> = {}
// Column tags (column groups) of Beta, set by the column tag test.
let b2Groups: unknown[] = []
registerEndpoint('/api/boards/b2', () => {
  const b = board('b2', 'Beta', [['b2c1', 'Doing']], [card('c3', 'b2c1', 'Beta work')])
  Object.assign(b.columns[0]!, b2Column)
  b.columnGroups = b2Groups as BoardDetail['columnGroups']
  return { ...b, ...(viewerOnly ? { role: 'viewer' } : {}) }
})
let posted: unknown
registerEndpoint('/api/boards/b1/cards', async (event) => {
  const { readBody } = await import('h3')
  const body = await readBody<{ columnId: string, title: string }>(event)
  posted = body
  const created = card('c9', body.columnId, body.title)
  b1Cards.push(created)
  return created
})

let columnPatch: unknown
registerEndpoint('/api/columns/b1c2', async (event) => {
  const { readBody } = await import('h3')
  columnPatch = await readBody(event)
  return { id: 'b1c2', ...(columnPatch as object) }
})

let cardPatch: unknown
registerEndpoint('/api/cards/c2', async (event) => {
  const { readBody } = await import('h3')
  cardPatch = await readBody(event)
  const target = b1Cards.find(c => c.id === 'c2')!
  target.completedAt = (cardPatch as { completed?: boolean }).completed ? '2026-11-24T00:00:00Z' : null
  return target
})

describe('custom view page', () => {
  // Each mount loads the view and its boards again; a page still mounted would keep the async data.
  let mounted: { unmount: () => void }[] = []
  const mountPage = async () => {
    const w = await mountSuspended(ViewPage)
    mounted.push(w)
    return w
  }
  beforeEach(() => clearNuxtData())
  afterEach(() => {
    for (const w of mounted) w.unmount()
    mounted = []
  })

  it('shows the chosen columns of several boards in view order, only their cards', async () => {
    const w = await mountPage()
    const sections = w.findAll('[data-column-id]')
    expect(sections.map(s => s.attributes('data-column-id'))).toEqual(['b2c1', 'b1c2'])
    expect(sections[0]!.text()).toContain('Beta')
    expect(sections[0]!.text()).toContain('Beta work')
    expect(sections[1]!.text()).toContain('Alpha')
    expect(sections[1]!.text()).toContain('Review me')
    expect(w.text()).not.toContain('Hidden one')
    // Cards are not dragged here: no draggable cards.
    expect(w.find('[data-card-id][draggable="true"]').exists()).toBe(false)
  })

  it('keeps the boards loaded during SSR when hydrating (no refetch)', async () => {
    // As after a reload: the payload holds the server's async data and the
    // handler does not run again on the client.
    const nuxtApp = useNuxtApp()
    nuxtApp.payload.data['view-boards-v1'] = {
      b1: board('b1', 'Alpha', [['b1c1', 'Todo'], ['b1c2', 'Review']], [card('c2', 'b1c2', 'From SSR')]),
      b2: board('b2', 'Beta', [['b2c1', 'Doing']], []),
    }
    nuxtApp.isHydrating = true
    try {
      const w = await mountPage()
      expect(w.findAll('[data-column-id]').map(s => s.attributes('data-column-id'))).toEqual(['b2c1', 'b1c2'])
      expect(w.text()).toContain('From SSR')
    }
    finally { nuxtApp.isHydrating = false }
  })

  it('draws columns as on their board: header colour, outline, WIP limit and stored width', async () => {
    b2Column = { color: '#ff0000', wipLimit: 1, outline: { color: 'column', width: 3, glow: 0 } }
    localStorage.setItem('kanban:column-widths:b2', JSON.stringify({ b2c1: 400 }))
    try {
      const w = await mountPage()
      const section = w.find('[data-column-id="b2c1"]')
      expect(section.attributes('style')).toContain('width: 400px')
      // An outline replaces the default ring.
      expect(section.classes()).not.toContain('ring')
      expect(section.attributes('style')).toContain('outline-width: 3px')
      expect(section.find('header').attributes('style')).toContain('background-color')
      expect(section.find('header').text()).toContain('1/1')
      // Alpha's column keeps the defaults.
      const other = w.find('[data-column-id="b1c2"]')
      expect(other.attributes('style')).toContain('width: 288px')
      expect(other.classes()).toContain('ring')
    }
    finally {
      b2Column = {}
      localStorage.removeItem('kanban:column-widths:b2')
    }
  })

  it('shows the board name under the column title, above the rule count', async () => {
    b2Column = { rules: [{ id: 'r1', kind: 'apply_tag', tagId: null, userId: null, dueDays: null, buttonId: null }] }
    try {
      const w = await mountPage()
      const header = w.find('[data-column-id="b2c1"] header').text()
      expect(header.indexOf('Doing')).toBeLessThan(header.indexOf('Beta'))
      expect(header.indexOf('Beta')).toBeLessThan(header.lastIndexOf('1'))
    }
    finally {
      b2Column = {}
    }
  })

  it('shows column tag chips as on the board, names following the label setting', async () => {
    b2Groups = [{ id: 'g1', name: 'Sprint', color: '#00ff00', position: 0, columnIds: ['b2c1'] }]
    try {
      let w = await mountPage()
      expect(w.find('[data-column-id="b2c1"] header').text()).toContain('Sprint')
      expect(w.find('[data-column-id="b1c2"] header').text()).not.toContain('Sprint')
      w.unmount()
      mounted = []
      localStorage.setItem('kanban:labels', JSON.stringify({ tagNames: true, groupNames: false }))
      w = await mountPage()
      const header = w.find('[data-column-id="b2c1"] header')
      expect(header.text()).not.toContain('Sprint')
      expect(header.find('[aria-label="Sprint"]').exists()).toBe(true)
    }
    finally {
      b2Groups = []
      localStorage.removeItem('kanban:labels')
    }
  })

  it('keeps its own column widths, falling back to the width set on the board', async () => {
    localStorage.setItem('kanban:column-widths:b2', JSON.stringify({ b2c1: 400 }))
    localStorage.setItem('kanban:custom-view:column-widths:v1', JSON.stringify({ b1c2: 320 }))
    try {
      const w = await mountPage()
      expect(w.find('[data-column-id="b2c1"]').attributes('style')).toContain('width: 400px')
      expect(w.find('[data-column-id="b1c2"]').attributes('style')).toContain('width: 320px')
      // Arrow keys on the edge resize the column in this view only.
      await w.find('[data-column-id="b2c1"] [role="separator"]').trigger('keydown', { key: 'ArrowRight' })
      expect(w.find('[data-column-id="b2c1"]').attributes('style')).toContain('width: 416px')
      expect(JSON.parse(localStorage.getItem('kanban:custom-view:column-widths:v1')!)).toEqual({ b1c2: 320, b2c1: 416 })
      expect(JSON.parse(localStorage.getItem('kanban:column-widths:b2')!)).toEqual({ b2c1: 400 })
    }
    finally {
      localStorage.removeItem('kanban:column-widths:b2')
      localStorage.removeItem('kanban:custom-view:column-widths:v1')
    }
  })

  it('shows columns as rows when stored for this view, cards at the column width', async () => {
    localStorage.setItem('kanban:custom-view:orientation:v1', 'rows')
    try {
      const w = await mountPage()
      expect(w.find('[data-testid="view-columns"]').classes()).toContain('flex-col')
      const section = w.find('[data-column-id="b1c2"]')
      // No width on the row itself and no resize edge; the cards take the column width.
      expect(section.attributes('style') ?? '').not.toContain('width: 288px')
      expect(section.find('[role="separator"]').exists()).toBe(false)
      expect(section.find('[data-testid="view-column-cards"]').attributes('style')).toContain('--card-width: 264px')
      expect(localStorage.getItem('kanban:orientation:b1')).toBeNull()
    }
    finally { localStorage.removeItem('kanban:custom-view:orientation:v1') }
  })

  it('collapses a column to a strip and expands it again, kept per view', async () => {
    try {
      const w = await mountPage()
      const section = () => w.find('[data-column-id="b1c2"]')
      // The column menu's first item folds it (no header button any more).
      expect(section().find('button[aria-label="Collapse column"]').exists()).toBe(false)
      const menu = w.findAllComponents({ name: 'UDropdownMenu' }).find(m => section().element.contains(m.element))!
      const collapse = (menu.props('items') as { label: string, onSelect?: () => void }[][]).flat().find(i => i.label === 'Collapse column')!
      collapse.onSelect!()
      await nextTick()
      expect(section().find('[data-testid="collapsed-column"]').exists()).toBe(true)
      expect(section().text()).not.toContain('Review me')
      expect(JSON.parse(localStorage.getItem('kanban:custom-view:collapsed-columns:v1')!)).toEqual(['b1c2'])
      expect(localStorage.getItem('kanban:collapsed-columns:b1')).toBeNull()
      await section().find('[data-testid="collapsed-column"]').trigger('click')
      expect(section().text()).toContain('Review me')
    }
    finally { localStorage.removeItem('kanban:custom-view:collapsed-columns:v1') }
  })

  it('reorders the view by dragging a column, saved as the view order', async () => {
    const w = await mountPage()
    expect(w.findAll('[data-testid="view-column-handle"]')).toHaveLength(2)
    const list = w.findComponent({ name: 'VueDraggable' })
    const cols = list.props('modelValue') as { columnId: string }[]
    patched = undefined
    list.vm.$emit('update:modelValue', [cols[1], cols[0]])
    await new Promise(r => setTimeout(r, 10))
    expect(w.findAll('[data-column-id]').map(s => s.attributes('data-column-id'))).toEqual(['b1c2', 'b2c1'])
    expect(patched).toEqual({ columnIds: ['b1c2', 'b2c1'] })
  })

  it('offers the column actions only to editors and renames a column inline through its board', async () => {
    viewerOnly = true
    try {
      const w = await mountPage()
      // Everyone gets the menu for the personal card display; only editors the column actions.
      const menus = w.findAllComponents({ name: 'UDropdownMenu' })
      const menuOf = (columnId: string) => menus.find(m => w.find(`[data-column-id="${columnId}"]`).element.contains(m.element))!
      const labels = (columnId: string) => (menuOf(columnId).props('items') as { label: string }[][]).flat().map(i => i.label)
      expect(labels('b2c1')).toContain('One at a time')
      expect(labels('b2c1')).not.toContain('Edit column')
      expect(labels('b1c2')).toContain('One at a time')
      expect(labels('b1c2')).toContain('Edit column')
      // Viewers cannot rename.
      await w.find('[data-column-id="b2c1"] h2').trigger('dblclick')
      expect(w.find('[data-column-id="b2c1"] input').exists()).toBe(false)
      await w.find('[data-column-id="b1c2"] h2').trigger('dblclick')
      const input = w.find('[data-column-id="b1c2"] header input')
      await input.setValue('Checked')
      await input.trigger('keydown', { key: 'Enter' })
      expect(w.find('[data-column-id="b1c2"] h2').text()).toBe('Checked')
      await vi.waitFor(() => expect(columnPatch).toEqual({ title: 'Checked' }))
    }
    finally { viewerOnly = false }
  })

  it('shows a carousel column one card at a time, kept per view', async () => {
    b1Cards.push(card('c7', 'b1c2', 'Second slide'))
    localStorage.setItem('kanban:custom-view:carousel-columns:v1', JSON.stringify(['b1c2']))
    try {
      const w = await mountPage()
      const section = () => w.find('[data-column-id="b1c2"]')
      expect(section().text()).toContain('Review me')
      expect(section().text()).not.toContain('Second slide')
      expect(section().find('[data-testid="carousel-controls"]').text()).toContain('1 / 2')
      await section().find('button[aria-label="Next card"]').trigger('click')
      expect(section().text()).toContain('Second slide')
      expect(section().text()).not.toContain('Review me')
      expect(section().find('[data-testid="carousel-controls"]').text()).toContain('2 / 2')
      // Without auto-play there is no play button and the last card does not wrap.
      expect(section().find('button[aria-label="Next card"]').attributes('disabled')).toBeDefined()
      // Other columns and the board's own setting are untouched.
      expect(w.find('[data-column-id="b2c1"] [data-testid="carousel-controls"]').exists()).toBe(false)
      expect(localStorage.getItem('kanban:carousel-columns:b1')).toBeNull()
    }
    finally {
      b1Cards.splice(b1Cards.findIndex(c => c.id === 'c7'), 1)
      localStorage.removeItem('kanban:custom-view:carousel-columns:v1')
    }
  })

  it('auto-plays a carousel and offers auto-scroll with speed and direction in the column menu', async () => {
    b1Cards.push(card('c7', 'b1c2', 'Second slide'))
    localStorage.setItem('kanban:custom-view:carousel-columns:v1', JSON.stringify(['b1c2']))
    localStorage.setItem('kanban:custom-view:carousel-autoplay:v1', JSON.stringify({ b1c2: 5 }))
    try {
      const w = await mountPage()
      const section = w.find('[data-column-id="b1c2"]')
      expect(section.find('button[aria-label="Pause carousel"]').exists()).toBe(true)
      // With auto-play the arrows go round.
      expect(section.find('button[aria-label="Previous card"]').attributes('disabled')).toBeUndefined()
      const menus = w.findAllComponents({ name: 'UDropdownMenu' })
      const items = (columnId: string) => (menus.find(m => w.find(`[data-column-id="${columnId}"]`).element.contains(m.element))!
        .props('items') as { label: string, onUpdateChecked?: (on: boolean) => void }[][]).flat()
      expect(items('b1c2').map(i => i.label)).toEqual(expect.arrayContaining(['Auto-advance', 'Speed']))
      // Turning auto-scroll on for a plain column saves it for this view only.
      items('b2c1').find(i => i.label === 'Auto-scroll')!.onUpdateChecked!(true)
      expect(JSON.parse(localStorage.getItem('kanban:custom-view:carousel-autoplay:v1')!)).toMatchObject({ b1c2: 5, b2c1: 5 })
      expect(localStorage.getItem('kanban:carousel-autoplay:b2')).toBeNull()
    }
    finally {
      b1Cards.splice(b1Cards.findIndex(c => c.id === 'c7'), 1)
      localStorage.removeItem('kanban:custom-view:carousel-columns:v1')
      localStorage.removeItem('kanban:custom-view:carousel-autoplay:v1')
    }
  })

  it('adds a card to a column of its board and shows it after the reload', async () => {
    const w = await mountPage()
    const section = () => w.find('[data-column-id="b1c2"]')
    await section().findAll('button').find(b => b.text() === 'Add card')!.trigger('click')
    await section().find('textarea').setValue('Fresh card')
    await section().find('form').trigger('submit')
    await new Promise(r => setTimeout(r, 20))
    expect(posted).toEqual({ columnId: 'b1c2', title: 'Fresh card' })
    expect(section().text()).toContain('Fresh card')
  })

  it('marks a card complete as on the board, only where the person may edit', async () => {
    viewerOnly = true
    try {
      const w = await mountPage()
      // The toggle mounts once the card is hovered.
      for (const card of w.findAll('[data-column-id] [data-card-id]')) await card.trigger('pointerenter')
      // Viewer on Beta: no complete toggle there.
      expect(w.find('[data-column-id="b2c1"] .card-complete').exists()).toBe(false)
      const toggle = () => w.find('[data-column-id="b1c2"] .card-complete')
      expect(toggle().exists()).toBe(true)
      await toggle().trigger('click')
      await new Promise(r => setTimeout(r, 20))
      expect(cardPatch).toEqual({ completed: true })
      expect(toggle().attributes('aria-pressed')).toBe('true')
    }
    finally {
      viewerOnly = false
      b1Cards.find(c => c.id === 'c2')!.completedAt = null
    }
  })

  it('offers no add button on columns the person cannot edit', async () => {
    viewerOnly = true
    try {
      const w = await mountPage()
      expect(w.find('[data-column-id="b2c1"]').text()).not.toContain('Add card')
      expect(w.find('[data-column-id="b1c2"]').text()).toContain('Add card')
    }
    finally { viewerOnly = false }
  })

  it('shows the view columns of every board in the list view, names prefixed by their board', async () => {
    route.query = { view: 'list' }
    try {
      const w = await mountPage()
      const list = w.find('[data-testid="view-list"]')
      expect(list.exists()).toBe(true)
      expect(w.find('[data-testid="view-columns"]').exists()).toBe(false)
      expect(list.text()).toContain('Beta work')
      expect(list.text()).toContain('Review me')
      expect(list.text()).toContain('Alpha › Review')
      expect(list.text()).not.toContain('Hidden one')
    }
    finally { route.query = {} }
  })

  it('filters the cards of every tab and narrows the board view to the picked boards', async () => {
    const w = await mountPage()
    const filters = w.findComponent({ name: 'BoardFilters' })
    expect(filters.exists()).toBe(true)
    expect(filters.props('boards')).toEqual([{ id: 'b2', name: 'Beta' }, { id: 'b1', name: 'Alpha' }])
    filters.vm.$emit('update:boardIds', ['b1'])
    await nextTick()
    expect(w.findAll('[data-column-id]').map(s => s.attributes('data-column-id'))).toEqual(['b1c2'])
    filters.vm.$emit('update:boardIds', [])
    filters.vm.$emit('update:modelValue', { text: 'beta', tagIds: [], assigneeIds: [], priorities: [], due: 'any', fields: {} })
    await nextTick()
    // Columns stay; only the matching cards show.
    expect(w.findAll('[data-column-id]')).toHaveLength(2)
    expect(w.text()).toContain('Beta work')
    expect(w.text()).not.toContain('Review me')
    expect(filters.props('shown')).toBe(1)
    expect(filters.props('total')).toBe(1 + b1Cards.filter(c => c.columnId === 'b1c2').length)
  })

  it('applies the filters to the list view too', async () => {
    route.query = { view: 'list' }
    try {
      const w = await mountPage()
      w.findComponent({ name: 'BoardFilters' }).vm.$emit('update:boardIds', ['b2'])
      await nextTick()
      const list = w.find('[data-testid="view-list"]')
      expect(list.text()).toContain('Beta work')
      expect(list.text()).not.toContain('Review me')
    }
    finally { route.query = {} }
  })

  it('offers the calendar and timeline views', async () => {
    for (const v of ['calendar', 'timeline']) {
      route.query = { view: v }
      try {
        const w = await mountPage()
        expect(w.find(`[data-testid="view-${v}"]`).exists()).toBe(true)
        w.unmount()
        mounted = mounted.filter(m => m !== w)
      }
      finally { route.query = {} }
    }
  })
})

// The modal teleports to the body; render its body slot in place while open.
const Overlay = defineComponent({
  props: { open: Boolean, title: String },
  setup: (props, { slots }) => () => props.open ? h('div', [h('h2', props.title), slots.body?.()]) : null,
})

registerEndpoint('/api/views/columns', () => [col('b1c1', 'b1', 'Alpha', 'Todo'), ...view.columns])

describe('CustomViewModal', () => {
  it('reorders and removes columns, then saves name and order', async () => {
    const w = await mountSuspended(CustomViewModal, { props: { open: true, view }, global: { stubs: { UModal: Overlay } } })
    await new Promise(r => setTimeout(r, 0))
    const rows = () => w.findAll('[data-testid="view-columns"] li').map(li => li.text())
    expect(rows()[0]).toContain('Doing')
    await w.findAll('button[aria-label="Move down"]')[0]!.trigger('click')
    expect(rows()[0]).toContain('Review')
    await w.find('input').setValue('Renamed mix')
    await w.findAll('button[aria-label="Remove column"]')[1]!.trigger('click')
    await w.find('form').trigger('submit')
    await new Promise(r => setTimeout(r, 10))
    expect(patched).toEqual({ name: 'Renamed mix', columnIds: ['b1c2'] })
    expect(w.emitted('saved')).toHaveLength(1)
  })
  it('keeps the column search when a column is picked, so several matches can be ticked in a row', async () => {
    const w = await mountSuspended(CustomViewModal, { props: { open: true }, global: { stubs: { UModal: Overlay } } })
    const picker = w.findAllComponents({ name: 'USelectMenu' }).find(c => c.props('multiple'))!
    expect(picker.exists()).toBe(true)
    expect(picker.props('resetSearchTermOnSelect')).toBe(false)
  })

  it('adds every column of a board picked as a whole, after the ones already chosen', async () => {
    const w = await mountSuspended(CustomViewModal, { props: { open: true, view }, global: { stubs: { UModal: Overlay } } })
    await new Promise(r => setTimeout(r, 0))
    const boards = w.findAllComponents({ name: 'USelectMenu' }).find(c => !c.props('multiple'))!
    const items = (boards.props('items') as { label: string, value?: string }[][]).flat()
    expect(items.map(i => i.label)).toEqual(['Boards', 'Alpha', 'Beta'])
    boards.vm.$emit('update:modelValue', items.find(i => i.label === 'Alpha')!.value)
    await nextTick()
    const rows = w.findAll('[data-testid="view-columns"] li').map(li => li.text())
    expect(rows.map(r => r.split(' · ')[0])).toEqual(['Doing', 'Review', 'Todo'])
  })
})
