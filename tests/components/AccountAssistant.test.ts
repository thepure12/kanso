import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { readBody } from 'h3'
import { describe, expect, it, vi } from 'vitest'
import AccountAssistant from '~/components/AccountAssistant.vue'
import type { AssistantSettings } from '#shared/assistant'

let settings: AssistantSettings = { enabled: true, credentials: [] }
const saved: unknown[] = []
registerEndpoint('/api/account/assistant', { method: 'GET', handler: () => settings })
registerEndpoint('/api/account/assistant/anthropic', {
  method: 'PUT',
  handler: async (event) => {
    const body = await readBody(event)
    saved.push(body)
    settings = { enabled: true, credentials: [{ provider: 'anthropic', kind: 'api_key', hint: '1234', model: body.model, updatedAt: '2026-12-04T10:00:00Z' }] }
    return settings
  },
})

describe('AccountAssistant', () => {
  it('saves a key with the default model, then shows only its end', async () => {
    const w = await mountSuspended(AccountAssistant)
    await flushPromises()
    expect(w.text()).not.toContain('1234')
    await w.find('input[type="password"]').setValue('sk-ant-secret-1234')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(saved[0]).toEqual({ apiKey: 'sk-ant-secret-1234', model: 'claude-sonnet-5-5' })
    await vi.waitFor(() => expect(w.text()).toContain('ending in 1234'))
    expect((w.find('input[type="password"]').element as HTMLInputElement).value).toBe('')
  })

  it('points subscription users to Claude Code with the MCP command', async () => {
    const w = await mountSuspended(AccountAssistant)
    await flushPromises()
    const hint = w.find('[data-testid="assistant-claude-code"]')
    expect(hint.text()).toContain('Claude Pro/Max')
    const command = (hint.find('textarea').element as HTMLTextAreaElement).value
    expect(command).toMatch(/^claude mcp add --transport http kanso http.*\/api\/mcp --header "Authorization: Bearer <token>"$/)
    expect(hint.find('a[href="/account?tab=tokens"]').exists()).toBe(true)
  })

  it('says when the instance turned the assistant off', async () => {
    settings = { enabled: false, credentials: [] }
    clearNuxtData()
    const w = await mountSuspended(AccountAssistant)
    await flushPromises()
    expect(w.text()).toContain('turned off')
  })
})
