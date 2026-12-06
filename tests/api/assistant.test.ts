// HTTP API tests for the built-in AI assistant. A local fake Anthropic API
// (NUXT_ANTHROPIC_API_URL) checks keys and plays scripted streamed replies;
// the tool calls run through the MCP tools with the person's session cookie.
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { url } from '@nuxt/test-utils/e2e'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { AssistantEvent, AssistantMessage, AssistantSettings } from '#shared/assistant'
import type { InstanceSettings } from '#shared/types/admin'
import type { BoardDetail } from '#shared/types/board'
import { signEmailToken } from '../../server/utils/emailToken'
import { setupApi } from './server'

// ---------------------------------------------------------------- fake Anthropic

const KEY = 'sk-ant-good-key-1234'
type Block = { type: 'text', text: string } | { type: 'tool_use', id: string, name: string, input: Record<string, unknown> }
const fake = {
  /** Replies to play, one per Messages request. */
  replies: [] as Block[][],
  requests: [] as { messages: { role: string, content: unknown }[], tools: { name: string }[], system: { text: string }[] }[],
}

const anthropic = createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.headers['x-api-key'] !== KEY && req.headers.authorization !== `Bearer ${KEY}`) return json(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })
    const path = req.url!.split('?')[0]
    if (req.method === 'GET' && path?.startsWith('/v1/models/')) {
      const id = decodeURIComponent(path.slice('/v1/models/'.length))
      return json(200, { type: 'model', id, display_name: id, created_at: '2026-01-01T00:00:00Z' })
    }
    if (req.method !== 'POST' || path !== '/v1/messages') return json(404, { type: 'error', error: { type: 'not_found_error', message: 'nope' } })
    fake.requests.push(JSON.parse(raw))
    const blocks = fake.replies.shift() ?? [{ type: 'text', text: 'Nothing scripted' }]
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (type: string, data: Record<string, unknown>) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    send('message_start', { message: { id: `msg_${randomUUID()}`, type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } } })
    blocks.forEach((b, index) => {
      if (b.type === 'text') {
        send('content_block_start', { index, content_block: { type: 'text', text: '' } })
        send('content_block_delta', { index, delta: { type: 'text_delta', text: b.text } })
      }
      else {
        send('content_block_start', { index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } })
        send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } })
      }
      send('content_block_stop', { index })
    })
    send('message_delta', { delta: { stop_reason: blocks.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } })
    send('message_stop', {})
    res.end()
  })
})
await new Promise<void>(r => anthropic.listen(0, '127.0.0.1', r))
const anthropicUrl = `http://127.0.0.1:${(anthropic.address() as AddressInfo).port}`

const adminEmail = `admin-${randomUUID()}@assistant.test`
await setupApi({ NUXT_ADMIN_EMAIL: adminEmail, NUXT_MAIL_SMTP_URL: '', NUXT_MAIL_LOG_LINKS: 'true', NUXT_ANTHROPIC_API_URL: anthropicUrl })

let base = ''
beforeAll(() => { base = url('/').replace(/\/$/, '') })
const authDb = postgres(process.env.NUXT_AUTH_DATABASE_URL!, { onnotice: () => {} })

const randomIp = () => `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250)).join('.')}`

