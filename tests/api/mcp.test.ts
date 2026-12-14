// HTTP API tests for the MCP endpoint (POST /api/mcp): token auth, read-only
// tokens seeing only read tools, and tools acting through the REST routes as
// the token's user. Builds and starts the app like boards.test.ts (from the shared build).
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { url } from '@nuxt/test-utils/e2e'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiToken } from '#shared/types/account'
import type { BoardDetail } from '#shared/types/board'
import type { InstanceSettings } from '#shared/types/admin'
import { signEmailToken } from '../../server/utils/emailToken'
import { setupApi } from './server'

const adminEmail = `admin-${randomUUID()}@mcp.test`
await setupApi({ NUXT_ADMIN_EMAIL: adminEmail, NUXT_MAIL_SMTP_URL: '', NUXT_MAIL_LOG_LINKS: 'true' })

let base = ''
beforeAll(() => { base = url('/').replace(/\/$/, '') })
const authDb = postgres(process.env.NUXT_AUTH_DATABASE_URL!, { onnotice: () => {} })
const ownerDb = postgres(process.env.MIGRATION_DATABASE_URL!, { onnotice: () => {} })
const appDb = postgres(process.env.NUXT_DATABASE_URL!, { onnotice: () => {} })

const randomIp = () => `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250)).join('.')}`

