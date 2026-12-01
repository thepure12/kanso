import { describe, expect, it } from 'vitest'
import { mapAgentRules } from '../../app/utils/agentRuleImport'
import type { AgentRule } from '#shared/types/board'

const source = {
  columns: [{ id: 's-todo', title: 'To do' }, { id: 's-review', title: 'Review' }, { id: 's-qa', title: 'QA' }],
  tags: [{ id: 's-bug', name: 'Bug' }, { id: 's-ui', name: 'UI' }],
  botIds: ['shared-bot', 'source-bot'],
}
const target = {
  columns: [{ id: 't-todo', title: 'to do ' }, { id: 't-review', title: 'Review' }],
  tags: [{ id: 't-bug', name: 'bug' }],
  botIds: ['shared-bot', 'target-bot'],
}
const rule = (over: Partial<AgentRule>): AgentRule => ({
  id: 'r', name: 'Rule', botId: 'source-bot', event: 'card_moved', columnId: null, tagId: null,
  instructions: 'Do it.', moveColumnId: null, comment: 'failure', settleSeconds: 30, active: false, ...over,
})

describe('mapAgentRules', () => {
  it('maps columns and tags by name and keeps a bot that is on both boards', () => {
    const [item] = mapAgentRules(
      [rule({ botId: 'shared-bot', columnId: 's-todo', tagId: 's-bug', moveColumnId: 's-review' })],
      source, target, 'target-bot',
    )
    expect(item!.sameBot).toBe(true)
    expect(item!.problems).toEqual([])
    expect(item!.rule).toEqual({
      name: 'Rule', botId: 'shared-bot', event: 'card_moved', columnId: 't-todo', tagId: 't-bug',
      instructions: 'Do it.', moveColumnId: 't-review', comment: 'failure', settleSeconds: 30, active: false,
    })
  })

  it('gives other rules the fallback bot, or none without one', () => {
    expect(mapAgentRules([rule({})], source, target, 'target-bot')[0]!.rule?.botId).toBe('target-bot')
    const [item] = mapAgentRules([rule({})], source, target, null)
    expect(item!.rule).toBeNull()
    expect(item!.problems).toEqual([])
  })

  it('refuses rules naming a column or tag missing on the target board', () => {
    const [item] = mapAgentRules(
      [rule({ columnId: 's-qa', tagId: 's-ui', moveColumnId: 's-qa' })], source, target, 'target-bot',
    )
    expect(item!.rule).toBeNull()
    expect(item!.problems).toEqual([
      { kind: 'column', name: 'QA' }, { kind: 'tag', name: 'UI' }, { kind: 'moveColumn', name: 'QA' },
    ])
  })
})
