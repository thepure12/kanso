// The assistant loop (server/utils/assistant.ts) with a scripted provider and
// fake tools, and the Anthropic message mapping.
import { describe, expect, it } from 'vitest'
import type { AssistantEvent, AssistantMessage, AssistantPart } from '#shared/assistant'
import { needsConfirmation, runAssistant, withAnsweredCalls } from '../../server/utils/assistant'
import type { AssistantAdapter, AssistantTurnInput, AssistantTurnResult } from '../../server/utils/assistantProviders'
import { fromAnthropicContent, toAnthropicMessages } from '../../server/utils/assistantProviders'
import type { McpTool } from '../../server/utils/mcp'

function tool(name: string, opts: { readOnly?: boolean, destructive?: boolean } = {}): McpTool & { calls: unknown[] } {
  const calls: unknown[] = []
  return {
    name, description: name, inputSchema: { type: 'object' }, readOnly: !!opts.readOnly, destructive: !!opts.destructive, calls,
    async run(args) {
      calls.push(args)
      return { text: JSON.stringify({ ok: name }), isError: false }
    },
  }
}

const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }

/** A provider that answers each turn with the next scripted parts. */
function scripted(turns: AssistantPart[][]) {
  const seen: AssistantTurnInput[] = []
  const adapter: AssistantAdapter = {
    async check() {},
    async turn(input): Promise<AssistantTurnResult> {
      seen.push(input)
      const parts = turns.shift() ?? [{ type: 'text', text: 'done' }]
      input.onText('…')
      return { message: { role: 'assistant', parts }, stop: parts.some(p => p.type === 'tool_call') ? 'tool_use' : 'end', usage }
    },
  }
  return { adapter, seen }
}

async function run(messages: AssistantMessage[], adapter: AssistantAdapter, tools: McpTool[], confirm?: boolean) {
  const events: AssistantEvent[] = []
  await runAssistant(messages, confirm, { adapter, secret: 'k', model: 'm', system: { stable: 's', context: 'c' }, tools, emit: e => events.push(e) })
  return events
}

const ask = (text: string): AssistantMessage => ({ role: 'user', parts: [{ type: 'text', text }] })
const call = (id: string, name: string, input: Record<string, unknown> = {}): AssistantPart => ({ type: 'tool_call', id, name, input })