async function call<T = any>(path: string, init: { method?: string, body?: unknown, cookie?: string, token?: string, ip?: string } = {}) {
  const res = await globalThis.fetch(base + path, {
    method: init.method ?? 'GET',
    redirect: 'manual',
    headers: {
      'x-forwarded-for': init.ip ?? randomIp(),
      ...(init.cookie && { cookie: init.cookie }),
      ...(init.token !== undefined && { authorization: `Bearer ${init.token}` }),
      ...(init.body !== undefined && { 'content-type': 'application/json' }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const data = (res.headers.get('content-type') ?? '').includes('json') ? await res.json() : await res.text()
  return { status: res.status, data: data as T, headers: res.headers }
}

async function signUp(name: string, email = `${name.toLowerCase()}-${randomUUID()}@mcp.test`) {
  const ip = randomIp()
  expect((await call('/api/auth/register', { method: 'POST', body: { name, email, password: 'password123' }, ip })).status).toBe(200)
  const [u] = await authDb`select id from users where email = ${email}`
  const verify = await globalThis.fetch(`${base}/auth/verify?token=${signEmailToken(u!.id, email, process.env.NUXT_SESSION_PASSWORD!)}`, { redirect: 'manual', headers: { 'x-forwarded-for': ip } })
  const cookie = verify.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
  const req = <T = any>(path: string, init: { method?: string, body?: unknown } = {}) => call<T>(path, { ...init, cookie, ip })
  const token = async (scopes: string[]) => (await req<ApiToken & { token: string }>('/api/account/tokens', { method: 'POST', body: { name: 'agent', scopes } })).data.token
  return { req, email, id: u!.id as string, cookie, token }
}

/** One JSON-RPC request to the MCP endpoint (stateless, JSON responses). */
async function mcp(token: string | undefined, method: string, params: Record<string, unknown> = {}, cookie?: string) {
  const res = await globalThis.fetch(`${base}/api/mcp`, {
    method: 'POST',
    headers: {
      'x-forwarded-for': randomIp(),
      'content-type': 'application/json',
      'accept': 'application/json, text/event-stream',
      ...(token !== undefined && { authorization: `Bearer ${token}` }),
      ...(cookie && { cookie }),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const text = await res.text()
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null }
}

async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const { status, body } = await mcp(token, 'tools/call', { name, arguments: args })
  expect(status).toBe(200)
  const text = body.result.content[0].text as string
  return { isError: body.result.isError === true, text, json: () => JSON.parse(text) }
}

let admin: Awaited<ReturnType<typeof signUp>>
let savedSettings: InstanceSettings
let alice: Awaited<ReturnType<typeof signUp>>
let bob: Awaited<ReturnType<typeof signUp>>
let board: BoardDetail
let readToken: string
let writeToken: string

beforeAll(async () => {
  admin = await signUp('Admin', adminEmail)
  savedSettings = (await admin.req<InstanceSettings>('/api/admin/settings')).data
  expect((await admin.req('/api/admin/settings', { method: 'PUT', body: { ...savedSettings, signupMode: 'open' } })).status).toBe(200)
  ;[alice, bob] = await Promise.all([signUp('Alice'), signUp('Bob')])
  const created = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Agent board', template: 'basic' } })
  board = (await alice.req<BoardDetail>(`/api/boards/${created.data.id}`)).data
  ;[readToken, writeToken] = await Promise.all([alice.token(['read']), alice.token(['read', 'write'])])
})

afterAll(async () => {
  if (board) await alice?.req(`/api/boards/${board.id}`, { method: 'DELETE' })
  await admin?.req('/api/admin/settings', { method: 'PUT', body: savedSettings })
  await ownerDb`delete from admin_audit_log where data->>'actor_email' like '%@mcp.test' or data->>'target_email' like '%@mcp.test'`
  await ownerDb`delete from users where email = ${adminEmail}`
  await Promise.all([authDb.end(), ownerDb.end(), appDb.end()])
})

describe('mcp endpoint', () => {
  it('needs an API token: none, a cookie or a bad token get 401', async () => {
    const none = await mcp(undefined, 'tools/list')
    expect(none.status).toBe(401)
    expect(none.headers.get('www-authenticate')).toBe('Bearer')
    expect((await mcp(undefined, 'tools/list', {}, alice.cookie)).status).toBe(401)
    expect((await mcp('kb_nope', 'tools/list')).status).toBe(401)
    expect((await call('/api/mcp', { token: readToken })).status).toBe(405)
  })

  it('initializes and lists only read tools for a read-only token', async () => {
    const init = await mcp(readToken, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    expect(init.status).toBe(200)
    expect(init.body.result.serverInfo.name).toBe('kanso')
    expect(init.body.result.instructions).toContain('get_board')

    const names = (token: string) => mcp(token, 'tools/list').then(r => r.body.result.tools.map((t: { name: string }) => t.name) as string[])
    const readOnly = await names(readToken)
    expect(readOnly).toEqual(expect.arrayContaining(['list_boards', 'get_board', 'get_card', 'search', 'my_work', 'list_notifications', 'list_trash', 'list_snoozed', 'list_archived']))
    expect(readOnly).not.toContain('create_card')
    expect(readOnly).not.toContain('delete_card')
    expect(await names(writeToken)).toEqual(expect.arrayContaining(['create_card', 'update_card', 'move_card', 'delete_card', 'restore_card', 'add_comment']))
  })

  it('reads boards and cards as the token user', async () => {
    const boards = (await tool(readToken, 'list_boards')).json()
    expect(boards).toContainEqual(expect.objectContaining({ id: board.id, name: 'Agent board', role: 'owner' }))

    const view = (await tool(readToken, 'get_board', { boardId: board.id })).json()
    expect(view.columns.map((c: { title: string }) => c.title)).toEqual(board.columns.map(c => c.title))
    expect(view.yourRole).toBe('owner')

    // Bob cannot see Alice's board through his own token.
    const bobRead = await bob.token(['read'])
    const denied = await tool(bobRead, 'get_board', { boardId: board.id })
    expect(denied.isError).toBe(true)
    expect(denied.text).toMatch(/^404/)
  })

  it('lists snoozed and archived cards, which update_card wakes and unarchives', async () => {
    const [todo, doing] = board.columns
    const snoozed = (await tool(writeToken, 'create_card', { boardId: board.id, columnId: todo!.id, title: 'Snoozed by an agent' })).json()
    const archived = (await tool(writeToken, 'create_card', { boardId: board.id, columnId: doing!.id, title: 'Archived by an agent' })).json()
    expect((await tool(writeToken, 'update_card', { cardId: snoozed.id, snoozedUntil: '2030-01-02' })).isError).toBe(false)
    expect((await tool(writeToken, 'update_card', { cardId: archived.id, archived: true })).isError).toBe(false)

    expect((await tool(readToken, 'list_snoozed', { boardId: board.id })).json()).toEqual([
      { id: snoozed.id, columnId: todo!.id, column: todo!.title, title: 'Snoozed by an agent', snoozedUntil: '2030-01-02' },
    ])
    const archivedList = (await tool(readToken, 'list_archived', { boardId: board.id })).json()
    expect(archivedList).toEqual([expect.objectContaining({ id: archived.id, columnId: doing!.id, column: doing!.title, title: 'Archived by an agent' })])
    expect((await tool(readToken, 'get_card', { boardId: board.id, cardId: archived.id })).text).toMatch(/list_archived/)

    expect((await tool(writeToken, 'update_card', { cardId: snoozed.id, snoozedUntil: null })).isError).toBe(false)
    expect((await tool(writeToken, 'update_card', { cardId: archived.id, archived: false })).isError).toBe(false)
    expect((await tool(readToken, 'list_snoozed', { boardId: board.id })).json()).toEqual([])
    expect((await tool(readToken, 'list_archived', { boardId: board.id })).json()).toEqual([])
    const view = (await tool(readToken, 'get_board', { boardId: board.id })).json()
    const cardIds = view.columns.flatMap((c: { cards: { id: string }[] }) => c.cards.map(card => card.id))
    expect(cardIds).toEqual(expect.arrayContaining([snoozed.id, archived.id]))

    const bobRead = await bob.token(['read'])
    expect((await tool(bobRead, 'list_archived', { boardId: board.id })).isError).toBe(true)
    await Promise.all([snoozed.id, archived.id].map(cardId => alice.req(`/api/cards/${cardId}`, { method: 'DELETE' })))
  })

  it('reads the board activity feed as sentences, paged and since a time', async () => {
    const created = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Activity board', template: 'basic' } })
    const own = (await alice.req<BoardDetail>(`/api/boards/${created.data.id}`)).data
    try {
      const [first, second] = own.columns
      const card = (await alice.req<{ id: string }>(`/api/boards/${own.id}/cards`, { method: 'POST', body: { columnId: first!.id, title: 'Feed card' } })).data
      expect((await alice.req(`/api/cards/${card.id}/move`, { method: 'POST', body: { columnId: second!.id, aboveId: null, belowId: null } })).status).toBe(200)
      expect((await alice.req(`/api/cards/${card.id}/comments`, { method: 'POST', body: { body: 'Done here' } })).status).toBe(200)

      const all = (await tool(readToken, 'board_activity', { boardId: own.id })).json()
      expect(all.nextCursor).toBeNull()
      expect(all.items.map((a: { kind: string }) => a.kind)).toEqual(['commented', 'moved', 'created'])
      expect(all.items[1]).toMatchObject({ cardId: card.id, card: 'Feed card', actor: 'Alice', text: `moved this card from ${first!.title} to ${second!.title}` })

      // Paging: limit 2 leaves a cursor for the last entry.
      const page = (await tool(readToken, 'board_activity', { boardId: own.id, limit: 2 })).json()
      expect(page.items).toHaveLength(2)
      expect(page.nextCursor).toEqual(expect.any(String))
      const rest = (await tool(readToken, 'board_activity', { boardId: own.id, before: page.nextCursor })).json()
      expect(rest.items.map((a: { kind: string }) => a.kind)).toEqual(['created'])

      // since: only entries after it.
      const since = (await tool(readToken, 'board_activity', { boardId: own.id, since: all.items[1].at })).json()
      expect(since.items.map((a: { kind: string }) => a.kind)).toEqual(['commented'])
      expect((await tool(readToken, 'board_activity', { boardId: own.id, since: '2000-01-01' })).json().items).toHaveLength(3)

      const denied = await tool(await bob.token(['read']), 'board_activity', { boardId: own.id })
      expect(denied.isError).toBe(true)
      expect(denied.text).toMatch(/^404/)
    }
    finally {
      await alice.req(`/api/boards/${own.id}`, { method: 'DELETE' })
    }
  })

  it('writes through the REST routes with a write token, and a read token cannot', async () => {
    const [todo, doing] = board.columns
    const card = (await tool(writeToken, 'create_card', { boardId: board.id, columnId: todo!.id, title: 'Written by an agent' })).json()
    expect(card.title).toBe('Written by an agent')

    expect((await tool(writeToken, 'update_card', { cardId: card.id, priority: 'high', dueDate: '2030-01-02' })).isError).toBe(false)
    expect((await tool(writeToken, 'move_card', { cardId: card.id, columnId: doing!.id })).isError).toBe(false)
    expect((await tool(writeToken, 'add_comment', { cardId: card.id, body: 'Looks good' })).isError).toBe(false)
    const item = (await tool(writeToken, 'add_checklist_item', { cardId: card.id, text: 'Check it' })).json()
    const later = (await tool(writeToken, 'create_checklist', { cardId: card.id, name: 'Later' })).json()
    const laterItem = (await tool(writeToken, 'add_checklist_item', { cardId: card.id, checklistId: later.id, text: 'Then this' })).json()
    expect((await tool(writeToken, 'update_checklist_item', { itemId: item.id, done: true })).isError).toBe(false)

    const detail = (await tool(readToken, 'get_card', { boardId: board.id, cardId: card.id })).json()
    expect(detail).toMatchObject({ title: 'Written by an agent', priority: 'high', dueDate: '2030-01-02', column: doing!.title })
    expect(detail.comments[0]).toMatchObject({ author: 'Alice', body: 'Looks good' })

    // Comments: edit, react (seen marker), un-react and delete; the read token may not.
    const commentId = detail.comments[0].id
    expect((await tool(readToken, 'update_comment', { commentId, body: 'nope' })).isError).toBe(true)
    expect((await tool(writeToken, 'update_comment', { commentId, body: 'Looks great' })).json()).toMatchObject({ id: commentId, body: 'Looks great' })
    expect((await tool(writeToken, 'react_to_comment', { commentId, emoji: '👀' })).json()).toMatchObject([{ emoji: '👀', count: 1, mine: true }])
    const reacted = (await tool(readToken, 'get_card', { boardId: board.id, cardId: card.id })).json()
    expect(reacted.comments[0]).toMatchObject({ body: 'Looks great', reactions: [{ emoji: '👀', count: 1 }] })
    expect(reacted.comments[0].updatedAt).toBeDefined()
    expect((await tool(writeToken, 'react_to_comment', { commentId, emoji: '👀', remove: true })).json()).toEqual([])
    expect((await tool(writeToken, 'react_to_comment', { commentId, emoji: '🙃' })).isError).toBe(true)
    const extra = (await tool(writeToken, 'add_comment', { cardId: card.id, body: 'Status: running' })).json()
    expect((await tool(writeToken, 'delete_comment', { commentId: extra.id })).isError).toBe(false)
    expect((await tool(writeToken, 'delete_comment', { commentId: extra.id })).text).toMatch(/^404/)
    expect(detail.checklists).toEqual([
      { id: item.checklistId, name: 'Checklist', items: [{ id: item.id, text: 'Check it', done: true }] },
      { id: later.id, name: 'Later', items: [{ id: laterItem.id, text: 'Then this', done: false }] },
    ])

    // Checklist cleanup: delete an item, rename and delete a checklist; the read token may not.
    const spare = (await tool(writeToken, 'add_checklist_item', { cardId: card.id, checklistId: later.id, text: 'Not needed' })).json()
    expect((await tool(readToken, 'delete_checklist_item', { itemId: spare.id })).isError).toBe(true)
    expect((await tool(writeToken, 'delete_checklist_item', { itemId: spare.id })).isError).toBe(false)
    expect((await tool(writeToken, 'delete_checklist_item', { itemId: spare.id })).text).toMatch(/^404/)
    expect((await tool(readToken, 'update_checklist', { checklistId: later.id, name: 'Nope' })).isError).toBe(true)
    expect((await tool(writeToken, 'update_checklist', { checklistId: later.id, name: 'Afterwards' })).json()).toMatchObject({ id: later.id, name: 'Afterwards' })
    const renamed = (await tool(readToken, 'get_card', { boardId: board.id, cardId: card.id })).json()
    expect(renamed.checklists[1]).toEqual({ id: later.id, name: 'Afterwards', items: [{ id: laterItem.id, text: 'Then this', done: false }] })
    expect((await tool(readToken, 'delete_checklist', { checklistId: later.id })).isError).toBe(true)
    expect((await tool(writeToken, 'delete_checklist', { checklistId: later.id })).isError).toBe(false)
    expect((await tool(writeToken, 'delete_checklist', { checklistId: later.id })).text).toMatch(/^404/)
    const pruned = (await tool(readToken, 'get_card', { boardId: board.id, cardId: card.id })).json()
    expect(pruned.checklists.map((c: { id: string }) => c.id)).toEqual([item.checklistId])
    expect(detail.recentActivity.map((a: { kind: string }) => a.kind)).toEqual(expect.arrayContaining(['created', 'moved', 'commented']))

    // link_cards: the other card blocks this one, so get_card shows it as an incoming block.
    const blocker = (await tool(writeToken, 'create_card', { boardId: board.id, columnId: todo!.id, title: 'Do first' })).json()
    expect((await tool(writeToken, 'link_cards', { fromCardId: blocker.id, toCardId: card.id, kind: 'blocks' })).isError).toBe(false)
    const blocked = (await tool(readToken, 'get_card', { boardId: board.id, cardId: card.id })).json()
    expect(blocked.links).toEqual([expect.objectContaining({ kind: 'blocks', direction: 'in', card: expect.objectContaining({ id: blocker.id }) })])
    const cycle = await tool(writeToken, 'link_cards', { fromCardId: card.id, toCardId: blocker.id, kind: 'blocks' })
    expect(cycle.isError).toBe(true)
    expect(cycle.text).toMatch(/^409/)

    // Trash: delete_card moves a card to the trash, list_trash shows it, restore_card brings it back.
    const doomed = (await tool(writeToken, 'create_card', { boardId: board.id, columnId: todo!.id, title: 'Delete me' })).json()
    expect((await tool(writeToken, 'delete_card', { cardId: doomed.id })).isError).toBe(false)
    expect((await tool(readToken, 'get_card', { boardId: board.id, cardId: doomed.id })).text).toMatch(/^404/)
    // The snoozed/archived cards deleted above are in the trash too, so look at this card only.
    const trashed = () => tool(readToken, 'list_trash', { boardId: board.id }).then(r => r.json().filter((c: { id: string }) => c.id === doomed.id))
    expect(await trashed())
      .toEqual([expect.objectContaining({ id: doomed.id, title: 'Delete me', columnId: todo!.id, deletedBy: 'Alice' })])
    expect((await tool(writeToken, 'delete_card', { cardId: doomed.id })).text).toMatch(/^404/)
    expect((await tool(writeToken, 'restore_card', { cardId: doomed.id })).isError).toBe(false)
    expect((await tool(readToken, 'get_card', { boardId: board.id, cardId: doomed.id })).json()).toMatchObject({ title: 'Delete me' })
    expect(await trashed()).toEqual([])
    expect((await tool(writeToken, 'restore_card', { cardId: doomed.id })).text).toMatch(/^404/)

    // unlink_cards: removes it by the id get_card lists; read tokens do not get the tool.
    expect(await mcp(readToken, 'tools/list').then(r => r.body.result.tools.map((t: { name: string }) => t.name))).not.toContain('unlink_cards')
    const linkId = blocked.links[0].id
    expect((await tool(writeToken, 'unlink_cards', { linkId })).isError).toBe(false)
    expect((await tool(readToken, 'get_card', { boardId: board.id, cardId: card.id })).json().links).toEqual([])
    const unlinked = await tool(writeToken, 'unlink_cards', { linkId })
    expect(unlinked.isError).toBe(true)
    expect(unlinked.text).toMatch(/^404/)

    // Time entries: log, change, list in get_card, delete.
    const entry = (await tool(writeToken, 'log_time', { cardId: card.id, minutes: 30, spentOn: '2030-01-01', note: 'Review' })).json()
    expect(entry).toMatchObject({ minutes: 30, spentOn: '2030-01-01', note: 'Review', userName: 'Alice' })
    const other = (await tool(writeToken, 'log_time', { cardId: card.id, minutes: 15 })).json()
    expect((await tool(writeToken, 'update_time_entry', { entryId: entry.id, minutes: 45 })).json()).toMatchObject({ minutes: 45 })
    const timed = (await tool(readToken, 'get_card', { boardId: board.id, cardId: card.id })).json()
    expect(timed.timeMinutes).toBe(60)
    expect(timed.timeEntries).toEqual(expect.arrayContaining([
      { id: entry.id, user: 'Alice', minutes: 45, spentOn: '2030-01-01', note: 'Review' },
      expect.objectContaining({ id: other.id, minutes: 15 }),
    ]))
    expect((await tool(writeToken, 'delete_time_entry', { entryId: other.id })).isError).toBe(false)
    const gone = await tool(writeToken, 'delete_time_entry', { entryId: other.id })
    expect(gone.isError).toBe(true)
    expect(gone.text).toMatch(/^404/)
    expect((await tool(readToken, 'get_card', { boardId: board.id, cardId: card.id })).json().timeMinutes).toBe(45)

    // Write tools are not listed for read tokens, and calling one anyway fails.
    const refused = await mcp(readToken, 'tools/call', { name: 'create_card', arguments: { boardId: board.id, columnId: todo!.id, title: 'x' } })
    expect(refused.body.result?.isError ?? refused.body.error).toBeTruthy()

    // Validation errors from the route come back as tool errors.
    const bad = await tool(writeToken, 'update_card', { cardId: card.id, startDate: '2031-01-01' })
    expect(bad.isError).toBe(true)
    expect(bad.text).toMatch(/^400/)
  })
  it('edits board structure: columns, card tags, column tags, automations and the accent', async () => {
    const col = (await tool(writeToken, 'create_column', { boardId: board.id, title: 'Review' })).json()
    expect(col.title).toBe('Review')
    expect((await tool(writeToken, 'update_column', { columnId: col.id, color: '#ff0000', wipLimit: 3, aboveId: null, belowId: board.columns[0]!.id })).json())
      .toMatchObject({ color: '#ff0000', wipLimit: 3 })

    // sort_column takes every shown card of the column once, else 409.
    const sortCol = (await tool(writeToken, 'create_column', { boardId: board.id, title: 'Sorted' })).json()
    const ids: string[] = []
    for (const title of ['A', 'B', 'C']) ids.push((await tool(writeToken, 'create_card', { boardId: board.id, columnId: sortCol.id, title })).json().id)
    const reversed = [...ids].reverse()
    expect((await tool(writeToken, 'sort_column', { columnId: sortCol.id, cardIds: reversed })).json()).toEqual({ cardIds: reversed })
    const sorted = (await tool(writeToken, 'get_board', { boardId: board.id })).json().columns.find((c: { id: string }) => c.id === sortCol.id)
    expect(sorted.cards.map((c: { id: string }) => c.id)).toEqual(reversed)
    expect((await tool(writeToken, 'sort_column', { columnId: sortCol.id, cardIds: ids.slice(1) })).text).toMatch(/^409/)

    const tag = (await tool(writeToken, 'create_tag', { boardId: board.id, name: 'Agent' })).json()
    expect(tag.color).toMatch(/^#[0-9a-f]{6}$/)
    expect((await tool(writeToken, 'update_tag', { tagId: tag.id, color: '#00AA00' })).json()).toMatchObject({ name: 'Agent', color: '#00aa00' })

    const group = (await tool(writeToken, 'create_column_tag', { boardId: board.id, name: 'Flow', columnIds: [col.id] })).json()
    expect(group.columnIds).toEqual([col.id])
    const done = board.columns.at(-1)!.id
    expect((await tool(writeToken, 'update_column_tag', { columnTagId: group.id, color: '#123456', columnIds: [col.id, done] })).json().columnIds).toHaveLength(2)

    const me = board.members[0]!.userId
    const people = (await tool(writeToken, 'create_assignee_group', { boardId: board.id, name: 'Crew', userIds: [me] })).json()
    expect(people).toMatchObject({ name: 'Crew', userIds: [me] })
    expect((await tool(writeToken, 'update_assignee_group', { assigneeGroupId: people.id, name: 'Team A', userIds: [] })).json())
      .toMatchObject({ name: 'Team A', userIds: [] })

    const saved = (await tool(writeToken, 'create_saved_view', {
      boardId: board.id, name: 'Mine', view: 'list', columnTagId: group.id, filter: { tagIds: [tag.id], due: 'overdue' },
    })).json()
    expect(saved).toMatchObject({
      name: 'Mine', shared: false, view: 'list', groupBy: 'none', columnTagId: group.id,
      filter: { text: '', tagIds: [tag.id], assigneeIds: [], priorities: [], due: 'overdue', fields: {} },
    })
    // Only the given parts change, filter parts included.
    expect((await tool(writeToken, 'update_saved_view', { boardId: board.id, savedViewId: saved.id, name: 'Overdue', filter: { priorities: ['high', 'none'] } })).json())
      .toMatchObject({ name: 'Overdue', view: 'list', columnTagId: group.id, filter: { tagIds: [tag.id], due: 'overdue', priorities: ['high', 'none'] } })
    expect((await tool(writeToken, 'update_saved_view', { boardId: board.id, savedViewId: saved.id, columnTagId: null })).json().columnTagId).toBeNull()
    const shared = (await tool(writeToken, 'create_saved_view', { boardId: board.id, name: 'Team', shared: true, groupBy: 'assignee' })).json()
    expect(shared).toMatchObject({ shared: true, view: 'board', groupBy: 'assignee' })
    expect((await tool(writeToken, 'create_saved_view', { boardId: board.id, name: 'team', shared: true })).text).toMatch(/^409/)

    const auto = (await tool(writeToken, 'create_automation', { boardId: board.id, kind: 'tag_stale', days: 7, tagId: tag.id })).json()
    expect(auto).toMatchObject({ kind: 'tag_stale', days: 7, tagId: tag.id, active: true })
    expect((await tool(writeToken, 'update_automation', { automationId: auto.id, active: false })).json().active).toBe(false)
    const badAuto = await tool(writeToken, 'create_automation', { boardId: board.id, kind: 'tag_stale', days: 7 })
    expect(badAuto.isError).toBe(true)
    expect(badAuto.text).toMatch(/^400/)

    const rule = (await tool(writeToken, 'create_rule', { boardId: board.id, event: 'tag_added', eventTagId: tag.id, actions: { priority: 'high' } })).json()
    expect(rule).toMatchObject({ event: 'tag_added', eventTagId: tag.id, actions: { priority: 'high' }, active: true })
    expect((await tool(writeToken, 'update_rule', { ruleId: rule.id, active: false })).json().active).toBe(false)
    expect((await tool(writeToken, 'create_rule', { boardId: board.id, event: 'commented', actions: {} })).text).toMatch(/^400/)

    const tagRule = (await tool(writeToken, 'create_column_rule', { columnId: col.id, kind: 'apply_tag', tagId: tag.id, applyToExisting: false })).json()
    expect(tagRule).toMatchObject({ kind: 'apply_tag', tagId: tag.id })
    const mover = (await tool(writeToken, 'create_column_rule', { columnId: col.id, kind: 'assign_mover' })).json()
    expect(mover).toEqual({ id: expect.any(String), kind: 'assign_mover' })
    expect((await tool(writeToken, 'create_column_rule', { columnId: col.id, kind: 'mark_completed' })).json().kind).toBe('mark_completed')
    expect((await tool(writeToken, 'create_column_rule', { columnId: col.id, kind: 'set_due', dueDays: 3 })).json().dueDays).toBe(3)
    expect((await tool(writeToken, 'create_column_rule', { columnId: col.id, kind: 'set_due', dueDays: 5 })).text).toMatch(/^409/)
    expect((await tool(writeToken, 'create_column_rule', { columnId: col.id, kind: 'apply_tag' })).text).toMatch(/^400/)
    const listed = (await tool(writeToken, 'get_board', { boardId: board.id })).json().columns.find((c: { id: string }) => c.id === col.id)
    expect(listed.rules).toEqual(expect.arrayContaining([{ id: tagRule.id, kind: 'apply_tag', tagId: tag.id, tag: 'Agent' }, { id: mover.id, kind: 'assign_mover' }]))
    expect(listed.rules).toHaveLength(4)
    expect((await tool(writeToken, 'delete_column_rule', { ruleId: mover.id })).isError).toBe(false)
    expect((await tool(writeToken, 'delete_column_rule', { ruleId: mover.id })).text).toMatch(/^404/)

    expect((await tool(writeToken, 'set_board_accent', { boardId: board.id, accent: 'teal' })).isError).toBe(false)

    const card = (await tool(writeToken, 'create_card', { boardId: board.id, columnId: col.id, title: 'Scheduled' })).json()
    const action = (await tool(writeToken, 'schedule_card_action', { cardId: card.id, kind: 'remind', runOn: '2099-01-01', note: 'ping' })).json()
    expect(action).toMatchObject({ kind: 'remind', runOn: '2099-01-01', note: 'ping', cardId: card.id })
    expect((await tool(writeToken, 'update_card', { cardId: card.id, skipAutomations: true })).isError).toBe(false)

    const view = (await tool(readToken, 'get_board', { boardId: board.id })).json()
    expect(view.accent).toBe('teal')
    expect(view.columns[0]).toMatchObject({ id: col.id, color: '#ff0000', wipLimit: 3 })
    expect(view.tags).toContainEqual({ id: tag.id, name: 'Agent', color: '#00aa00' })
    expect(view.columnTags).toEqual([{ id: group.id, name: 'Flow', color: '#123456', columnIds: [col.id, done] }])
    expect(view.assigneeGroups).toEqual([{ id: people.id, name: 'Team A', userIds: [] }])
    expect(view.savedViews.map((v: { name: string }) => v.name)).toEqual(['Overdue', 'Team'])
    expect(view.automations).toEqual([expect.objectContaining({ id: auto.id, active: false })])
    expect(view.scheduledActions).toEqual([expect.objectContaining({ id: action.id })])
    expect(view.columns[0].cards[0]).toMatchObject({ id: card.id, skipAutomations: true })

    // Read tokens get none of these tools.
    const refused = await mcp(readToken, 'tools/call', { name: 'create_tag', arguments: { boardId: board.id, name: 'x' } })
    expect(refused.body.result?.isError ?? refused.body.error).toBeTruthy()
  })
  it('runs many tool calls in one batch, with references to earlier results', async () => {
    const [todo, doing] = board.columns
    const out = await tool(writeToken, 'batch', {
      calls: [
        { tool: 'create_card', arguments: { boardId: board.id, columnId: todo!.id, title: 'Batch one' } },
        { tool: 'create_card', arguments: { boardId: board.id, columnId: todo!.id, title: 'Batch two' } },
        { tool: 'add_checklist_item', arguments: { cardId: '$0.id', text: 'First step' } },
        { tool: 'move_card', arguments: { cardId: '$1.id', columnId: doing!.id } },
        { tool: 'update_card', arguments: { cardId: '$0.id', startDate: '2031-01-01', dueDate: '2030-01-01' } },
        { tool: 'add_comment', arguments: { cardId: '$4.id', body: 'never' } },
        { tool: 'update_card', arguments: { cardId: 'not-a-uuid' } },
        { tool: 'get_board', arguments: { boardId: board.id } },
      ],
    })
    expect(out.isError).toBe(true)
    const summary = out.json()
    expect(summary).toMatchObject({ succeeded: 5, failed: 3, skipped: 0 })
    const r = summary.results
    expect(r.map((x: { ok: boolean }) => x.ok)).toEqual([true, true, true, true, false, false, false, true])
    expect(r[2].result).toMatchObject({ text: 'First step', done: false })
    expect(r[4].error).toMatch(/^400/)
    expect(r[5].error).toMatch(/call 4 failed/)
    expect(r[6].error).toMatch(/^400 cardId/)
    const cards = r[7].result.columns.flatMap((c: { title: string, cards: { title: string }[] }) => c.cards.map(card => [c.title, card.title]))
    expect(cards).toEqual(expect.arrayContaining([[todo!.title, 'Batch one'], [doing!.title, 'Batch two']]))

    // stopOnError skips the rest; read tokens may batch read tools only.
    const stopped = (await tool(writeToken, 'batch', {
      stopOnError: true,
      calls: [{ tool: 'get_card', arguments: { boardId: board.id, cardId: randomUUID() } }, { tool: 'list_boards' }],
    })).json()
    expect(stopped).toMatchObject({ succeeded: 0, failed: 1, skipped: 1 })
    const reads = await tool(readToken, 'batch', { calls: [{ tool: 'list_boards' }, { tool: 'get_board', arguments: { boardId: board.id } }] })
    expect(reads.json()).toMatchObject({ succeeded: 2, failed: 0 })
    const refused = await mcp(readToken, 'tools/call', { name: 'batch', arguments: { calls: [{ tool: 'create_card', arguments: {} }] } })
    expect(refused.body.result?.isError ?? refused.body.error).toBeTruthy()
  })

  it('adds attachments and reads them back as text or image content', async () => {
    const card = (await tool(writeToken, 'create_card', { boardId: board.id, columnId: board.columns[0]!.id, title: 'Has files' })).json()
    const log = 'line one\nzweite Zeile ü\n'.repeat(3)
    const text = (await tool(writeToken, 'add_attachment', { cardId: card.id, name: 'build ü.log', text: log })).json()
    expect(text).toMatchObject({ name: 'build ü.log', contentType: 'text/plain; charset=utf-8', size: Buffer.byteLength(log) })

    // A 1x1 PNG sent as base64 with a wrong content type: the type is detected.
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    const image = (await tool(writeToken, 'add_attachment', { cardId: card.id, name: 'shot.png', contentBase64: png, contentType: 'text/plain' })).json()
    expect(image.contentType).toBe('image/png')
    const zip = (await tool(writeToken, 'add_attachment', { cardId: card.id, name: 'a.bin', contentBase64: Buffer.from([0, 1, 2, 255]).toString('base64') })).json()
    expect(zip.contentType).toBe('application/octet-stream')
    // Large files fit through the MCP body limit; above 10 MB they are refused.
    const big = Buffer.alloc(9 * 1024 * 1024, 7)
    expect((await tool(writeToken, 'add_attachment', { cardId: card.id, name: 'big.bin', contentBase64: big.toString('base64') })).json().size).toBe(big.length)
    const tooBig = Buffer.alloc(10 * 1024 * 1024 + 1, 7).toString('base64')
    expect((await tool(writeToken, 'add_attachment', { cardId: card.id, name: 'big.bin', contentBase64: tooBig })).text).toMatch(/^(400|413)/)

    expect((await tool(writeToken, 'add_attachment', { cardId: card.id, name: 'x', text: 'a', contentBase64: 'YQ==' })).text).toMatch(/^400/)
    expect((await tool(writeToken, 'add_attachment', { cardId: card.id, name: 'x' })).text).toMatch(/^400/)
    expect((await tool(readToken, 'add_attachment', { cardId: card.id, name: 'x', text: 'a' })).isError).toBe(true)

    const detail = (await tool(readToken, 'get_card', { boardId: board.id, cardId: card.id })).json()
    expect(detail.attachments).toHaveLength(4)
    expect(detail.attachments).toContainEqual(expect.objectContaining({ id: image.id, contentType: 'image/png' }))

    const read = (await tool(readToken, 'get_attachment', { attachmentId: text.id })).json()
    expect(read).toMatchObject({ kind: 'text', name: 'build ü.log', text: log, length: log.length })
    expect(read.truncated).toBeUndefined()
    const page = (await tool(readToken, 'get_attachment', { attachmentId: text.id, offset: 5, maxChars: 10 })).json()
    expect(page).toMatchObject({ text: log.slice(5, 15), truncated: true, nextOffset: 15 })

    const { body } = await mcp(readToken, 'tools/call', { name: 'get_attachment', arguments: { attachmentId: image.id } })
    expect(JSON.parse(body.result.content[0].text)).toMatchObject({ kind: 'image', contentType: 'image/png', name: 'shot.png' })
    expect(body.result.content[1]).toEqual({ type: 'image', mimeType: 'image/png', data: png })
    expect((await tool(readToken, 'get_attachment', { attachmentId: zip.id })).json()).toMatchObject({ kind: 'binary', size: 4 })

    // Not visible to Bob; unknown ids are 404; batch keeps the JSON part.
    expect((await tool(await bob.token(['read']), 'get_attachment', { attachmentId: text.id })).text).toMatch(/^404/)
    expect((await tool(readToken, 'get_attachment', { attachmentId: randomUUID() })).text).toMatch(/^404/)
    const batch = (await tool(readToken, 'batch', { calls: [{ tool: 'get_attachment', arguments: { attachmentId: image.id } }] })).json()
    expect(batch.results[0].result).toMatchObject({ kind: 'image', size: image.size })
  })

  it('works with a bot token on the bot\'s board, acting as the bot', async () => {
    const bot = (await alice.req<{ id: string }>(`/api/boards/${board.id}/bots`, { method: 'POST', body: { name: 'Claude', role: 'editor' } })).data
    const { token } = (await alice.req<{ token: string }>(`/api/bots/${bot.id}/tokens`, { method: 'POST', body: { name: 'agent', scopes: ['read', 'write'] } })).data

    const boards = (await tool(token, 'list_boards')).json()
    expect(boards.map((b: { id: string }) => b.id)).toEqual([board.id])
    const view = (await tool(token, 'get_board', { boardId: board.id })).json()
    expect(view.yourRole).toBe('editor')
    expect(view.members).toContainEqual({ userId: bot.id, name: 'Claude', bot: true, role: 'editor' })

    const card = (await tool(token, 'create_card', { boardId: board.id, columnId: board.columns[0]!.id, title: 'Filed by the bot' })).json()
    const detail = (await tool(token, 'get_card', { boardId: board.id, cardId: card.id })).json()
    expect(detail.recentActivity).toContainEqual(expect.objectContaining({ kind: 'created', actor: 'Claude' }))

    // Token usage: only bots log it; get_card adds it (totals per model) once there is some.
    expect(detail.tokenUsage).toBeUndefined()
    const usage = (await tool(token, 'log_token_usage', { cardId: card.id, model: 'claude-opus-5-5', inputTokens: 1200, outputTokens: 300, cacheReadTokens: 5000, costUsd: 0.25, note: 'run 1' })).json()
    expect(usage).toMatchObject({ userName: 'Claude', model: 'claude-opus-5-5', inputTokens: 1200, outputTokens: 300, cacheReadTokens: 5000, cacheWriteTokens: 0, costUsd: 0.25, note: 'run 1' })
    await tool(token, 'log_token_usage', { cardId: card.id, model: 'claude-opus-5-5', inputTokens: 800, outputTokens: 100 })
    await tool(token, 'log_token_usage', { cardId: card.id, model: 'claude-haiku-5-5', inputTokens: 10, outputTokens: 5, costUsd: 0.01 })
    const used = (await tool(token, 'get_card', { boardId: board.id, cardId: card.id })).json().tokenUsage
    expect(used.total).toEqual({ inputTokens: 2010, outputTokens: 405, cacheReadTokens: 5000, costUsd: 0.26 })
    expect(used.byModel).toEqual([
      { model: 'claude-opus-5-5', entries: 2, inputTokens: 2000, outputTokens: 400, cacheReadTokens: 5000, costUsd: 0.25 },
      { model: 'claude-haiku-5-5', entries: 1, inputTokens: 10, outputTokens: 5, costUsd: 0.01 },
    ])
    expect(used.entries).toHaveLength(3)
    // The board's cards carry the summed tokens and cost (column headers add them up).
    const boardCards = (await alice.req<{ cards: { id: string, tokens?: unknown }[] }>(`/api/boards/${board.id}`)).data.cards
    expect(boardCards.find(c => c.id === card.id)?.tokens).toEqual({ count: 2010 + 405 + 5000, costUsd: 0.26 })
    expect(boardCards.filter(c => c.id !== card.id).every(c => c.tokens === null)).toBe(true)
    // People cannot log it; the board owner deletes any entry.
    expect((await alice.req(`/api/cards/${card.id}/token-usage`, { method: 'POST', body: { inputTokens: 1 } })).status).toBe(403)
    expect((await alice.req(`/api/token-usage/${usage.id}`, { method: 'DELETE' })).status).toBe(200)
    const last = used.entries.find((e: { id: string }) => e.id !== usage.id)
    expect((await tool(token, 'delete_token_usage', { entryId: last.id })).isError).toBe(false)
    expect((await tool(token, 'get_card', { boardId: board.id, cardId: card.id })).json().tokenUsage.entries).toHaveLength(1)
    expect((await alice.req(`/api/bots/${bot.id}`, { method: 'DELETE' })).status).toBe(200)
  })

  it('reads and writes agent rules', async () => {
    const bot = (await alice.req<{ id: string }>(`/api/boards/${board.id}/bots`, { method: 'POST', body: { name: 'Worker', role: 'editor' } })).data
    const [todo, doing] = board.columns
    const rule = (await tool(writeToken, 'create_agent_rule', {
      boardId: board.id, name: 'Work on To do', botId: bot.id, event: 'card_created', columnId: todo!.id, instructions: 'Do the card.', comment: 'failure',
    })).json()
    expect(rule).toMatchObject({ name: 'Work on To do', botId: bot.id, event: 'card_created', columnId: todo!.id, tagId: null, comment: 'failure', settleSeconds: null, active: true })

    // Only the given fields change.
    const changed = (await tool(writeToken, 'update_agent_rule', { boardId: board.id, agentRuleId: rule.id, moveColumnId: doing!.id, settleSeconds: 30 })).json()
    expect(changed).toMatchObject({ name: 'Work on To do', instructions: 'Do the card.', columnId: todo!.id, moveColumnId: doing!.id, settleSeconds: 30, comment: 'failure' })
    const cleared = (await tool(writeToken, 'update_agent_rule', { boardId: board.id, agentRuleId: rule.id, columnId: null, instructions: 'New text.' })).json()
    expect(cleared).toMatchObject({ columnId: null, moveColumnId: doing!.id, instructions: 'New text.' })
    expect((await tool(writeToken, 'update_agent_rule', { boardId: board.id, agentRuleId: rule.id, active: false })).json().active).toBe(false)
    expect((await tool(writeToken, 'update_agent_rule', { boardId: board.id, agentRuleId: randomUUID(), name: 'x' })).text).toMatch(/^404/)

    // get_board lists them without instructions; list_agent_rules with them (read tokens too).
    const view = (await tool(readToken, 'get_board', { boardId: board.id })).json()
    const listed = view.agentRules.find((r: { id: string }) => r.id === rule.id)
    expect(listed).toMatchObject({ name: 'Work on To do', bot: 'Worker', active: false })
    expect(listed.instructions).toBeUndefined()
    expect((await tool(readToken, 'list_agent_rules', { boardId: board.id })).json()).toContainEqual(expect.objectContaining({ id: rule.id, instructions: 'New text.' }))
    expect((await mcp(readToken, 'tools/list')).body.result.tools.map((t: { name: string }) => t.name)).not.toContain('create_agent_rule')

    // Bob cannot change Alice's rules.
    const bobWrite = await bob.token(['read', 'write'])
    expect((await tool(bobWrite, 'update_agent_rule', { boardId: board.id, agentRuleId: rule.id, active: true })).text).toMatch(/^404/)
    expect((await alice.req(`/api/bots/${bot.id}`, { method: 'DELETE' })).status).toBe(200)
  })
  it('manages access groups as the board owner', async () => {
    // Own board with Bob as editor, so the other tests keep Bob outside Alice's board.
    const made = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Access board', template: 'basic' } })
    try {
      expect((await alice.req(`/api/boards/${made.data.id}/members`, { method: 'POST', body: { email: bob.email, role: 'editor' } })).status).toBe(200)
      const detail = (await alice.req<BoardDetail>(`/api/boards/${made.data.id}`)).data
      const [todo, doing] = detail.columns
      const tag = (await tool(writeToken, 'create_tag', { boardId: detail.id, name: 'Secret' })).json()
      const flow = (await tool(writeToken, 'create_column_tag', { boardId: detail.id, name: 'Flow', columnIds: [doing!.id] })).json()

      const group = (await tool(writeToken, 'create_access_group', {
        boardId: detail.id, name: 'Guests', userIds: [bob.id],
        access: { defaultAccess: 'read', columns: { [todo!.id]: 'edit' }, tags: { [tag.id]: 'none' }, columnTags: { [flow.id]: 'none' } },
      })).json()
      expect(group).toMatchObject({ name: 'Guests', userIds: [bob.id], access: { defaultAccess: 'read', columns: { [todo!.id]: 'edit' }, columnGroups: { [flow.id]: 'none' } } })

      const updated = (await tool(writeToken, 'update_access_group', { accessGroupId: group.id, name: 'Visitors', access: { defaultAccess: 'none' } })).json()
      expect(updated).toMatchObject({ name: 'Visitors', userIds: [bob.id], access: { defaultAccess: 'none', columns: {}, tags: {}, columnGroups: {} } })
      expect((await tool(writeToken, 'update_access_group', { accessGroupId: group.id, userIds: [] })).json().userIds).toEqual([])

      const view = (await tool(readToken, 'get_board', { boardId: detail.id })).json()
      expect(view.accessGroups).toEqual([{ id: group.id, name: 'Visitors', userIds: [], access: { defaultAccess: 'none', columns: {}, cards: {}, tags: {}, columnTags: {} } }])

      // Bob, an editor, neither sees nor changes them.
      const bobWrite = await bob.token(['read', 'write'])
      expect((await tool(bobWrite, 'get_board', { boardId: detail.id })).json().accessGroups).toBeUndefined()
      expect((await tool(bobWrite, 'update_access_group', { accessGroupId: group.id, name: 'Mine' })).text).toMatch(/^404/)
      expect((await tool(bobWrite, 'create_access_group', { boardId: detail.id, name: 'Mine', access: { defaultAccess: 'read' } })).isError).toBe(true)
      expect((await mcp(readToken, 'tools/list')).body.result.tools.map((t: { name: string }) => t.name)).not.toContain('create_access_group')
    }
    finally {
      await alice.req(`/api/boards/${made.data.id}`, { method: 'DELETE' })
    }
  })

  it('saves a card as a template and schedules it', async () => {
    const [todo, doing] = board.columns
    const card = (await tool(writeToken, 'create_card', { boardId: board.id, columnId: todo!.id, title: 'Weekly report' })).json()
    expect((await tool(readToken, 'save_as_template', { cardId: card.id })).isError).toBe(true)
    const template = (await tool(writeToken, 'save_as_template', { cardId: card.id, title: 'Report template' })).json()
    expect(template).toMatchObject({ title: 'Report template', columnId: todo!.id })

    const missing = await tool(writeToken, 'set_recurrence', { templateId: template.id, columnId: doing!.id, rule: 'weekly' })
    expect(missing.isError).toBe(true)
    expect(missing.text).toMatch(/^400/)
    // A normal card takes a schedule only with a due date; it then repeats when completed.
    expect((await tool(writeToken, 'set_recurrence', { templateId: card.id, columnId: doing!.id, rule: 'daily' })).text).toMatch(/^400 Repeating cards need a due date/)
    await tool(writeToken, 'update_card', { cardId: card.id, dueDate: '2030-01-07' })
    expect((await tool(writeToken, 'set_recurrence', { templateId: card.id, columnId: doing!.id, rule: 'daily', interval: 2 })).json()).toMatchObject({ templateId: card.id, dueInDays: null })
    const repeating = (await tool(readToken, 'get_card', { boardId: board.id, cardId: card.id })).json()
    expect(repeating).toMatchObject({ repeats: true, recurrence: { rule: 'daily', interval: 2, column: doing!.title } })
    expect(repeating.recurrence.nextRunAt.slice(0, 4)).toBe('2030')

    const rec = (await tool(writeToken, 'set_recurrence', { templateId: template.id, columnId: doing!.id, rule: 'weekly', weekdays: [5, 1], dueInDays: 2 })).json()
    expect(rec).toMatchObject({ templateId: template.id, columnId: doing!.id, rule: 'weekly', interval: 1, weekdays: [1, 5], dueInDays: 2, active: true })
    expect(rec.nextRunAt).toBeTruthy()

    const view = (await tool(readToken, 'get_board', { boardId: board.id })).json()
    expect(view.templates).toContainEqual(expect.objectContaining({
      id: template.id, title: 'Report template', column: todo!.title,
      recurrence: expect.objectContaining({ rule: 'weekly', weekdays: [1, 5], column: doing!.title }),
    }))

    // Copying it with create_card still works.
    const copy = (await tool(writeToken, 'create_card', { boardId: board.id, columnId: doing!.id, templateId: template.id })).json()
    expect(copy).toMatchObject({ title: 'Report template', columnId: doing!.id })

    expect((await tool(writeToken, 'remove_recurrence', { templateId: template.id })).isError).toBe(false)
    expect((await tool(writeToken, 'remove_recurrence', { templateId: template.id })).text).toMatch(/^404/)
    const after = (await tool(readToken, 'get_board', { boardId: board.id })).json()
    expect(after.templates.find((t: { id: string }) => t.id === template.id).recurrence).toBeUndefined()
  })

  it('creates, copies, exports and imports boards; limited tokens cannot create', async () => {
    const made: string[] = []
    try {
      const teams = (await tool(readToken, 'list_teams')).json()
      expect(Array.isArray(teams)).toBe(true)
      expect((await tool(readToken, 'list_boards')).json()).toContainEqual(expect.objectContaining({ id: board.id, teamId: null }))

      const created = (await tool(writeToken, 'create_board', { name: 'MCP made', template: 'scrum' })).json()
      made.push(created.id)
      expect(created.name).toBe('MCP made')
      const view = (await tool(writeToken, 'get_board', { boardId: created.id })).json()
      expect(view.columns.map((c: { title: string }) => c.title)).toContain('Sprint')
      const card = (await tool(writeToken, 'create_card', { boardId: created.id, columnId: view.columns[0].id, title: 'Carry me' })).json()

      const copy = (await tool(writeToken, 'copy_board', { boardId: created.id, name: 'MCP copy', include: { cards: false } })).json()
      made.push(copy.id)
      const copyView = (await tool(writeToken, 'get_board', { boardId: copy.id })).json()
      expect(copyView.columns).toHaveLength(view.columns.length)
      expect(copyView.columns.flatMap((c: { cards: unknown[] }) => c.cards)).toHaveLength(0)
      expect((await tool(writeToken, 'copy_board', { boardId: created.id, name: 'Bad', include: { nope: true } })).isError).toBe(true)

      // A small export comes back whole; a small maxChars pages it.
      const exported = (await tool(readToken, 'export_board', { boardId: created.id })).json()
      expect(exported).toMatchObject({ version: 1, name: 'MCP made' })
      expect(exported.cards.map((c: { title: string }) => c.title)).toEqual(['Carry me'])
      const whole = JSON.stringify(exported)
      let text = ''
      let offset: number | undefined = 0
      while (offset !== undefined) {
        const page = (await tool(readToken, 'export_board', { boardId: created.id, offset, maxChars: 500 })).json()
        expect(page.length).toBe(whole.length)
        text += page.text
        offset = page.nextOffset
      }
      expect(JSON.parse(text)).toEqual({ ...exported, exportedAt: JSON.parse(text).exportedAt })
      const csv = (await tool(readToken, 'export_board', { boardId: created.id, format: 'csv' })).json()
      expect(csv.text).toContain('Carry me')

      const preview = (await tool(writeToken, 'import_board', { name: 'MCP import', data: exported, dryRun: true })).json()
      expect(preview).toMatchObject({ id: null, counts: { cards: 1 } })
      const imported = (await tool(writeToken, 'import_board', { name: 'MCP import', data: exported })).json()
      made.push(imported.id)
      const importedView = (await tool(writeToken, 'get_board', { boardId: imported.id })).json()
      expect(importedView.columns.flatMap((c: { cards: { title: string }[] }) => c.cards.map(x => x.title))).toEqual(['Carry me'])
      const fromCsv = (await tool(writeToken, 'import_board', { name: 'MCP csv', data: 'Title,Status\nFrom CSV,Doing\n' })).json()
      made.push(fromCsv.id)
      expect(fromCsv.counts.cards).toBe(1)

      // Read tokens do not see the write tools; board-limited tokens cannot create boards.
      const names = (await mcp(readToken, 'tools/list')).body.result.tools.map((t: { name: string }) => t.name)
      expect(names).toContain('export_board')
      expect(names).not.toContain('create_board')
      const limited = (await alice.req<{ token: string }>('/api/account/tokens', { method: 'POST', body: { name: 'limited', scopes: ['read', 'write'], boardIds: [created.id] } })).data.token
      expect((await tool(limited, 'create_board', { name: 'Nope' })).text).toMatch(/^403/)
      expect((await tool(limited, 'copy_board', { boardId: created.id, name: 'Nope' })).text).toMatch(/^403/)
      expect(card.id).toBeTruthy()
    }
    finally {
      for (const b of made) await alice.req(`/api/boards/${b}`, { method: 'DELETE' })
    }
  })

  it('creates custom fields, changes them and sets card values', async () => {
    const size = (await tool(writeToken, 'create_field', {
      boardId: board.id, name: 'Size', kind: 'select', showOnCard: true,
      options: [{ label: 'Small', color: '#22c55e' }, { label: 'Large' }],
    })).json()
    expect(size).toMatchObject({ name: 'Size', kind: 'select', showOnCard: true })
    const [small, large] = size.options
    expect(small).toMatchObject({ label: 'Small', color: '#22c55e' })
    expect(large.color).toMatch(/^#[0-9a-f]{6}$/)
    const notes = (await tool(writeToken, 'create_field', { boardId: board.id, name: 'Notes', kind: 'text' })).json()

    const card = (await tool(writeToken, 'create_card', { boardId: board.id, columnId: board.columns[0]!.id, title: 'Fielded' })).json()
    expect((await tool(writeToken, 'set_field_value', { cardId: card.id, fieldId: size.id, value: large.id })).json()).toEqual({ value: large.id })
    expect((await tool(writeToken, 'set_field_value', { cardId: card.id, fieldId: notes.id, value: 'hi' })).isError).toBe(false)
    // A label is not an option id.
    expect((await tool(writeToken, 'set_field_value', { cardId: card.id, fieldId: size.id, value: 'Large' })).text).toMatch(/^400/)

    const view = (await tool(readToken, 'get_board', { boardId: board.id })).json()
    expect(view.fields).toContainEqual({ id: size.id, name: 'Size', kind: 'select', showOnCard: true, options: [small, large] })
    expect(view.fields).toContainEqual({ id: notes.id, name: 'Notes', kind: 'text', showOnCard: false })
    const fieldsOf = (v: any) => v.columns.flatMap((c: any) => c.cards).find((c: any) => c.id === card.id).fields
    expect(fieldsOf(view)).toEqual({ Size: 'Large', Notes: 'hi' })

    // Renaming an option without a colour keeps its colour; dropping Small keeps the card's Large.
    const updated = (await tool(writeToken, 'update_field', {
      boardId: board.id, fieldId: size.id, name: 'T-shirt', showOnCard: false,
      options: [{ id: large.id, label: 'Big' }, { label: 'Medium', color: '#0000ff' }],
    })).json()
    expect(updated).toMatchObject({ name: 'T-shirt', showOnCard: false })
    expect(updated.options).toEqual([{ id: large.id, label: 'Big', color: large.color }, expect.objectContaining({ label: 'Medium', color: '#0000ff' })])
    expect((await tool(writeToken, 'update_field', { boardId: board.id, fieldId: notes.id, aboveId: null, belowId: size.id })).isError).toBe(false)

    const after = (await tool(readToken, 'get_board', { boardId: board.id })).json()
    expect(after.fields.map((f: { id: string }) => f.id).slice(0, 2)).toEqual([notes.id, size.id])
    expect(fieldsOf(after)).toEqual({ 'T-shirt': 'Big', 'Notes': 'hi' })

    expect((await tool(writeToken, 'set_field_value', { cardId: card.id, fieldId: notes.id, value: null })).json()).toEqual({ value: null })
    expect((await tool(readToken, 'set_field_value', { cardId: card.id, fieldId: notes.id, value: 'x' })).isError).toBe(true)
  })

  it('lists buttons in get_board and runs them', async () => {
    const [todo, doing, done] = board.columns
    const make = async (body: Record<string, unknown>) => (await alice.req<{ id: string }>(`/api/boards/${board.id}/buttons`, { method: 'POST', body })).data
    const start = await make({ scope: 'card', name: 'Start', shared: true, tooltip: 'Take it', columnIds: [todo!.id], steps: [{ kind: 'move', columnId: doing!.id }, { kind: 'setPriority', priority: 'high' }] })
    const sweep = await make({ scope: 'board', name: 'Sweep', shared: true, steps: [{ kind: 'moveColumnCards', from: doing!.id, to: done!.id }] })

    const view = (await tool(readToken, 'get_board', { boardId: board.id })).json()
    expect(view.buttons).toEqual(expect.arrayContaining([
      { id: start.id, name: 'Start', scope: 'card', shared: true, tooltip: 'Take it', columnIds: [todo!.id], steps: [{ kind: 'move', columnId: doing!.id }, { kind: 'setPriority', priority: 'high' }] },
      { id: sweep.id, name: 'Sweep', scope: 'board', shared: true, steps: [{ kind: 'moveColumnCards', from: doing!.id, to: done!.id }] },
    ]))

    const card = (await tool(writeToken, 'create_card', { boardId: board.id, columnId: todo!.id, title: 'Buttoned' })).json()
    expect((await tool(readToken, 'run_button', { buttonId: start.id, cardId: card.id })).isError).toBe(true)
    expect((await tool(writeToken, 'run_button', { buttonId: start.id })).text).toMatch(/^400/)
    expect((await tool(writeToken, 'run_button', { buttonId: start.id, cardId: card.id })).json()).toEqual({ skipped: 0 })
    const moved = (await alice.req<BoardDetail>(`/api/boards/${board.id}`)).data.cards.find(c => c.id === card.id)!
    expect(moved).toMatchObject({ columnId: doing!.id, priority: 'high' })
    // Now in Doing, where Start is not offered.
    expect((await tool(writeToken, 'run_button', { buttonId: start.id, cardId: card.id })).text).toMatch(/^409/)

    expect((await tool(writeToken, 'run_button', { buttonId: sweep.id })).json()).toEqual({ skipped: 0 })
    expect((await alice.req<BoardDetail>(`/api/boards/${board.id}`)).data.cards.find(c => c.id === card.id)!.columnId).toBe(done!.id)
  })

  it('serves boards, cards and my work as resources, for read tokens too', async () => {
    const init = await mcp(readToken, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    expect(init.body.result.capabilities).toMatchObject({ resources: {}, prompts: {} })

    const listed = (await mcp(readToken, 'resources/list')).body.result.resources as { uri: string, name: string }[]
    expect(listed).toEqual(expect.arrayContaining([
      expect.objectContaining({ uri: 'kanso://boards' }),
      expect.objectContaining({ uri: 'kanso://my-work' }),
      expect.objectContaining({ uri: `kanso://boards/${board.id}`, name: 'Agent board' }),
    ]))
    const templates = (await mcp(readToken, 'resources/templates/list')).body.result.resourceTemplates.map((t: { uriTemplate: string }) => t.uriTemplate)
    expect(templates).toEqual(expect.arrayContaining(['kanso://boards/{boardId}', 'kanso://boards/{boardId}/cards/{cardId}']))

    const read = async (uri: string, token = readToken) => (await mcp(token, 'resources/read', { uri })).body
    const boards = await read('kanso://boards')
    expect(JSON.parse(boards.result.contents[0].text)).toContainEqual(expect.objectContaining({ id: board.id, role: 'owner' }))

    const view = await read(`kanso://boards/${board.id}`)
    expect(view.result.contents[0]).toMatchObject({ uri: `kanso://boards/${board.id}`, mimeType: 'application/json' })
    expect(JSON.parse(view.result.contents[0].text)).toEqual((await tool(readToken, 'get_board', { boardId: board.id })).json())

    const card = (await tool(writeToken, 'create_card', { boardId: board.id, columnId: board.columns[0]!.id, title: 'Resource card' })).json()
    const cardView = JSON.parse((await read(`kanso://boards/${board.id}/cards/${card.id}`)).result.contents[0].text)
    expect(cardView).toMatchObject({ id: card.id, title: 'Resource card', column: board.columns[0]!.title })

    const work = JSON.parse((await read('kanso://my-work')).result.contents[0].text)
    expect(work.cards.map((c: { id: string }) => c.id)).toContain(card.id)

    // Bob does not see Alice's board: a resource-not-found error, and it is not listed.
    const bobRead = await bob.token(['read'])
    expect((await read(`kanso://boards/${board.id}`, bobRead)).error).toMatchObject({ code: -32002, message: expect.stringMatching(/404/) })
    expect((await read(`kanso://boards/${board.id}/cards/${card.id}`, bobRead)).error.code).toBe(-32002)
    const bobListed = (await mcp(bobRead, 'resources/list')).body.result.resources.map((r: { uri: string }) => r.uri)
    expect(bobListed).not.toContain(`kanso://boards/${board.id}`)
  })

  it('offers triage_board and standup prompts with the data embedded', async () => {
    const names = (await mcp(readToken, 'prompts/list')).body.result.prompts.map((p: { name: string }) => p.name)
    expect(names).toEqual(expect.arrayContaining(['triage_board', 'standup']))

    const completion = await mcp(readToken, 'completion/complete', { ref: { type: 'ref/prompt', name: 'triage_board' }, argument: { name: 'boardId', value: 'agent' } })
    expect(completion.body.result.completion.values).toContain(board.id)

    const triage = (await mcp(readToken, 'prompts/get', { name: 'triage_board', arguments: { boardId: board.id, focus: 'the To do column' } })).body.result
    expect(triage.messages[0].content).toMatchObject({ type: 'resource', resource: { uri: `kanso://boards/${board.id}`, mimeType: 'application/json' } })
    expect(JSON.parse(triage.messages[0].content.resource.text).id).toBe(board.id)
    expect(triage.messages[1].content.text).toContain('Agent board')
    expect(triage.messages[1].content.text).toContain('Focus on: the To do column.')

    const card = (await tool(writeToken, 'create_card', { boardId: board.id, columnId: board.columns[0]!.id, title: 'Standup card' })).json()
    const standup = (await mcp(readToken, 'prompts/get', { name: 'standup', arguments: { boardId: board.id } })).body.result
    expect(standup.messages[0].content.resource.uri).toBe('kanso://my-work')
    expect(JSON.parse(standup.messages[0].content.resource.text).cards.map((c: { id: string }) => c.id)).toContain(card.id)
    expect(standup.messages[1].content.text).toContain('"Agent board"')
    expect((await mcp(readToken, 'prompts/get', { name: 'standup', arguments: {} })).body.result.messages).toHaveLength(2)

    const bobRead = await bob.token(['read'])
    expect((await mcp(bobRead, 'prompts/get', { name: 'triage_board', arguments: { boardId: board.id } })).body.error.code).toBe(-32002)
  })
})

describe('teams and members', () => {
  it('lists teams and adds/removes board members, never inviting unknown emails', async () => {
    const names = (token: string) => mcp(token, 'tools/list').then(r => r.body.result.tools.map((t: { name: string }) => t.name) as string[])
    expect(await names(readToken)).toEqual(expect.arrayContaining(['list_teams', 'get_team']))
    expect(await names(readToken)).not.toContain('add_board_member')
    expect(await names(writeToken)).toEqual(expect.arrayContaining(['add_board_member', 'remove_board_member']))

    const carol = await signUp('Carol')
    // Carol shares nothing with Alice yet: not addable, and no invite is recorded for him or an unknown email.
    const unknown = `nobody-${randomUUID()}@mcp.test`
    for (const email of [carol.email, unknown]) {
      const refused = await tool(writeToken, 'add_board_member', { boardId: board.id, email, role: 'viewer' })
      expect(refused.text).toMatch(/^404/)
    }
    const before = (await alice.req<BoardDetail>(`/api/boards/${board.id}`)).data
    expect(before.invites).toEqual([])
    expect(before.members.map(m => m.userId)).not.toContain(carol.id)

    // A team makes Carol someone Alice works with.
    const team = (await alice.req<{ id: string }>('/api/teams', { method: 'POST', body: { name: 'Agent team' } })).data
    try {
      expect((await alice.req(`/api/teams/${team.id}/members`, { method: 'POST', body: { email: carol.email, role: 'viewer' } })).status).toBe(200)
      const teams = (await tool(readToken, 'list_teams')).json()
      expect(teams).toContainEqual({
        id: team.id, name: 'Agent team', role: 'owner', invites: 0,
        members: expect.arrayContaining([expect.objectContaining({ userId: carol.id, email: carol.email, role: 'viewer' })]),
      })
      const detail = (await tool(readToken, 'get_team', { teamId: team.id })).json()
      expect(detail).toMatchObject({ id: team.id, role: 'owner', boards: [], invites: [] })
      expect(detail.members.map((m: { userId: string }) => m.userId).sort()).toEqual([alice.id, carol.id].sort())
      expect((await tool(await carol.token(['read']), 'get_team', { teamId: team.id })).json().role).toBe('viewer')

      expect((await tool(readToken, 'add_board_member', { boardId: board.id, email: carol.email, role: 'editor' })).isError).toBe(true)
      expect((await tool(writeToken, 'add_board_member', { boardId: board.id, email: carol.email, role: 'editor' })).json()).toEqual({ userId: carol.id, role: 'editor' })
      expect((await tool(writeToken, 'add_board_member', { boardId: board.id, email: carol.email.toUpperCase(), role: 'commenter' })).json()).toEqual({ userId: carol.id, role: 'commenter' })
      const view = (await tool(readToken, 'get_board', { boardId: board.id })).json()
      expect(view.members).toContainEqual(expect.objectContaining({ userId: carol.id, role: 'commenter' }))

      // Carol is not an owner: she cannot add people, only leave.
      const carolWrite = await carol.token(['read', 'write'])
      expect((await tool(carolWrite, 'add_board_member', { boardId: board.id, email: alice.email, role: 'viewer' })).text).toMatch(/^403/)
      expect((await tool(writeToken, 'remove_board_member', { boardId: board.id, userId: carol.id })).json()).toEqual({ ok: true })
      expect((await tool(writeToken, 'remove_board_member', { boardId: board.id, userId: carol.id })).text).toMatch(/^404/)
      expect((await alice.req<BoardDetail>(`/api/boards/${board.id}`)).data.members.map(m => m.userId)).not.toContain(carol.id)
    }
    finally {
      await alice.req(`/api/teams/${team.id}`, { method: 'DELETE' })
    }
  })
})

describe('board bots', () => {
  /** A bot on the board and a read+write token for it, made through the DB functions as the owner (Bots 1/4). */
  async function botToken(name: string) {
    const token = `kb_${randomBytes(32).toString('base64url')}`
    const hash = createHash('sha256').update(token).digest('hex')
    const bot = await appDb.begin(async (sql) => {
      await sql`select set_config('app.user_id', ${alice.id}, true)`
      const [{ id }] = await sql`select app.create_board_bot(${board.id}, ${name}, 'editor') as id` as any
      await sql`select app.create_bot_token(${id}, 'agent', ${['read', 'write']}, null, ${hash}, ${token.slice(0, 10)})`
      return id as string
    })
    return { bot: bot as string, token }
  }

  it('a bot polls list_notifications for mentions and assignments and marks them read', async () => {
    const { bot, token } = await botToken('Helper')
    const col = board.columns[0]!.id
    const card = (await tool(writeToken, 'create_card', { boardId: board.id, columnId: col, title: 'For the agent' })).json()
    expect((await tool(writeToken, 'add_comment', { cardId: card.id, body: `@[Helper](user:${bot}) can you take this?` })).isError).toBe(false)
    expect((await tool(writeToken, 'update_card', { cardId: card.id, assigneeIds: [bot] })).isError).toBe(false)

    const inbox = (await tool(token, 'list_notifications')).json()
    const mine = inbox.items.filter((n: { cardId: string }) => n.cardId === card.id)
    expect(mine.map((n: { activity: { kind: string } }) => n.activity.kind).sort()).toEqual(['assigned', 'commented'])
    expect(mine.find((n: { activity: { kind: string } }) => n.activity.kind === 'commented').activity.data.mentions).toEqual([bot])
    expect(inbox.unread).toBe(2)

    // The bot answers; it does not start watching the card, so Alice's next comment does not reach it.
    expect((await tool(token, 'add_comment', { cardId: card.id, body: 'On it.' })).isError).toBe(false)
    expect(await ownerDb`select 1 from card_watchers where user_id = ${bot}`).toHaveLength(0)

    // watch_card makes it follow the card explicitly: Alice's next comment reaches it; unwatch_card stops that.
    expect((await tool(token, 'watch_card', { cardId: card.id })).json()).toEqual({ watching: true })
    expect((await tool(token, 'watch_card', { cardId: card.id })).json()).toEqual({ watching: true })
    expect((await tool(token, 'get_card', { boardId: board.id, cardId: card.id })).json()).toMatchObject({ watching: true, watchers: expect.arrayContaining(['Helper']) })
    await tool(writeToken, 'update_card', { cardId: card.id, assigneeIds: [] })
    expect((await tool(writeToken, 'add_comment', { cardId: card.id, body: 'Anyone?' })).isError).toBe(false)
    expect((await tool(token, 'list_notifications')).json().unread).toBe(3)
    expect((await tool(token, 'unwatch_card', { cardId: card.id })).json()).toEqual({ watching: false })
    expect((await tool(token, 'unwatch_card', { cardId: card.id })).json()).toEqual({ watching: false })
    expect((await tool(writeToken, 'add_comment', { cardId: card.id, body: 'Still there?' })).isError).toBe(false)
    expect((await tool(token, 'list_notifications')).json().unread).toBe(3)
    expect((await tool(token, 'watch_card', { cardId: '00000000-0000-4000-8000-000000000000' })).text).toMatch(/^404/)

    expect((await tool(token, 'mark_notifications_read', { notificationIds: [mine[0].id] })).json()).toEqual({ updated: 1 })
    expect((await tool(token, 'list_notifications')).json().unread).toBe(2)
    expect((await tool(token, 'mark_notifications_read')).json()).toEqual({ updated: 2 })
    expect((await tool(token, 'list_notifications')).json().unread).toBe(0)

    // watch_column: a card moved into the column reaches the bot; get_board marks the column.
    const target = board.columns.at(-1)!.id
    expect((await tool(token, 'watch_column', { columnId: target })).json()).toEqual({ watching: true })
    expect((await tool(token, 'get_board', { boardId: board.id })).json().columns.find((c: { id: string }) => c.id === target).watching).toBe(true)
    expect((await tool(writeToken, 'move_card', { cardId: card.id, columnId: target })).isError).toBe(false)
    const arrived = (await tool(token, 'list_notifications')).json()
    expect(arrived.unread).toBe(1)
    expect(arrived.items[0].activity.kind).toBe('moved')
    expect((await tool(token, 'unwatch_column', { columnId: target })).json()).toEqual({ watching: false })
    expect((await tool(token, 'get_board', { boardId: board.id })).json().columns.find((c: { id: string }) => c.id === target).watching).toBeUndefined()
    expect((await tool(token, 'mark_notifications_read')).json()).toEqual({ updated: 1 })
    // Someone else's notification is not found for the bot.
    const [other] = await ownerDb`select id from notifications where user_id <> ${bot} limit 1`
    if (other) expect((await tool(token, 'mark_notifications_read', { notificationIds: [other.id] })).text).toMatch(/^404/)
  })
  it('a bot sets itself a reminder with add_reminder, gets it as a notification and deletes another', async () => {
    const { bot, token } = await botToken('Reminder')
    const card = (await tool(writeToken, 'create_card', { boardId: board.id, columnId: board.columns[0]!.id, title: 'Check again later' })).json()
    expect((await tool(writeToken, 'update_card', { cardId: card.id, dueDate: '2099-06-01' })).isError).toBe(false)

    const soon = (await tool(token, 'add_reminder', { cardId: card.id, inMinutes: 60, note: 'Look again' })).json()
    expect(Date.parse(soon.remindAt) - Date.now()).toBeGreaterThan(55 * 60_000)
    const due = (await tool(token, 'add_reminder', { cardId: card.id, beforeDueDays: 1, time: '09:00' })).json()
    expect(due).toMatchObject({ beforeDueDays: 1, dueTime: '09:00', timeZone: 'UTC', remindAt: '2099-05-31T09:00:00.000Z' })
    const at = (await tool(token, 'add_reminder', { cardId: card.id, at: '2099-01-01T08:00:00+01:00' })).json()
    expect(at.remindAt).toBe('2099-01-01T07:00:00.000Z')

    // Exactly one way to give the time; a passed time is refused by the route.
    expect((await tool(token, 'add_reminder', { cardId: card.id })).text).toMatch(/^400/)
    expect((await tool(token, 'add_reminder', { cardId: card.id, inMinutes: 5, at: '2099-01-01T08:00:00Z' })).text).toMatch(/^400/)
    expect((await tool(token, 'add_reminder', { cardId: card.id, beforeDueDays: 1 })).text).toMatch(/^400/)
    expect((await tool(token, 'add_reminder', { cardId: card.id, at: '2000-01-01T00:00:00Z' })).text).toMatch(/^400/)

    // get_card lists only the caller's own reminders.
    const mine = (await tool(token, 'get_card', { boardId: board.id, cardId: card.id })).json().reminders
    expect(mine.map((r: { id: string }) => r.id).sort()).toEqual([soon.id, due.id, at.id].sort())
    expect(mine).toContainEqual({ id: soon.id, remindAt: soon.remindAt, note: 'Look again' })
    expect(mine).toContainEqual({ id: due.id, remindAt: due.remindAt, beforeDueDays: 1, time: '09:00', timeZone: 'UTC' })
    expect((await tool(readToken, 'get_card', { boardId: board.id, cardId: card.id })).json().reminders).toEqual([])
    expect((await tool(writeToken, 'delete_reminder', { reminderId: soon.id })).text).toMatch(/^404/)

    // delete_reminder removes one; a second delete is 404.
    expect((await tool(token, 'delete_reminder', { reminderId: at.id })).isError).toBe(false)
    expect((await tool(token, 'delete_reminder', { reminderId: at.id })).text).toMatch(/^404/)

    // Once due, the reminder reaches the bot's inbox.
    await ownerDb`update card_reminders set remind_at = now() - interval '1 minute' where id = ${soon.id}`
    await authDb`select * from app.run_card_reminders(${board.id})`
    const inbox = (await tool(token, 'list_notifications')).json()
    const reminder = inbox.items.find((n: { cardId: string }) => n.cardId === card.id)
    expect(reminder.activity).toMatchObject({ kind: 'reminder', data: { user_id: bot, note: 'Look again' } })
  })
})