async function call<T = any>(path: string, init: { method?: string, body?: unknown, cookie?: string, ip?: string, headers?: Record<string, string> } = {}) {
  const res = await globalThis.fetch(base + path, {
    method: init.method ?? 'GET',
    redirect: 'manual',
    headers: {
      'x-forwarded-for': init.ip ?? randomIp(),
      ...(init.cookie && { cookie: init.cookie }),
      ...(init.body !== undefined && { 'content-type': 'application/json' }),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const type = res.headers.get('content-type') ?? ''
  const text = await res.text()
  const data = type.includes('ndjson')
    ? text.split('\n').filter(Boolean).map(l => JSON.parse(l))
    : type.includes('json') ? JSON.parse(text) : text
  return { status: res.status, data: data as T }
}

async function signUp(name: string, email = `${name.toLowerCase()}-${randomUUID()}@assistant.test`) {
  const ip = randomIp()
  expect((await call('/api/auth/register', { method: 'POST', body: { name, email, password: 'password123' }, ip })).status).toBe(200)
  const [u] = await authDb`select id from users where email = ${email}`
  const verify = await globalThis.fetch(`${base}/auth/verify?token=${signEmailToken(u!.id, email, process.env.NUXT_SESSION_PASSWORD!)}`, { redirect: 'manual', headers: { 'x-forwarded-for': ip } })
  const cookie = verify.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
  const req = <T = any>(path: string, init: { method?: string, body?: unknown, headers?: Record<string, string> } = {}) => call<T>(path, { ...init, cookie, ip })
  return { req, email, id: u!.id as string }
}

let admin: Awaited<ReturnType<typeof signUp>>
let savedSettings: InstanceSettings
let alice: Awaited<ReturnType<typeof signUp>>
let bob: Awaited<ReturnType<typeof signUp>>
let boardId = ''
let todo = ''

beforeAll(async () => {
  admin = await signUp('Admin', adminEmail)
  savedSettings = (await admin.req<InstanceSettings>('/api/admin/settings')).data
  expect((await admin.req('/api/admin/settings', { method: 'PUT', body: { ...savedSettings, signupMode: 'open' } })).status).toBe(200)
  ;[alice, bob] = await Promise.all([signUp('Alice'), signUp('Bob')])
  boardId = (await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Assistant board', template: 'basic' } })).data.id
  const board = (await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data
  todo = board.columns[0]!.id
  // Off until an owner turns it on.
  expect(board.assistantEnabled).toBe(false)
  expect((await alice.req(`/api/boards/${boardId}/assistant`, { method: 'PUT', body: { enabled: true } })).data).toEqual({ assistantEnabled: true })
})

afterAll(async () => {
  if (boardId) await alice?.req(`/api/boards/${boardId}`, { method: 'DELETE' })
  await admin?.req('/api/admin/settings', { method: 'PUT', body: savedSettings })
  await new Promise(r => anthropic.close(r))
  await authDb.end()
})

beforeEach(() => {
  fake.requests.length = 0
  fake.replies.length = 0
})

const chat = (who: typeof alice, messages: AssistantMessage[], extra: Record<string, unknown> = {}) =>
  who.req<AssistantEvent[]>('/api/assistant', { method: 'POST', body: { messages, context: { boardId }, ...extra } })
const ask = (text: string): AssistantMessage => ({ role: 'user', parts: [{ type: 'text', text }] })
const messagesOf = (events: AssistantEvent[]) => events.flatMap(e => e.type === 'message' ? [e.message] : [])
const cardTitles = async () => (await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.cards.map(c => c.title).sort()

describe('assistant credentials', () => {
  it('starts without a key, and the chat says so', async () => {
    expect((await alice.req<AssistantSettings>('/api/account/assistant')).data).toEqual({ enabled: true, credentials: [] })
    const res = await chat(alice, [ask('hi')])
    expect(res.status).toBe(409)
    expect(res.data).toMatchObject({ data: { problem: 'noCredential' } })
  })

  it('refuses a key the provider rejects and an unknown model', async () => {
    const bad = await alice.req('/api/account/assistant/anthropic', { method: 'PUT', body: { apiKey: 'sk-ant-bad-key-0000', model: 'claude-sonnet-5-5' } })
    expect(bad.status).toBe(400)
    expect(bad.data).toMatchObject({ data: { problem: 'badCredential' } })
    expect((await alice.req('/api/account/assistant/anthropic', { method: 'PUT', body: { apiKey: KEY, model: 'gpt-x' } })).status).toBe(400)
    expect((await alice.req('/api/account/assistant/other', { method: 'PUT', body: { apiKey: KEY, model: 'x' } })).status).toBe(400)
  })

  it('saves a checked key, shows only its end, and changes the model alone', async () => {
    const saved = await alice.req<AssistantSettings>('/api/account/assistant/anthropic', { method: 'PUT', body: { apiKey: KEY, model: 'claude-sonnet-5-5' } })
    expect(saved.status).toBe(200)
    expect(saved.data.credentials).toEqual([expect.objectContaining({ provider: 'anthropic', kind: 'api_key', hint: '1234', model: 'claude-sonnet-5-5' })])
    expect(JSON.stringify(saved.data)).not.toContain(KEY)
    const model = await alice.req<AssistantSettings>('/api/account/assistant/anthropic', { method: 'PUT', body: { model: 'claude-opus-5-5' } })
    expect(model.data.credentials[0]!.model).toBe('claude-opus-5-5')
    // Bob sees none of it.
    expect((await bob.req<AssistantSettings>('/api/account/assistant')).data.credentials).toEqual([])
  })

  it('is cookie only: API tokens reach neither the settings nor the chat', async () => {
    const token = (await alice.req<{ token: string }>('/api/account/tokens', { method: 'POST', body: { name: 'x', scopes: ['read', 'write'] } })).data.token
    const headers = { authorization: `Bearer ${token}` }
    expect((await call('/api/account/assistant', { headers })).status).toBe(403)
    // The chat reads only the session cookie.
    expect((await call('/api/assistant', { method: 'POST', headers, body: { messages: [ask('hi')] } })).status).toBe(401)
  })
})

describe('chatting', () => {
  it('runs read tools as the person and streams the answer', async () => {
    fake.replies.push(
      [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 't1', name: 'get_board', input: { boardId } }],
      [{ type: 'text', text: 'Your board has columns.' }],
    )
    const res = await chat(alice, [ask('Summarise this board')])
    expect(res.status).toBe(200)
    const events = res.data
    expect(events.filter(e => e.type === 'text').map(e => e.type === 'text' && e.text).join('')).toBe('Looking.Your board has columns.')
    expect(events.filter(e => e.type === 'tool')).toEqual([
      { type: 'tool', id: 't1', name: 'get_board', status: 'running' },
      { type: 'tool', id: 't1', name: 'get_board', status: 'done' },
    ])
    expect(events.at(-1)).toEqual({ type: 'done' })
    // The second request carried the board as the tool result; the context names the board.
    const result = (fake.requests[1]!.messages.at(-1)!.content as { type: string, content: string }[])[0]!
    expect(result.type).toBe('tool_result')
    expect(result.content).toContain('Assistant board')
    expect(fake.requests[0]!.system.map(s => s.text).join('\n')).toContain(`boardId ${boardId}`)
    expect(fake.requests[0]!.tools.some(t => t.name === 'create_card')).toBe(true)
    expect(fake.requests[0]!.tools.some(t => t.name === 'batch')).toBe(false)
  })

  it('makes one change at once, and several only after the go-ahead', async () => {
    fake.replies.push([{ type: 'tool_use', id: 'c1', name: 'create_card', input: { boardId, columnId: todo, title: 'Single' } }], [{ type: 'text', text: 'Done' }])
    expect((await chat(alice, [ask('add Single')])).status).toBe(200)
    expect(await cardTitles()).toContain('Single')

    fake.replies.push([
      { type: 'tool_use', id: 'c2', name: 'create_card', input: { boardId, columnId: todo, title: 'From notes A' } },
      { type: 'tool_use', id: 'c3', name: 'create_card', input: { boardId, columnId: todo, title: 'From notes B' } },
    ])
    const first = await chat(alice, [ask('notes to cards')])
    expect(first.data.find(e => e.type === 'confirm')).toMatchObject({ calls: [{ id: 'c2' }, { id: 'c3' }] })
    expect(await cardTitles()).not.toContain('From notes A')

    fake.replies.push([{ type: 'text', text: 'Both added' }])
    const second = await chat(alice, [ask('notes to cards'), ...messagesOf(first.data)], { confirm: true })
    expect(second.data.at(-1)).toEqual({ type: 'done' })
    expect(await cardTitles()).toEqual(expect.arrayContaining(['From notes A', 'From notes B']))
  })

  it('acts with the person\'s rights only: Bob cannot change Alice\'s board through it', async () => {
    expect((await bob.req('/api/account/assistant/anthropic', { method: 'PUT', body: { apiKey: KEY, model: 'claude-sonnet-5-5' } })).status).toBe(200)
    fake.replies.push([{ type: 'tool_use', id: 'b1', name: 'create_card', input: { boardId, columnId: todo, title: 'Sneaky' } }], [{ type: 'text', text: 'Could not' }])
    const res = await chat(bob, [ask('add a card to Alice\'s board')])
    expect(res.data.find(e => e.type === 'tool' && e.status !== 'running')).toMatchObject({ status: 'error' })
    expect(await cardTitles()).not.toContain('Sneaky')
  })

  it('works only on boards whose owners turned it on', async () => {
    // Another board of Alice's, assistant off: the chat refuses it as context...
    const other = (await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Private board', template: 'basic' } })).data.id
    try {
      const refused = await chat(alice, [ask('hi')], { context: { boardId: other } })
      expect(refused.status).toBe(403)
      expect(refused.data).toMatchObject({ data: { problem: 'boardDisabled' } })

      // ...and its tools neither see nor change it from another board's chat.
      const otherTodo = (await alice.req<BoardDetail>(`/api/boards/${other}`)).data.columns[0]!.id
      fake.replies.push([
        { type: 'tool_use', id: 'o1', name: 'list_boards', input: {} },
        { type: 'tool_use', id: 'o2', name: 'get_board', input: { boardId: other } },
        { type: 'tool_use', id: 'o3', name: 'create_card', input: { boardId: other, columnId: otherTodo, title: 'Sneaky' } },
      ], [{ type: 'text', text: 'Could not' }])
      const res = await chat(alice, [ask('look at my other board')])
      const results = messagesOf(res.data).flatMap(m => m.parts).filter(p => p.type === 'tool_result')
      expect(results.find(p => p.id === 'o1')).not.toHaveProperty('isError')
      expect(JSON.stringify(results.find(p => p.id === 'o1'))).toContain('Assistant board')
      expect(JSON.stringify(results.find(p => p.id === 'o1'))).not.toContain('Private board')
      expect(results.find(p => p.id === 'o2')).toMatchObject({ isError: true })
      expect(results.find(p => p.id === 'o3')).toMatchObject({ isError: true })
      expect((await alice.req<BoardDetail>(`/api/boards/${other}`)).data.cards).toEqual([])

      // Only owners switch it: Bob, made an editor, cannot.
      expect((await alice.req(`/api/boards/${other}/members`, { method: 'POST', body: { email: bob.email, role: 'editor' } })).status).toBe(200)
      expect((await bob.req(`/api/boards/${other}/assistant`, { method: 'PUT', body: { enabled: true } })).status).toBe(404)
      expect((await alice.req<BoardDetail>(`/api/boards/${other}`)).data.assistantEnabled).toBe(false)
    }
    finally {
      await alice.req(`/api/boards/${other}`, { method: 'DELETE' })
    }
  })

  it('stops when the instance turns it off; removing the key works', async () => {
    const off = await admin.req<InstanceSettings>('/api/admin/settings', { method: 'PUT', body: { ...savedSettings, signupMode: 'open', assistantEnabled: false } })
    expect(off.data.assistantEnabled).toBe(false)
    const res = await chat(alice, [ask('hi')])
    expect(res.status).toBe(403)
    expect(res.data).toMatchObject({ data: { problem: 'disabled' } })
    expect((await alice.req<AssistantSettings>('/api/account/assistant')).data.enabled).toBe(false)
    await admin.req('/api/admin/settings', { method: 'PUT', body: { ...savedSettings, signupMode: 'open', assistantEnabled: true } })

    const removed = await alice.req<AssistantSettings>('/api/account/assistant/anthropic', { method: 'DELETE' })
    expect(removed.data.credentials).toEqual([])
  })
})
