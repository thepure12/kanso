import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import AssistantBubble from '~/components/AssistantBubble.vue'
import type { AssistantSettings } from '#shared/assistant'

const settings: AssistantSettings = {
  enabled: true,
  credentials: [{ provider: 'anthropic', kind: 'api_key', hint: '1234', model: 'claude-sonnet-5-5', updatedAt: '2026-12-04T10:00:00Z' }],
}
registerEndpoint('/api/account/assistant', { method: 'GET', handler: () => settings })

describe('AssistantBubble', () => {
  it('opens the chat above the bubble and minimizes it again', async () => {
    const w = await mountSuspended(AssistantBubble, { props: { boardId: 'b1', boardName: 'Roadmap' }, attachTo: document.body })
    const button = w.find('[data-testid="assistant-bubble-button"]')
    expect(button.attributes('aria-expanded')).toBe('false')
    expect(button.attributes('aria-label')).toBe('Open the AI assistant')
    // The chat mounts only once opened.
    expect(w.find('[data-testid="assistant-panel"]').exists()).toBe(false)

    await button.trigger('click')
    await flushPromises()
    const panel = w.find('[data-testid="assistant-panel"]')
    expect(panel.isVisible()).toBe(true)
    expect(button.attributes('aria-expanded')).toBe('true')
    expect(button.attributes('aria-controls')).toBe(panel.attributes('id'))
    expect(panel.text()).toContain('About the board Roadmap')
    // Ready to chat: starters and the message box.
    await vi.waitFor(() => expect(panel.text()).toContain('Summarise this board'))
    // The message box gets the cursor once the chat is ready.
    await vi.waitFor(() => expect(document.activeElement).toBe(panel.find('textarea').element))
    // It is no dialog, so board shortcuts keep working while it is open.
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await panel.trigger('keydown', { key: 'Escape' })
    expect(w.emitted('update:open')?.at(-1)).toEqual([false])
    await w.setProps({ open: false })
    // Kept mounted (hidden) so the chat keeps its place.
    expect(w.find('[data-testid="assistant-panel"]').exists()).toBe(true)
    expect(w.find('[data-testid="assistant-panel"]').isVisible()).toBe(false)
    w.unmount()
  })

  it('opens when the page sets open', async () => {
    const w = await mountSuspended(AssistantBubble, { props: { boardId: 'b1', boardName: 'Roadmap', open: true } })
    await flushPromises()
    expect(w.find('[data-testid="assistant-panel"]').isVisible()).toBe(true)
    expect(w.find('[data-testid="assistant-bubble-button"]').attributes('aria-label')).toBe('Minimize the AI assistant')
  })
})