describe('runAssistant', () => {
  it('runs read calls and a single change at once, then answers', async () => {
    const list = tool('list_boards', { readOnly: true })
    const create = tool('create_card')
    const { adapter, seen } = scripted([[call('1', 'list_boards')], [call('2', 'create_card', { title: 'A' })], [{ type: 'text', text: 'Made it' }]])
    const events = await run([ask('make a card')], adapter, [list, create])
    expect(list.calls).toHaveLength(1)
    expect(create.calls).toEqual([{ title: 'A' }])
    expect(seen).toHaveLength(3)
    // The third turn sees both results.
    const results = seen[2]!.messages.flatMap(m => m.parts).filter(p => p.type === 'tool_result')
    expect(results.map(r => r.type === 'tool_result' && r.id)).toEqual(['1', '2'])
    expect(events.filter(e => e.type === 'tool').map(e => e.type === 'tool' && e.status)).toEqual(['running', 'done', 'running', 'done'])
    expect(events.at(-1)).toEqual({ type: 'done' })
    expect(events.filter(e => e.type === 'usage')).toHaveLength(3)
  })

  it('stops for confirmation when a step makes several changes, and runs them once confirmed', async () => {
    const create = tool('create_card')
    const first = scripted([[call('1', 'create_card', { title: 'A' }), call('2', 'create_card', { title: 'B' })]])
    const events = await run([ask('notes to cards')], first.adapter, [create])
    expect(create.calls).toHaveLength(0)
    const confirm = events.find(e => e.type === 'confirm')
    expect(confirm).toMatchObject({ calls: [{ id: '1' }, { id: '2' }] })
    const history = [ask('notes to cards'), ...events.flatMap(e => e.type === 'message' ? [e.message] : [])]

    const second = scripted([[{ type: 'text', text: 'Both made' }]])
    const after = await run(history, second.adapter, [create], true)
    expect(create.calls).toHaveLength(2)
    expect(after.at(-1)).toEqual({ type: 'done' })
  })

  it('declined changes come back to the model as not run', async () => {
    const del = tool('delete_card', { destructive: true })
    const first = scripted([[call('1', 'delete_card', { cardId: 'x' })]])
    const events = await run([ask('delete it')], first.adapter, [del])
    expect(events.some(e => e.type === 'confirm')).toBe(true)
    const history = [ask('delete it'), ...events.flatMap(e => e.type === 'message' ? [e.message] : [])]
    const second = scripted([[{ type: 'text', text: 'Ok, kept it' }]])
    await run(history, second.adapter, [del], false)
    expect(del.calls).toHaveLength(0)
    const result = second.seen[0]!.messages.at(-1)!.parts[0]
    expect(result).toMatchObject({ type: 'tool_result', id: '1', isError: true })
  })

  it('a waiting call without an answer is an error; unknown tools fail softly', async () => {
    const waiting: AssistantMessage = { role: 'assistant', parts: [call('1', 'create_card'), call('2', 'create_card')] }
    const events = await run([ask('x'), waiting], scripted([]).adapter, [tool('create_card')])
    expect(events).toEqual([{ type: 'error', message: expect.any(String) }])

    const { adapter } = scripted([[call('1', 'nope')], [{ type: 'text', text: 'sorry' }]])
    const out = await run([ask('x')], adapter, [])
    expect(out.find(e => e.type === 'tool' && e.status === 'error')).toBeTruthy()
  })

  it('stops after too many steps', async () => {
    const list = tool('list_boards', { readOnly: true })
    const adapter: AssistantAdapter = {
      async check() {},
      async turn() { return { message: { role: 'assistant', parts: [call(String(Math.random()), 'list_boards')] }, stop: 'tool_use', usage } },
    }
    const events = await run([ask('loop')], adapter, [list])
    expect(events.at(-1)).toMatchObject({ type: 'error', problem: 'tooManySteps' })
  })
})

describe('helpers', () => {
  it('needsConfirmation: several changes or a destructive one', () => {
    const tools = new Map([tool('get_board', { readOnly: true }), tool('update_card'), tool('delete_card', { destructive: true })].map(t => [t.name, t]))
    const c = (name: string) => ({ id: name, name, input: {} })
    expect(needsConfirmation([c('get_board'), c('get_board'), c('update_card')], tools)).toBe(false)
    expect(needsConfirmation([c('update_card'), c('update_card')], tools)).toBe(true)
    expect(needsConfirmation([c('delete_card')], tools)).toBe(true)
  })

  it('withAnsweredCalls gives calls left unanswered a "not run" result before the next message', () => {
    const out = withAnsweredCalls([ask('a'), { role: 'assistant', parts: [call('1', 'x')] }, ask('never mind')])
    expect(out).toHaveLength(3)
    expect(out[2]!.parts[0]).toMatchObject({ type: 'tool_result', id: '1', isError: true })
    expect(out[2]!.parts[1]).toEqual({ type: 'text', text: 'never mind' })
  })

  it('maps to and from Anthropic messages, passing its own content back unchanged', () => {
    const raw = [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'tool_use', id: 't', name: 'get_board', input: { boardId: 'b' } }]
    const messages: AssistantMessage[] = [
      ask('hi'),
      { role: 'assistant', parts: [call('t', 'get_board', { boardId: 'b' })], raw: { provider: 'anthropic', model: 'm', content: raw } },
      { role: 'user', parts: [{ type: 'tool_result', id: 't', name: 'get_board', content: '{}' }] },
    ]
    const mapped = toAnthropicMessages(messages)
    expect(mapped[0]).toEqual({ role: 'user', content: [{ type: 'text', text: 'hi' }] })
    expect(mapped[1]!.content).toBe(raw)
    expect(mapped[2]).toEqual({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: '{}', is_error: false }] })
    expect(fromAnthropicContent(raw as never)).toEqual([call('t', 'get_board', { boardId: 'b' })])
  })
})
