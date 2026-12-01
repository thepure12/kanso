import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import AgentRuleImport from '~/components/AgentRuleImport.vue'
import type { AgentRule, Member } from '#shared/types/board'

const member = (userId: string, name: string, isBot: boolean) =>
  ({ userId, name, email: `${name}@x`, avatarUrl: null, role: 'editor', boardRole: 'editor', teamRole: null, isBot, accountBot: false }) as Member
const column = (id: string, title: string) => ({ id, title, position: 1, color: null, wipLimit: null, outline: null, rules: [] })
const rule = (over: Partial<AgentRule>): AgentRule => ({
  id: 'r', name: 'Rule', botId: 'other-bot', event: 'card_moved', columnId: null, tagId: null,
  instructions: 'Do it.', moveColumnId: null, comment: 'failure', settleSeconds: null, active: true, ...over,
})

registerEndpoint('/api/boards', () => [
  { id: 'b1', name: 'This board' },
  { id: 'b2', name: 'Other board' },
])
registerEndpoint('/api/boards/b2', () => ({
  id: 'b2',
  columns: [column('o-todo', 'To do'), column('o-qa', 'QA')],
  tags: [],
  members: [member('other-bot', 'Other', true)],
  agentRules: [
    rule({ id: 'r1', name: 'Pick up', columnId: 'o-todo' }),
    rule({ id: 'r2', name: 'Test', columnId: 'o-qa' }),
  ],
}))

describe('AgentRuleImport', () => {
  it('imports the rules that fit this board with the chosen bot', async () => {
    const w = await mountSuspended(AgentRuleImport, {
      props: { boardId: 'b1', columns: [column('c1', 'To do')], tags: [], members: [member('bot1', 'Claude', true)] },
    })
    await flushPromises()
    w.findComponent({ name: 'USelectMenu' }).vm.$emit('update:modelValue', 'b2')
    await vi.waitFor(() => expect(w.findAll('[data-testid="agent-rule-import-item"]')).toHaveLength(2))
    const items = w.findAll('[data-testid="agent-rule-import-item"]')
    expect(items[1]!.text()).toContain('No column “QA” here')
    await w.find('[data-testid="agent-rule-import-submit"]').trigger('click')
    expect(w.emitted('import')).toEqual([[[{
      name: 'Pick up', botId: 'bot1', event: 'card_moved', columnId: 'c1', tagId: null,
      instructions: 'Do it.', moveColumnId: null, comment: 'failure', settleSeconds: null, active: true,
    }]]])
  })
})
