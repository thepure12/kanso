import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h, reactive } from 'vue'
import BoardNotificationSettingsModal from '~/components/BoardNotificationSettingsModal.vue'

// The modal teleports to the body; render its slots in place while open.
const Overlay = defineComponent({
  props: { open: Boolean, title: String },
  setup: (props, { slots }) => () => props.open ? h('div', [h('h2', props.title), slots.body?.(), slots.footer?.()]) : null,
})
const stubs = { UModal: Overlay }

registerEndpoint('/api/account', () => ({ notificationPrefs: {}, notifyWatching: true, digestEnabled: false }))
const unwatched: string[] = []
registerEndpoint('/api/columns/c2/watch', { method: 'DELETE', handler: () => { unwatched.push('c2'); return { watching: false } } })

describe('BoardNotificationSettingsModal', () => {
  it('lists the watched columns and stops watching one', async () => {
    const board = reactive({
      id: 'b1', notificationLevel: 'all' as const, notificationPrefs: {}, notifyWatching: null,
      columns: [{ id: 'c1', title: 'Todo' }, { id: 'c2', title: 'Testing' }, { id: 'c3', title: 'Done' }],
      watchedColumnIds: ['c3', 'c2'],
    })
    const w = await mountSuspended(BoardNotificationSettingsModal, { props: { open: true, board }, global: { stubs } })
    await flushPromises()
    // The event row of the table, and the columns in board order.
    expect(w.text()).toContain('Cards arriving in columns I watch')
    const list = w.find('[data-testid="watched-columns"]')
    expect(list.findAll('li').map(li => li.text())).toEqual(['Testing', 'Done'])

    await list.find('button[aria-label="Stop watching Testing"]').trigger('click')
    await flushPromises()
    expect(unwatched).toEqual(['c2'])
    expect(board.watchedColumnIds).toEqual(['c3'])
  })

  it('says so when no column is watched', async () => {
    const board = { id: 'b1', notificationLevel: 'all' as const, notificationPrefs: {}, notifyWatching: null, columns: [{ id: 'c1', title: 'Todo' }], watchedColumnIds: [] }
    const w = await mountSuspended(BoardNotificationSettingsModal, { props: { open: true, board }, global: { stubs } })
    await flushPromises()
    expect(w.text()).toContain('You don\'t watch any column of this board.')
  })
})
