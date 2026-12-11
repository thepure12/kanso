// HTTP API tests: starts the app (built once by build.ts) and talks to it as two signed-in
// users. Needs the migrated database, like the db tests.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { url } from '@nuxt/test-utils/e2e'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AccessGroup, AssigneeGroup, Attachment, BoardActivityPage, BoardAutomation, BoardDetail, BoardRule, BoardField, BoardSummary, Card, CardDetail, CardLink, Checklist, ChecklistItem, CardRecurrence, CardReminder, Column, ColumnGroup, ColumnRule, SavedView, ScheduledCardAction, SnoozedCard, Comment, Person, TeamDetail, TimeEntry, TrashedCard } from '#shared/types/board'
import type { Inbox } from '#shared/types/notifications'
import type { AdminUser, AuditLogPage, InstanceSettings } from '#shared/types/admin'
import type { Account, AccountSession } from '#shared/types/account'
import type { SearchResults } from '#shared/types/search'
import type { MyWork, MyWorkOptions, MyWorkPanel } from '#shared/types/myWork'
import { DIGESTS_MAX, type Digest, type DigestRun, type DigestRunSummary, type HomeDigest } from '../../shared/digests'
import { signEmailToken } from '../../server/utils/emailToken'
import { base32Decode, totpCode, totpStep } from '../../server/utils/totp'
import { setupApi } from './server'

// A fresh admin opens sign-up for the run (settings restored afterwards);
// confirmation links go to the log instead of SMTP.
const adminEmail = `admin-${randomUUID()}@api.test`
await setupApi({ NUXT_ADMIN_EMAIL: adminEmail, NUXT_MAIL_SMTP_URL: '', NUXT_MAIL_LOG_LINKS: 'true' })

// test-utils sets its context per test only, so nested beforeAll hooks cannot use
// its fetch(); capture the server URL once and use the global fetch.
let base = ''
beforeAll(() => { base = url('/').replace(/\/$/, '') })
const fetch = (path: string, init?: RequestInit) => globalThis.fetch(base + path, init)
// Looks up user ids to mint confirmation tokens, as the kanban_auth role.
const authDb = postgres(process.env.NUXT_AUTH_DATABASE_URL!, { onnotice: () => {} })
// Removes the run's admin afterwards, so it does not linger in the dev database.
const ownerDb = postgres(process.env.MIGRATION_DATABASE_URL!, { onnotice: () => {} })

interface Res<T> { status: number, data: T, headers: Headers }

/**
 * Cookie jar update: Set-Cookie values replace cookies of the same name and
 * keep the rest (page responses also set the i18n locale cookie).
 */
function mergeCookies(jar: string, set: string[]): string {
  const cookies = new Map(jar ? jar.split('; ').map(c => [c.slice(0, c.indexOf('=')), c] as const) : [])
  for (const c of set) {
    const pair = c.split(';')[0]!
    const name = pair.slice(0, pair.indexOf('='))
    if (pair.endsWith('=')) cookies.delete(name)
    else cookies.set(name, pair)
  }
  return [...cookies.values()].join('; ')
}

/** A signed-in user. Each gets its own forwarded IP so the login rate limit does not trip. */
async function signUp(name: string, email = `${name.toLowerCase()}-${randomUUID()}@api.test`) {
  const ip = `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250)).join('.')}`
  const clientId = `${name}-tab`
  let cookie = ''

  async function req<T = unknown>(path: string, init: { method?: string, body?: unknown, redirect?: RequestRedirect } = {}): Promise<Res<T>> {
    const isForm = init.body instanceof FormData
    const res = await fetch(path, {
      method: init.method ?? 'GET',
      redirect: init.redirect,
      headers: {
        'cookie': cookie,
        'x-forwarded-for': ip,
        'x-client-id': clientId,
        ...(init.body !== undefined && !isForm && { 'content-type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : isForm ? init.body as FormData : JSON.stringify(init.body),
    })
    cookie = mergeCookies(cookie, res.headers.getSetCookie())
    const type = res.headers.get('content-type') ?? ''
    const data = type.includes('json') ? await res.json() : type.startsWith('text') ? await res.text() : Buffer.from(await res.arrayBuffer())
    return { status: res.status, data: data as T, headers: res.headers }
  }

  const reg = await req('/api/auth/register', { method: 'POST', body: { name, email, password: 'password123' } })
  expect(reg.status).toBe(200)
  expect(cookie).toBe('')
  // Open the confirmation link the server would have mailed.
  const verify = await req(`/auth/verify?token=${await tokenFor(email)}`, { redirect: 'manual' })
  expect(verify.headers.get('location')).toBe('/')
  return { req, email, clientId, cookie: () => cookie }
}

async function tokenFor(email: string) {
  const [u] = await authDb`select id from users where email = ${email}`
  return signEmailToken(u!.id, email, process.env.NUXT_SESSION_PASSWORD!)
}

/** The link the server would mail for a password reset or an email change (to `email`). */
async function linkToken(purpose: 'password-reset' | 'email-change', current: string, email = current) {
  const [u] = await authDb`select id, session_version from users where email = ${current}`
  return encodeURIComponent(signEmailToken(u!.id, email, process.env.NUXT_SESSION_PASSWORD!, 60_000, purpose, u!.session_version))
}

/** A plain HTTP client with its own forwarded IP and cookie jar, for auth flows. */
function anon() {
  const ip = `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250)).join('.')}`
  let cookie = ''
  return async <T = any>(path: string, body?: unknown) => {
    const res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'manual',
      headers: { 'cookie': cookie, 'x-forwarded-for': ip, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    cookie = mergeCookies(cookie, res.headers.getSetCookie())
    const data = (res.headers.get('content-type') ?? '').includes('json') ? await res.json() as T : undefined
    return { status: res.status, location: res.headers.get('location'), cookie: () => cookie, data }
  }
}

/**
 * The TOTP code `offset` steps from now. Waits out the last second of a step,
 * so the server sees the same step. Each code works once per account, so
 * tests use increasing offsets (the server accepts -1..+1).
 */
async function totp(secret: string, offset = 0) {
  if (Date.now() % 30_000 > 28_500) await new Promise(r => setTimeout(r, 1_600))
  return totpCode(base32Decode(secret), totpStep() + offset)
}

/** Collects server-sent events (names, and messages with their data) from an event stream. */
async function listen(path: string, cookie: string) {
  const events: string[] = []
  const messages: { event: string, data: string }[] = []
  const ctl = new AbortController()
  const res = await fetch(path, { headers: { cookie }, signal: ctl.signal })
  expect(res.status).toBe(200)
  ;(async () => {
    const dec = new TextDecoder()
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        for (const m of dec.decode(chunk).matchAll(/event: (\w+)\ndata: ?(.*)/g)) {
          events.push(m[1]!)
          messages.push({ event: m[1]!, data: m[2]! })
        }
      }
    }
    catch { /* aborted */ }
  })()
  return { events, messages, stop: () => ctl.abort() }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

let admin: Awaited<ReturnType<typeof signUp>>
let savedSettings: InstanceSettings
let alice: Awaited<ReturnType<typeof signUp>>
let bob: Awaited<ReturnType<typeof signUp>>
let outsider: Awaited<ReturnType<typeof signUp>>
let boardId: string
let board: BoardDetail
const extraBoards: string[] = []

beforeAll(async () => {
  // The admin email passes the sign-up gate whatever the settings say.
  admin = await signUp('Admin', adminEmail)
  savedSettings = (await admin.req<InstanceSettings>('/api/admin/settings')).data
  expect((await admin.req('/api/admin/settings', { method: 'PUT', body: { ...savedSettings, signupMode: 'open' } })).status).toBe(200)
  ;[alice, bob, outsider] = await Promise.all([signUp('Alice'), signUp('Bob'), signUp('Eve')])
  const created = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'API test', template: 'scrum' } })
  boardId = created.data.id
  expect((await alice.req(`/api/boards/${boardId}/members`, { method: 'POST', body: { email: bob.email, role: 'editor' } })).status).toBe(200)
  board = (await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data
})

afterAll(async () => {
  await alice?.req(`/api/boards/${boardId}`, { method: 'DELETE' })
  for (const id of extraBoards) await alice?.req(`/api/boards/${id}`, { method: 'DELETE' })
  await admin?.req('/api/admin/settings', { method: 'PUT', body: savedSettings })
  await ownerDb`delete from admin_audit_log where data->>'actor_email' like '%@api.test' or data->>'target_email' like '%@api.test'`
  await ownerDb`delete from users where email = ${adminEmail}`
  await Promise.all([authDb.end(), ownerDb.end()])
})

const col = (title: string) => board.columns.find(c => c.title === title)!
const userId = (name: string) => board.members.find(m => m.name === name)!.userId
const newCard = async (title: string, column = 'Backlog') =>
  (await alice.req<Card>(`/api/boards/${boardId}/cards`, { method: 'POST', body: { columnId: col(column).id, title } })).data

describe('boards', () => {
  it('creates a board from a template', () => {
    expect(board.columns.map(c => c.title)).toEqual(['Backlog', 'Sprint', 'In progress', 'Review', 'Done'])
    expect(col('In progress').wipLimit).toBe(5)
    expect(board.tags.map(t => t.name)).toEqual(['bug', 'chore', 'story'])
  })

  it('rejects an unknown template and hides boards from outsiders', async () => {
    expect((await alice.req('/api/boards', { method: 'POST', body: { name: 'x', template: 'nope' } })).status).toBe(400)
    expect((await outsider.req(`/api/boards/${boardId}`)).status).toBe(404)
  })

  it('invites unknown emails; they join on sign-up; owners revoke', async () => {
    const email = `invitee-${randomUUID()}@api.test`
    const add = await alice.req(`/api/boards/${boardId}/members`, { method: 'POST', body: { email, role: 'viewer' } })
    expect(add.data).toEqual({ invited: true, email, role: 'viewer' })
    const invites = (await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.invites
    expect(invites.map(i => [i.email, i.role])).toEqual([[email, 'viewer']])
    expect((await bob.req(`/api/boards/${boardId}/invites/${invites[0]!.id}`, { method: 'DELETE' })).status).toBe(404)

    const invitee = await signUp('Invitee', email)
    const seen = await invitee.req<BoardDetail>(`/api/boards/${boardId}`)
    expect(seen.data.role).toBe('viewer')
    expect(seen.data.invites).toEqual([])

    const other = `revoked-${randomUUID()}@api.test`
    await alice.req(`/api/boards/${boardId}/members`, { method: 'POST', body: { email: other, role: 'editor' } })
    const [inv] = (await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.invites
    expect((await alice.req(`/api/boards/${boardId}/invites/${inv!.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.invites).toEqual([])
  })

  it('signs up through an invite link without a confirmation mail', async () => {
    const email = `linked-${randomUUID()}@api.test`
    await alice.req(`/api/boards/${boardId}/members`, { method: 'POST', body: { email, role: 'editor' } })
    const secret = process.env.NUXT_SESSION_PASSWORD!
    const invite = signEmailToken('', email, secret, 60_000, 'invite')

    // A token for another address, another purpose or a forged one falls back to the confirmation mail.
    for (const bad of [signEmailToken('', `other-${email}`, secret, 60_000, 'invite'), signEmailToken('', email, secret), 'nope']) {
      const http = anon()
      const res = await http('/api/auth/register', { name: 'L', email, password: 'password123', invite: bad })
      expect(res.data).toEqual({ verificationSent: true })
      expect((await http('/api/boards')).status).toBe(401)
    }

    const http = anon()
    const res = await http('/api/auth/register', { name: 'Linked', email, password: 'password123', invite })
    expect(res.data).toEqual({ signedIn: true, twoFactor: false })
    expect((await http(`/api/boards/${boardId}`)).status).toBe(200)
    expect((await anon()('/api/auth/login', { email, password: 'password123' })).status).toBe(200)
    // The account is verified now, so the link cannot be used again.
    expect((await anon()('/api/auth/register', { name: 'X', email, password: 'password456', invite })).status).toBe(409)
  })

  it('sets and validates a WIP limit', async () => {
    const id = col('Sprint').id
    expect((await alice.req(`/api/columns/${id}`, { method: 'PATCH', body: { wipLimit: 2 } })).data).toMatchObject({ wipLimit: 2 })
    expect((await alice.req(`/api/columns/${id}`, { method: 'PATCH', body: { wipLimit: 1000 } })).status).toBe(400)
    expect((await alice.req(`/api/columns/${id}`, { method: 'PATCH', body: { wipLimit: null } })).data).toMatchObject({ wipLimit: null })
  })

  it('sets a column description; export, import and copy keep it', async () => {
    const { data: { id: db } } = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Described', template: 'basic' } })
    extraBoards.push(db)
    const [first] = (await alice.req<BoardDetail>(`/api/boards/${db}`)).data.columns
    const patch = (body: unknown) => alice.req<Column>(`/api/columns/${first!.id}`, { method: 'PATCH', body })
    expect((await patch({ description: '  Ready to **start**  ' })).data).toMatchObject({ description: 'Ready to **start**' })
    expect((await patch({ description: 'x'.repeat(2001) })).status).toBe(400)
    expect((await alice.req<BoardDetail>(`/api/boards/${db}`)).data.columns[0]).toMatchObject({ description: 'Ready to **start**' })

    const raw = (await alice.req<string | Record<string, unknown>>(`/api/boards/${db}/export?format=json`)).data
    const exported = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { columns: { description?: string }[] }
    expect(exported.columns[0]!.description).toBe('Ready to **start**')
    expect(exported.columns[1]).not.toHaveProperty('description')
    const imported = await alice.req<{ id: string }>('/api/boards/import', { method: 'POST', body: { name: 'Described import', data: exported } })
    extraBoards.push(imported.data.id)
    expect((await alice.req<BoardDetail>(`/api/boards/${imported.data.id}`)).data.columns.map(c => c.description))
      .toEqual(['Ready to **start**', ...exported.columns.slice(1).map(() => null)])
    const { data: copy } = await alice.req<{ id: string }>(`/api/boards/${db}/copy`, { method: 'POST', body: { name: 'Described copy' } })
    extraBoards.push(copy.id)
    expect((await alice.req<BoardDetail>(`/api/boards/${copy.id}`)).data.columns[0]).toMatchObject({ description: 'Ready to **start**' })

    // Blank clears it.
    expect((await patch({ description: '   ' })).data).toMatchObject({ description: null })
  })

  it('copies only the chosen parts of a board', async () => {
    const { data: { id: src } } = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Copy source', template: 'scrum' } })
    extraBoards.push(src)
    expect((await alice.req(`/api/boards/${src}/members`, { method: 'POST', body: { email: bob.email, role: 'editor' } })).status).toBe(200)
    const source = (await alice.req<BoardDetail>(`/api/boards/${src}`)).data
    const bobId = source.members.find(m => m.name === 'Bob')!.userId
    const { data: card } = await alice.req<Card>(`/api/boards/${src}/cards`, { method: 'POST', body: { columnId: source.columns[0]!.id, title: 'Copied card' } })
    await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { tagIds: [source.tags[0]!.id], assigneeIds: [bobId] } })
    await alice.req(`/api/cards/${card.id}/checklist`, { method: 'POST', body: { text: 'Step' } })
    await alice.req(`/api/cards/${card.id}/template`, { method: 'POST', body: {} })
    await alice.req(`/api/boards/${src}/fields`, { method: 'POST', body: { name: 'Size', kind: 'number' } })

    const copy = async (body: Record<string, unknown>) => {
      const res = await alice.req<{ id: string }>(`/api/boards/${src}/copy`, { method: 'POST', body: { name: 'Copy', ...body } })
      expect(res.status).toBe(200)
      extraBoards.push(res.data.id)
      return (await alice.req<BoardDetail>(`/api/boards/${res.data.id}`)).data
    }

    // Defaults: everything but the members, so Bob drops out of the assignees.
    const full = await copy({})
    expect(full.members.map(m => m.name)).toEqual(['Alice'])
    expect(full.tags.map(t => t.name)).toEqual(source.tags.map(t => t.name))
    expect(full.fields.map(f => f.name)).toEqual(['Size'])
    expect(full.templates).toHaveLength(1)
    expect(full.cards).toEqual([expect.objectContaining({ title: 'Copied card', assigneeIds: [], checklist: { done: 0, total: 1 } })])
    expect(full.cards[0]!.tagIds).toEqual([full.tags[0]!.id])

    // Members come along first, so the assignee stays; card tags and checklists stay behind.
    const picked = await copy({ include: { members: true, tags: false, checklists: false, templates: false, fields: false } })
    expect(picked.members.map(m => [m.name, m.role]).sort()).toEqual([['Alice', 'owner'], ['Bob', 'editor']])
    expect(picked.tags).toEqual([])
    expect(picked.fields).toEqual([])
    expect(picked.templates).toEqual([])
    expect(picked.cards).toEqual([expect.objectContaining({ title: 'Copied card', assigneeIds: [bobId], tagIds: [], checklist: { done: 0, total: 0 } })])

    // The older withCards: false still leaves cards and templates behind; include can bring templates back.
    const bare = await copy({ withCards: false })
    expect([bare.cards, bare.templates]).toEqual([[], []])
    expect((await copy({ include: { cards: false } })).templates).toHaveLength(1)

    expect((await alice.req(`/api/boards/${src}/copy`, { method: 'POST', body: { name: 'x', include: { comments: true } } })).status).toBe(400)
  })

  it('reorders a column\'s cards in one go', async () => {
    const column = (await alice.req<Column>(`/api/boards/${boardId}/columns`, { method: 'POST', body: { title: 'Sorted' } })).data
    const add = async (title: string) =>
      (await alice.req<Card>(`/api/boards/${boardId}/cards`, { method: 'POST', body: { columnId: column.id, title } })).data.id
    const [a, b, c] = [await add('a'), await add('b'), await add('c')]
    const order = async () => (await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.cards
      .filter(card => card.columnId === column.id).map(card => card.id)
    const put = (who: typeof alice, cardIds: string[]) => who.req(`/api/columns/${column.id}/order`, { method: 'PUT', body: { cardIds } })

    expect((await put(alice, [c, a, b])).status).toBe(200)
    expect(await order()).toEqual([c, a, b])
    // Every shown card exactly once, else the client is stale.
    expect((await put(alice, [c, a])).status).toBe(409)
    expect((await put(alice, [c, a, a])).status).toBe(409)
    expect((await put(alice, [c, a, b, (await newCard('elsewhere')).id])).status).toBe(409)
    expect((await put(outsider, [a, b, c])).status).toBe(404)
    // Archived cards are not part of the order.
    await alice.req(`/api/cards/${b}`, { method: 'PATCH', body: { archived: true } })
    expect((await put(alice, [a, c])).status).toBe(200)
    expect(await order()).toEqual([a, c])
    await alice.req(`/api/columns/${column.id}`, { method: 'DELETE' })
  })
})

describe('cards', () => {
  it('updates due date, priority, tags and several assignees', async () => {
    const card = await newCard('Fields')
    const tag = board.tags[0]!.id
    const { data } = await alice.req<Card>(`/api/cards/${card.id}`, {
      method: 'PATCH',
      body: { dueDate: '2026-12-24', priority: 'urgent', tagIds: [tag], assigneeIds: [userId('Alice'), userId('Bob')] },
    })
    expect(data).toMatchObject({ dueDate: '2026-12-24', priority: 'urgent', tagIds: [tag] })
    expect([...data.assigneeIds].sort()).toEqual([userId('Alice'), userId('Bob')].sort())
    expect((await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { dueDate: '24.12.2026' } })).status).toBe(400)
    expect((await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { priority: 'meh' } })).status).toBe(400)
  })

  it('puts emoji stickers on a card; export and import keep them', async () => {
    const card = await newCard('Stickered')
    expect(card.stickers).toEqual([])
    const patch = (who: typeof alice, stickers: unknown) => who.req<Card>(`/api/cards/${card.id}`, { method: 'PATCH', body: { stickers } })
    expect((await patch(bob, ['🔥', '⭐', '🔥'])).data.stickers).toEqual(['🔥', '⭐'])
    expect((await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.cards.find(c => c.id === card.id)!.stickers).toEqual(['🔥', '⭐'])
    expect((await patch(bob, ['🥔'])).status).toBe(400)
    expect((await patch(bob, ['⭐', '🔥', '🎉', '🚀', '💡', '🎯', '🏆', '✅', '❗'])).status).toBe(400)
    expect((await patch(outsider, [])).status).toBe(404)

    const raw = (await alice.req<string | Record<string, unknown>>(`/api/boards/${boardId}/export?format=json`)).data
    const exported = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { cards: { title: string, stickers?: string[] }[] }
    expect(exported.cards.find(c => c.title === 'Stickered')!.stickers).toEqual(['🔥', '⭐'])
    expect(exported.cards.find(c => c.title !== 'Stickered')).not.toHaveProperty('stickers')
    const data = { ...exported, cards: [{ ...exported.cards.find(c => c.title === 'Stickered')!, stickers: ['🥔', '🔥', '🔥', '⭐'] }] }
    const imported = await alice.req<{ id: string }>('/api/boards/import', { method: 'POST', body: { name: 'Stickers import', data } })
    extraBoards.push(imported.data.id)
    // Unknown stickers are dropped, duplicates kept once.
    expect((await alice.req<BoardDetail>(`/api/boards/${imported.data.id}`)).data.cards.map(c => c.stickers)).toEqual([['🔥', '⭐']])

    expect((await patch(bob, [])).data.stickers).toEqual([])
  })

  it('names the creator of a card', async () => {
    const card = await newCard('Made by Alice')
    expect(card).toMatchObject({ createdBy: userId('Alice'), createdByName: 'Alice' })
    expect(new Date(card.createdAt).toISOString()).toBe(card.createdAt)
    const listed = (await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.cards.find(c => c.id === card.id)
    expect(listed).toMatchObject({ createdBy: userId('Alice'), createdByName: 'Alice', createdAt: card.createdAt })
  })

  it('marks a card complete in place and opens it again', async () => {
    const card = await newCard('Finish me')
    expect(card.completedAt).toBeNull()
    const done = (await alice.req<Card>(`/api/cards/${card.id}`, { method: 'PATCH', body: { completed: true } })).data
    expect(done.columnId).toBe(card.columnId)
    expect(new Date(done.completedAt!).toISOString()).toBe(done.completedAt)
    // Completing again keeps the first time.
    const again = (await alice.req<Card>(`/api/cards/${card.id}`, { method: 'PATCH', body: { completed: true } })).data
    expect(again.completedAt).toBe(done.completedAt)
    const listed = (await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.cards.find(c => c.id === card.id)
    expect(listed?.completedAt).toBe(done.completedAt)
    expect((await alice.req<Card>(`/api/cards/${card.id}`, { method: 'PATCH', body: { completed: false } })).data.completedAt).toBeNull()
  })

  it('accepts titles up to 1000 characters and names the problem past that', async () => {
    const card = await newCard('Long')
    const ok = await alice.req<Card>(`/api/cards/${card.id}`, { method: 'PATCH', body: { title: 'x'.repeat(1000) } })
    expect(ok.data.title).toHaveLength(1000)
    const tooLong = await alice.req<{ statusMessage: string, data: { issues: { code: string, path: string[], maximum: number }[] } }>(
      `/api/cards/${card.id}`, { method: 'PATCH', body: { title: 'x'.repeat(1001) } })
    expect(tooLong.status).toBe(400)
    expect(tooLong.data.statusMessage).toMatch(/^title: .*1000/)
    expect(tooLong.data.data.issues[0]).toMatchObject({ code: 'too_big', path: ['title'], maximum: 1000 })
  })

  it('cannot assign someone without access', async () => {
    const card = await newCard('No outsiders')
    const eve = (await outsider.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Eve board' } })).data
    const eveId = (await outsider.req<BoardDetail>(`/api/boards/${eve.id}`)).data.members[0]!.userId
    expect((await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { assigneeIds: [eveId] } })).status).toBe(403)
    await outsider.req(`/api/boards/${eve.id}`, { method: 'DELETE' })
  })

  it('archives and restores', async () => {
    const card = await newCard('Archive me')
    await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { archived: true } })
    const after = (await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data
    expect(after.cards.some(c => c.id === card.id)).toBe(false)
    const archived = (await bob.req<{ id: string }[]>(`/api/boards/${boardId}/archived`)).data
    expect(archived.map(a => a.id)).toContain(card.id)
    await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { archived: false } })
    expect((await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.cards.some(c => c.id === card.id)).toBe(true)
  })

  it('snoozes and wakes', async () => {
    const card = await newCard('Snooze me')
    const onBoard = async () => (await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.cards.some(c => c.id === card.id)
    expect((await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { snoozedUntil: '2099-03-01' } })).status).toBe(200)
    expect(await onBoard()).toBe(false)
    const snoozed = (await bob.req<SnoozedCard[]>(`/api/boards/${boardId}/snoozed`)).data
    expect(snoozed.find(c => c.id === card.id)).toMatchObject({ title: 'Snooze me', snoozedUntil: '2099-03-01' })
    expect((await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { snoozedUntil: 'soon' } })).status).toBe(400)
    await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { snoozedUntil: null } })
    expect(await onBoard()).toBe(true)
    expect((await bob.req<SnoozedCard[]>(`/api/boards/${boardId}/snoozed`)).data.some(c => c.id === card.id)).toBe(false)

    const tpl = (await alice.req<Card>(`/api/cards/${card.id}/template`, { method: 'POST', body: {} })).data
    expect((await alice.req(`/api/cards/${tpl.id}`, { method: 'PATCH', body: { snoozedUntil: '2099-03-01' } })).status).toBe(400)
    await alice.req(`/api/cards/${tpl.id}`, { method: 'DELETE' })
  })

  it('deletes to the trash, restores, and deletes for good', async () => {
    const [card, other] = [await newCard('Trash me'), await newCard('Purge me')]
    const onBoard = async (id: string) => (await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.cards.some(c => c.id === id)
    expect((await outsider.req(`/api/cards/${card.id}`, { method: 'DELETE' })).status).toBe(404)
    for (const c of [card, other]) expect((await alice.req(`/api/cards/${c.id}`, { method: 'DELETE' })).status).toBe(200)
    expect(await onBoard(card.id)).toBe(false)
    expect((await alice.req(`/api/cards/${card.id}`)).status).toBe(404)
    expect((await alice.req(`/api/cards/${card.id}`, { method: 'DELETE' })).status).toBe(404)

    const trash = await alice.req<TrashedCard[]>(`/api/boards/${boardId}/trash`)
    expect(trash.data.find(c => c.id === card.id)).toMatchObject({ title: 'Trash me', isTemplate: false, deletedBy: 'Alice' })
    expect((await outsider.req(`/api/boards/${boardId}/trash`)).status).toBe(404)

    expect((await alice.req(`/api/cards/${card.id}/restore`, { method: 'POST' })).status).toBe(200)
    expect(await onBoard(card.id)).toBe(true)
    expect((await alice.req(`/api/cards/${card.id}/restore`, { method: 'POST' })).status).toBe(404)

    expect((await alice.req(`/api/boards/${boardId}/trash/${card.id}`, { method: 'DELETE' })).status).toBe(404)
    expect((await alice.req(`/api/boards/${boardId}/trash/${other.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await alice.req<TrashedCard[]>(`/api/boards/${boardId}/trash`)).data.some(c => c.id === other.id)).toBe(false)
    await alice.req(`/api/cards/${card.id}`, { method: 'DELETE' })
    expect((await alice.req<{ deleted: number }>(`/api/boards/${boardId}/trash`, { method: 'DELETE' })).data.deleted).toBeGreaterThanOrEqual(1)
    expect((await alice.req<TrashedCard[]>(`/api/boards/${boardId}/trash`)).data).toEqual([])
  })
})

describe('bulk card actions', () => {
  let bulkBoard: BoardDetail
  const bulk = (who: typeof alice, body: object) =>
    who.req<{ cards: Card[] }>(`/api/boards/${bulkBoard.id}/cards/bulk`, { method: 'POST', body })
  const add = async (title: string, column = 0) =>
    (await alice.req<Card>(`/api/boards/${bulkBoard.id}/cards`, { method: 'POST', body: { columnId: bulkBoard.columns[column]!.id, title } })).data

  beforeAll(async () => {
    const id = (await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Bulk' } })).data.id
    extraBoards.push(id)
    await alice.req(`/api/boards/${id}/members`, { method: 'POST', body: { email: bob.email, role: 'editor' } })
    await alice.req(`/api/boards/${id}/members`, { method: 'POST', body: { email: outsider.email, role: 'viewer' } })
    await alice.req(`/api/boards/${id}/tags`, { method: 'POST', body: { name: 'one', color: '#ff0000' } })
    await alice.req(`/api/boards/${id}/tags`, { method: 'POST', body: { name: 'two', color: '#00ff00' } })
    bulkBoard = (await alice.req<BoardDetail>(`/api/boards/${id}`)).data
  })

  // Eve is a viewer here; later tests expect her to share no board with Alice or Bob.
  afterAll(async () => {
    await alice.req(`/api/boards/${bulkBoard.id}`, { method: 'DELETE' })
  })

  it('moves cards to the end of a column in board order', async () => {
    const [a, b, c] = [await add('A'), await add('B'), await add('C', 1)]
    const target = bulkBoard.columns.at(-1)!.id
    const { status, data } = await bulk(bob, { cardIds: [c.id, b.id, a.id], columnId: target })
    expect(status).toBe(200)
    expect(data.cards.every(card => card.columnId === target)).toBe(true)
    const after = (await alice.req<BoardDetail>(`/api/boards/${bulkBoard.id}`)).data
    expect(after.cards.filter(card => card.columnId === target).map(card => card.title)).toEqual(['A', 'B', 'C'])
  })

  it('adds and removes tags and assignees, sets priority and due date', async () => {
    const [one, two] = ['one', 'two'].map(name => bulkBoard.tags.find(t => t.name === name))
    const bobId = bulkBoard.members.find(m => m.name === 'Bob')!.userId
    const x = await add('X')
    const y = await add('Y')
    await alice.req(`/api/cards/${y.id}`, { method: 'PATCH', body: { tagIds: [two!.id] } })
    const { data } = await bulk(alice, {
      cardIds: [x.id, y.id], addTagIds: [one!.id], removeTagIds: [two!.id], addAssigneeIds: [bobId], priority: 'high', dueDate: '2026-11-30',
    })
    expect(data.cards.map(card => [card.tagIds, card.assigneeIds, card.priority, card.dueDate])).toEqual([
      [[one!.id], [bobId], 'high', '2026-11-30'],
      [[one!.id], [bobId], 'high', '2026-11-30'],
    ])
    const cleared = await bulk(alice, { cardIds: [x.id, y.id], removeAssigneeIds: [bobId], priority: null, dueDate: null })
    expect(cleared.data.cards.map(card => [card.assigneeIds, card.priority, card.dueDate])).toEqual([[[], null, null], [[], null, null]])
  })

  it('archives and restores together', async () => {
    const [p, q] = [await add('P'), await add('Q')]
    expect((await bulk(alice, { cardIds: [p.id, q.id], archived: true })).data.cards).toEqual([])
    const archived = (await alice.req<{ id: string }[]>(`/api/boards/${bulkBoard.id}/archived`)).data.map(a => a.id)
    expect(archived).toEqual(expect.arrayContaining([p.id, q.id]))
    expect((await bulk(alice, { cardIds: [p.id, q.id], archived: false })).data.cards.map(card => card.id).sort()).toEqual([p.id, q.id].sort())
  })

  it('changes all cards or none', async () => {
    const card = await add('Mine')
    const foreign = await newCard('Other board')
    expect((await bulk(alice, { cardIds: [card.id, foreign.id], priority: 'low' })).status).toBe(404)
    expect((await bulk(outsider, { cardIds: [card.id], priority: 'low' })).status).toBe(404)
    expect((await bulk(alice, { cardIds: [card.id] })).status).toBe(400)
    expect((await bulk(alice, { cardIds: [card.id], addTagIds: [] })).status).toBe(400)
    // A tag from another board fails the whole request.
    expect((await bulk(alice, { cardIds: [card.id], priority: 'low', addTagIds: [board.tags[0]!.id] })).status).toBe(400)
    expect((await alice.req<BoardDetail>(`/api/boards/${bulkBoard.id}`)).data.cards.find(c => c.id === card.id)!.priority).toBeNull()
  })
})

describe('column rules', () => {
  it('assign_to (several), set_due and remove_tag run on move', async () => {
    const review = col('Review').id
    const story = board.tags.find(t => t.name === 'story')!.id
    for (const body of [
      { kind: 'assign_to', userId: userId('Bob') },
      { kind: 'assign_to', userId: userId('Alice') },
      { kind: 'set_due', dueDays: 0 },
      { kind: 'remove_tag', tagId: story },
    ]) {
      const { status, data } = await alice.req<ColumnRule>(`/api/columns/${review}/rules`, { method: 'POST', body })
      expect(status).toBe(200)
      expect(data.kind).toBe(body.kind)
    }
    expect((await alice.req(`/api/columns/${review}/rules`, { method: 'POST', body: { kind: 'set_due', dueDays: 9 } })).status).toBe(409)
    expect((await alice.req(`/api/columns/${review}/rules`, { method: 'POST', body: { kind: 'set_due', dueDays: -1 } })).status).toBe(400)

    const card = await newCard('Rules')
    await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { tagIds: [story] } })
    const { data: moved } = await alice.req<Card>(`/api/cards/${card.id}/move`, { method: 'POST', body: { columnId: review, aboveId: null, belowId: null } })
    expect(moved.tagIds).toEqual([])
    expect(moved.assigneeIds).toHaveLength(2)
    expect(moved.dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('a new tag or assignee rule applies to cards already in the column, set_due does not', async () => {
    const { data: column } = await alice.req<{ id: string }>(`/api/boards/${board.id}/columns`, { method: 'POST', body: { title: 'Existing rules' } })
    const story = board.tags.find(t => t.name === 'story')!.id
    const bug = board.tags.find(t => t.name !== 'story')!.id
    const card = await newCard('Already here')
    await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { tagIds: [story] } })
    await alice.req(`/api/cards/${card.id}/move`, { method: 'POST', body: { columnId: column.id, aboveId: null, belowId: null } })

    for (const body of [
      { kind: 'apply_tag', tagId: bug },
      { kind: 'remove_tag', tagId: story },
      { kind: 'assign_to', userId: userId('Bob') },
      { kind: 'set_due', dueDays: 3 },
    ]) expect((await alice.req(`/api/columns/${column.id}/rules`, { method: 'POST', body })).status).toBe(200)

    const { data } = await alice.req<BoardDetail>(`/api/boards/${board.id}`)
    const after = data.cards.find(c => c.id === card.id)!
    expect(after.tagIds).toEqual([bug])
    expect(after.assigneeIds).toEqual([userId('Bob')])
    expect(after.dueDate).toBeNull()
  })

  it('applyToExisting: false leaves the cards already in the column alone', async () => {
    const { data: column } = await alice.req<{ id: string }>(`/api/boards/${board.id}/columns`, { method: 'POST', body: { title: 'Only new' } })
    const story = board.tags.find(t => t.name === 'story')!.id
    const card = await newCard('Left alone')
    await alice.req(`/api/cards/${card.id}/move`, { method: 'POST', body: { columnId: column.id, aboveId: null, belowId: null } })

    for (const body of [
      { kind: 'apply_tag', tagId: story, applyToExisting: false },
      { kind: 'assign_to', userId: userId('Bob'), applyToExisting: false },
    ]) {
      const { status, data } = await alice.req<ColumnRule>(`/api/columns/${column.id}/rules`, { method: 'POST', body })
      expect(status).toBe(200)
      expect(data).not.toHaveProperty('applyToExisting')
    }
    expect((await alice.req(`/api/columns/${column.id}/rules`, { method: 'POST', body: { kind: 'set_due', dueDays: 1, applyToExisting: 'no' } })).status).toBe(400)

    const { data } = await alice.req<BoardDetail>(`/api/boards/${board.id}`)
    const after = data.cards.find(c => c.id === card.id)!
    expect(after.tagIds).toEqual([])
    expect(after.assigneeIds).toEqual([])

    // The rules still run for cards moved in later.
    const later = await newCard('Moved in later')
    const { data: moved } = await alice.req<Card>(`/api/cards/${later.id}/move`, { method: 'POST', body: { columnId: column.id, aboveId: null, belowId: null } })
    expect(moved.tagIds).toEqual([story])
    expect(moved.assigneeIds).toEqual([userId('Bob')])
  })

  it('assign_mover assigns whoever adds or moves a card in, once per column, not cards already there', async () => {
    const { data: column } = await alice.req<{ id: string }>(`/api/boards/${board.id}/columns`, { method: 'POST', body: { title: 'Mover' } })
    const already = await newCard('Before the rule')
    await alice.req(`/api/cards/${already.id}/move`, { method: 'POST', body: { columnId: column.id, aboveId: null, belowId: null } })

    const first = await alice.req<ColumnRule>(`/api/columns/${column.id}/rules`, { method: 'POST', body: { kind: 'assign_mover' } })
    expect(first.status).toBe(200)
    expect(first.data).toEqual({ id: expect.any(String), kind: 'assign_mover' })
    // Adding it again returns the same rule.
    expect((await alice.req<ColumnRule>(`/api/columns/${column.id}/rules`, { method: 'POST', body: { kind: 'assign_mover' } })).data.id).toBe(first.data.id)
    expect((await alice.req(`/api/columns/${column.id}/rules`, { method: 'POST', body: { kind: 'assign_mover', userId: userId('Bob') } })).status).toBe(200)

    const card = await newCard('Moved by Bob')
    const { data: moved } = await bob.req<Card>(`/api/cards/${card.id}/move`, { method: 'POST', body: { columnId: column.id, aboveId: null, belowId: null } })
    expect(moved.assigneeIds).toEqual([userId('Bob')])
    const { data: created } = await alice.req<Card>(`/api/boards/${boardId}/cards`, { method: 'POST', body: { columnId: column.id, title: 'Created by Alice' } })
    expect(created.assigneeIds).toEqual([userId('Alice')])

    const { data } = await alice.req<BoardDetail>(`/api/boards/${board.id}`)
    expect(data.cards.find(c => c.id === already.id)!.assigneeIds).toEqual([])
    expect(data.columns.find(c => c.id === column.id)!.rules).toHaveLength(1)
  })

  it('mark_completed marks cards added or moved in complete, and the cards already there when asked', async () => {
    const { data: column } = await alice.req<{ id: string }>(`/api/boards/${board.id}/columns`, { method: 'POST', body: { title: 'Complete' } })
    const already = await newCard('Before the complete rule')
    await alice.req(`/api/cards/${already.id}/move`, { method: 'POST', body: { columnId: column.id, aboveId: null, belowId: null } })

    const rule = await alice.req<ColumnRule>(`/api/columns/${column.id}/rules`, { method: 'POST', body: { kind: 'mark_completed', applyToExisting: false } })
    expect(rule.data).toEqual({ id: expect.any(String), kind: 'mark_completed' })
    expect((await alice.req<ColumnRule>(`/api/columns/${column.id}/rules`, { method: 'POST', body: { kind: 'mark_completed' } })).data.id).toBe(rule.data.id)

    const card = await newCard('Moved by Bob')
    const { data: moved } = await bob.req<Card>(`/api/cards/${card.id}/move`, { method: 'POST', body: { columnId: column.id, aboveId: null, belowId: null } })
    expect(moved.completedAt).toEqual(expect.any(String))
    const { data: created } = await alice.req<Card>(`/api/boards/${boardId}/cards`, { method: 'POST', body: { columnId: column.id, title: 'Created complete' } })
    expect(created.completedAt).toEqual(expect.any(String))
    let { data } = await alice.req<BoardDetail>(`/api/boards/${board.id}`)
    expect(data.cards.find(c => c.id === already.id)!.completedAt).toBeNull()

    // Deleted and added again, this time for the cards already there too.
    await alice.req(`/api/column-rules/${rule.data.id}`, { method: 'DELETE' })
    await alice.req(`/api/columns/${column.id}/rules`, { method: 'POST', body: { kind: 'mark_completed' } })
    ;({ data } = await alice.req<BoardDetail>(`/api/boards/${board.id}`))
    expect(data.cards.find(c => c.id === already.id)!.completedAt).toEqual(expect.any(String))
    expect(data.cards.find(c => c.id === moved.id)!.completedAt).toBe(moved.completedAt)
  })

  it('add_button / remove_button add a shared card button to cards, also ones already there; not exported', async () => {
    const { data: column } = await alice.req<{ id: string }>(`/api/boards/${board.id}/columns`, { method: 'POST', body: { title: 'Button rules' } })
    const { data: button } = await alice.req<{ id: string }>(`/api/boards/${board.id}/buttons`, { method: 'POST', body: { scope: 'card', name: 'Rule button', shared: true, steps: [{ kind: 'archive' }] } })
    const { data: mine } = await alice.req<{ id: string }>(`/api/boards/${board.id}/buttons`, { method: 'POST', body: { scope: 'card', name: 'My rule button', steps: [{ kind: 'watch' }] } })
    const already = await newCard('Before the button rule')
    await alice.req(`/api/cards/${already.id}/move`, { method: 'POST', body: { columnId: column.id, aboveId: null, belowId: null } })

    expect((await alice.req(`/api/columns/${column.id}/rules`, { method: 'POST', body: { kind: 'add_button', buttonId: mine.id } })).status).toBe(403)
    const rule = await alice.req<ColumnRule>(`/api/columns/${column.id}/rules`, { method: 'POST', body: { kind: 'add_button', buttonId: button.id } })
    expect(rule.status).toBe(200)
    expect(rule.data).toEqual({ id: expect.any(String), kind: 'add_button', buttonId: button.id })

    const cardIds = async () => (await alice.req<BoardDetail>(`/api/boards/${board.id}`)).data.buttons.find(b => b.id === button.id)!.cardIds
    expect(await cardIds()).toEqual([already.id])
    const later = await newCard('Moved in later')
    await bob.req(`/api/cards/${later.id}/move`, { method: 'POST', body: { columnId: column.id, aboveId: null, belowId: null } })
    expect((await cardIds()).sort()).toEqual([already.id, later.id].sort())

    expect((await alice.req(`/api/columns/${col('Review').id}/rules`, { method: 'POST', body: { kind: 'remove_button', buttonId: button.id, applyToExisting: false } })).status).toBe(200)
    await alice.req(`/api/cards/${later.id}/move`, { method: 'POST', body: { columnId: col('Review').id, aboveId: null, belowId: null } })
    expect(await cardIds()).toEqual([already.id])

    const exported = await alice.req<unknown>(`/api/boards/${board.id}/export?format=json`)
    expect(JSON.stringify(exported.data)).not.toContain('_button')
  })
})

describe('board automations', () => {
  it('editors add, pause and delete them; the board lists them; outsiders get 403/404', async () => {
    const story = board.tags.find(t => t.name === 'story')!.id
    const post = (who: typeof alice, body: unknown) => who.req<BoardAutomation>(`/api/boards/${board.id}/automations`, { method: 'POST', body })
    const { status, data: tagStale } = await post(bob, { kind: 'tag_stale', days: 14, tagId: story })
    expect(status).toBe(200)
    expect(tagStale).toMatchObject({ kind: 'tag_stale', days: 14, tagId: story, active: true, lastRunAt: null })
    expect((await post(alice, { kind: 'tag_stale', days: 3, tagId: story })).status).toBe(409)
    expect((await post(alice, { kind: 'archive_done', days: 0 })).status).toBe(400)
    expect((await post(alice, { kind: 'raise_priority', days: 2 })).status).toBe(400)
    expect((await post(outsider, { kind: 'archive_done', days: 7 })).status).toBe(403)
    const { data: raise } = await post(alice, { kind: 'raise_priority', days: 0, priority: 'urgent' })
    expect(raise).toMatchObject({ kind: 'raise_priority', days: 0, priority: 'urgent' })

    const paused = await bob.req<BoardAutomation>(`/api/automations/${tagStale.id}`, { method: 'PATCH', body: { active: false } })
    expect(paused.data.active).toBe(false)
    // days 0 only fits raise_priority (check constraint).
    expect((await bob.req(`/api/automations/${tagStale.id}`, { method: 'PATCH', body: { days: 0 } })).status).toBe(400)
    expect((await outsider.req(`/api/automations/${tagStale.id}`, { method: 'PATCH', body: { active: true } })).status).toBe(404)

    const { data } = await alice.req<BoardDetail>(`/api/boards/${board.id}`)
    expect(data.automations.map(a => a.id)).toEqual([tagStale.id, raise.id])
    for (const a of [tagStale, raise]) expect((await alice.req(`/api/automations/${a.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await alice.req(`/api/automations/${raise.id}`, { method: 'DELETE' })).status).toBe(404)
  })

  it('takes a column, and move_card needs two different ones', async () => {
    const post = (body: unknown) => bob.req<BoardAutomation>(`/api/boards/${board.id}/automations`, { method: 'POST', body })
    const review = col('Review').id
    const { status, data: scoped } = await post({ kind: 'notify_stale', days: 3, columnId: review })
    expect(status).toBe(200)
    expect(scoped).toMatchObject({ kind: 'notify_stale', days: 3, columnId: review })
    const { data: move } = await post({ kind: 'move_card', days: 2, columnId: review, targetColumnId: col('Done').id })
    expect(move).toMatchObject({ kind: 'move_card', days: 2, columnId: review, targetColumnId: col('Done').id })
    expect((await post({ kind: 'move_card', days: 2, columnId: review })).status).toBe(400)
    expect((await post({ kind: 'move_card', days: 2, columnId: review, targetColumnId: review })).status).toBe(400)
    expect((await post({ kind: 'move_card', days: 4, columnId: review, targetColumnId: col('Backlog').id })).status).toBe(409)
    const { data } = await alice.req<BoardDetail>(`/api/boards/${board.id}`)
    expect(data.automations.find(a => a.id === move.id)).toMatchObject({ targetColumnId: col('Done').id })
    for (const a of [scoped, move]) expect((await bob.req(`/api/automations/${a.id}`, { method: 'DELETE' })).status).toBe(200)
  })

  it('takes a card, with or without a column; cards can skip board automations', async () => {
    const card = await newCard('Own automations')
    const post = (body: unknown) => bob.req<BoardAutomation>(`/api/boards/${board.id}/automations`, { method: 'POST', body })
    const { status, data: move } = await post({ kind: 'move_card', days: 2, cardId: card.id, targetColumnId: col('Done').id })
    expect(status).toBe(200)
    expect(move).toMatchObject({ kind: 'move_card', cardId: card.id, columnId: null, reopen: false })
    expect((await post({ kind: 'move_card', days: 2, targetColumnId: col('Done').id })).status).toBe(400)
    // A card and a column: that card while it is in that column, e.g. back from Done, reopened.
    const { status: cycleStatus, data: cycle } = await post({ kind: 'move_card', days: 5, cardId: card.id, columnId: col('Done').id, targetColumnId: col('Backlog').id, reopen: true })
    expect(cycleStatus).toBe(200)
    expect(cycle).toMatchObject({ cardId: card.id, columnId: col('Done').id, targetColumnId: col('Backlog').id, reopen: true })
    const { data: stale } = await post({ kind: 'notify_stale', days: 2, cardId: card.id, columnId: col('Review').id })
    expect(stale).toMatchObject({ kind: 'notify_stale', cardId: card.id, columnId: col('Review').id })
    expect(stale).not.toHaveProperty('reopen')

    const skipped = await bob.req<Card>(`/api/cards/${card.id}`, { method: 'PATCH', body: { skipAutomations: true } })
    expect(skipped.data.skipAutomations).toBe(true)
    const { data } = await alice.req<BoardDetail>(`/api/boards/${board.id}`)
    expect(data.cards.find(c => c.id === card.id)!.skipAutomations).toBe(true)
    expect(data.automations.find(a => a.id === move.id)).toMatchObject({ cardId: card.id })
    expect(data.automations.find(a => a.id === cycle.id)).toMatchObject({ reopen: true })
    for (const a of [move, cycle, stale]) expect((await bob.req(`/api/automations/${a.id}`, { method: 'DELETE' })).status).toBe(200)
  })

  it('schedules and deletes one-shot card actions', async () => {
    const card = await newCard('Scheduled')
    const post = (who: typeof alice, body: unknown) => who.req<ScheduledCardAction>(`/api/cards/${card.id}/scheduled-actions`, { method: 'POST', body })
    const { status, data: remind } = await post(bob, { kind: 'remind', runOn: '2099-01-02', note: '  Call back  ' })
    expect(status).toBe(200)
    expect(remind).toMatchObject({ kind: 'remind', runOn: '2099-01-02', note: 'Call back', cardId: card.id })
    const { data: move } = await post(bob, { kind: 'move', runOn: '2099-01-01', targetColumnId: col('Done').id })
    expect((await post(bob, { kind: 'move', runOn: '2099-01-01' })).status).toBe(400)
    expect((await post(bob, { kind: 'priority', runOn: 'tomorrow', priority: 'high' })).status).toBe(400)
    expect((await post(outsider, { kind: 'archive', runOn: '2099-01-01' })).status).toBe(404)

    const { data } = await alice.req<BoardDetail>(`/api/boards/${board.id}`)
    expect(data.scheduledActions.filter(s => s.cardId === card.id).map(s => s.id)).toEqual([move.id, remind.id])
    expect((await outsider.req(`/api/scheduled-actions/${move.id}`, { method: 'DELETE' })).status).toBe(404)
    for (const a of [move, remind]) expect((await bob.req(`/api/scheduled-actions/${a.id}`, { method: 'DELETE' })).status).toBe(200)
  })

  it('personal reminders: own only, at a time or before the due date', async () => {
    const card = await newCard('Remind me')
    const post = (who: typeof alice, body: unknown) => who.req<CardReminder>(`/api/cards/${card.id}/reminders`, { method: 'POST', body })
    const at = new Date(Date.now() + 86_400_000).toISOString()
    const { status, data: fixed } = await post(bob, { at, note: '  Call back  ' })
    expect(status).toBe(200)
    expect(fixed).toMatchObject({ remindAt: at, beforeDueDays: null, note: 'Call back', sentAt: null })
    const { data: relative } = await post(bob, { beforeDueDays: 1, time: '09:00', timeZone: 'Europe/Berlin' })
    expect(relative).toMatchObject({ remindAt: null, beforeDueDays: 1, dueTime: '09:00', timeZone: 'Europe/Berlin' })
    expect((await post(bob, { at: new Date(Date.now() - 60_000).toISOString() })).status).toBe(400)
    expect((await post(bob, { beforeDueDays: 1, time: '25:00', timeZone: 'UTC' })).status).toBe(400)
    expect((await post(bob, { beforeDueDays: 1, time: '09:00', timeZone: 'Mars/Olympus' })).status).toBe(400)
    expect((await post(outsider, { at })).status).toBe(404)

    await bob.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { dueDate: '2099-07-10' } })
    const mine = (await bob.req<CardDetail>(`/api/cards/${card.id}`)).data.reminders
    expect(mine.map(r => [r.id, r.remindAt])).toEqual([[fixed.id, at], [relative.id, '2099-07-09T07:00:00.000Z']])
    expect((await alice.req<CardDetail>(`/api/cards/${card.id}`)).data.reminders).toEqual([])
    expect((await alice.req(`/api/reminders/${fixed.id}`, { method: 'DELETE' })).status).toBe(404)
    for (const r of [fixed, relative]) expect((await bob.req(`/api/reminders/${r.id}`, { method: 'DELETE' })).status).toBe(200)
  })
})

describe('board rules', () => {
  it('editors add, change and delete them; a matching change runs them when saved', async () => {
    const story = board.tags.find(t => t.name === 'story')!.id
    const post = (who: typeof alice, body: unknown) => who.req<BoardRule>(`/api/boards/${board.id}/rules`, { method: 'POST', body })
    expect((await post(bob, { event: 'card_created', actions: {} })).status).toBe(400)
    expect((await post(bob, { event: 'card_created', eventTagId: story, actions: { archive: true } })).status).toBe(400)
    expect((await post(outsider, { event: 'card_created', actions: { archive: true } })).status).toBe(403)
    const { status, data: rule } = await post(bob, {
      event: 'tag_added', eventTagId: story,
      conditions: { columnId: col('Backlog').id },
      actions: { moveColumnId: col('Review').id, priority: 'high' },
    })
    expect(status).toBe(200)
    expect(rule).toMatchObject({
      event: 'tag_added', eventTagId: story, eventUserId: null, active: true,
      conditions: { tagId: null, priority: null, columnId: col('Backlog').id, assigneeId: null },
      actions: { moveColumnId: col('Review').id, priority: 'high', addTagId: null, dueDays: null, archive: false },
    })

    const card = await newCard('Rule target')
    expect((await bob.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { tagIds: [story] } })).status).toBe(200)
    let { data } = await alice.req<BoardDetail>(`/api/boards/${board.id}`)
    expect(data.rules.map(r => r.id)).toEqual([rule.id])
    expect(data.cards.find(c => c.id === card.id)).toMatchObject({ columnId: col('Review').id, priority: 'high' })

    const paused = await bob.req<BoardRule>(`/api/board-rules/${rule.id}`, { method: 'PATCH', body: { active: false } })
    expect(paused.data.active).toBe(false)
    const changed = await bob.req<BoardRule>(`/api/board-rules/${rule.id}`, { method: 'PATCH', body: { event: 'commented', actions: { archive: true } } })
    expect(changed.data).toMatchObject({ event: 'commented', eventTagId: null, active: false, conditions: { columnId: null }, actions: { archive: true, moveColumnId: null } })
    expect((await outsider.req(`/api/board-rules/${rule.id}`, { method: 'PATCH', body: { active: true } })).status).toBe(404)
    ;({ data } = await alice.req<BoardDetail>(`/api/boards/${board.id}`))
    expect(data.rules[0]).toMatchObject({ event: 'commented' })
    expect((await alice.req(`/api/board-rules/${rule.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await alice.req(`/api/board-rules/${rule.id}`, { method: 'DELETE' })).status).toBe(404)
  })
})

describe('card details', () => {
  let cardId: string
  beforeAll(async () => { cardId = (await newCard('Details')).id })

  it('checklist: add, tick, reorder, delete', async () => {
    const add = (text: string) => alice.req<{ id: string }>(`/api/cards/${cardId}/checklist`, { method: 'POST', body: { text } })
    const a = (await add('one')).data
    const b = (await add('two')).data
    await alice.req(`/api/checklist-items/${a.id}`, { method: 'PATCH', body: { done: true } })
    await alice.req(`/api/checklist-items/${b.id}`, { method: 'PATCH', body: { aboveId: null, belowId: a.id } })
    expect((await bob.req(`/api/checklist-items/${a.id}`, { method: 'PATCH', body: {} })).status).toBe(400)

    const detail = (await bob.req<CardDetail>(`/api/cards/${cardId}`)).data
    expect(detail.checklists.map(l => [l.name, l.items.map(i => [i.text, i.done])])).toEqual([['Checklist', [['two', false], ['one', true]]]])
    const summary = (await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.cards.find(c => c.id === cardId)!
    expect(summary.checklist).toEqual({ done: 1, total: 2 })

    expect((await outsider.req(`/api/checklist-items/${a.id}`, { method: 'DELETE' })).status).toBe(404)
    expect((await alice.req(`/api/checklist-items/${a.id}`, { method: 'DELETE' })).status).toBe(200)
  })

  it('named checklists: add, rename, reorder, move items between them, delete', async () => {
    const card = (await newCard('Named lists')).id
    const addList = (name: string) => alice.req<Checklist>(`/api/cards/${card}/checklists`, { method: 'POST', body: { name } })
    const first = (await addList('First')).data
    const second = (await addList('Second')).data
    expect(first.items).toEqual([])
    expect((await addList(' ')).status).toBe(400)
    expect((await outsider.req(`/api/cards/${card}/checklists`, { method: 'POST', body: { name: 'Outsider' } })).status).toBe(404)

    const add = (text: string, checklistId?: string) =>
      alice.req<ChecklistItem>(`/api/cards/${card}/checklist`, { method: 'POST', body: { text, checklistId } })
    const a = (await add('a')).data // no checklistId: the first checklist
    expect(a.checklistId).toBe(first.id)
    const b = (await add('b', second.id)).data
    expect(b.checklistId).toBe(second.id)
    // A checklist of another card is refused.
    expect((await add('x', (await alice.req<Checklist>(`/api/cards/${cardId}/checklists`, { method: 'POST', body: { name: 'Elsewhere' } })).data.id)).status).toBe(404)

    // Move a into the second checklist above b, rename and reorder the lists.
    const moved = (await alice.req<ChecklistItem>(`/api/checklist-items/${a.id}`, { method: 'PATCH', body: { checklistId: second.id, aboveId: null, belowId: b.id } })).data
    expect(moved.checklistId).toBe(second.id)
    expect((await alice.req(`/api/checklists/${second.id}`, { method: 'PATCH', body: { name: 'Now', aboveId: null, belowId: first.id } })).status).toBe(200)
    expect((await outsider.req(`/api/checklists/${second.id}`, { method: 'PATCH', body: { name: 'Outsider' } })).status).toBe(404)

    let detail = (await bob.req<CardDetail>(`/api/cards/${card}`)).data
    expect(detail.checklists.map(l => [l.name, l.items.map(i => i.text)])).toEqual([['Now', ['a', 'b']], ['First', []]])

    expect((await outsider.req(`/api/checklists/${second.id}`, { method: 'DELETE' })).status).toBe(404)
    expect((await alice.req(`/api/checklists/${second.id}`, { method: 'DELETE' })).status).toBe(200)
    detail = (await bob.req<CardDetail>(`/api/cards/${card}`)).data
    expect(detail.checklists.map(l => [l.name, l.items.length])).toEqual([['First', 0]])
    expect((await alice.req(`/api/checklist-items/${a.id}`, { method: 'PATCH', body: { done: true } })).status).toBe(404)
  })

  it('comments: authors edit their own; owners delete any', async () => {
    const { data: c } = await bob.req<Comment>(`/api/cards/${cardId}/comments`, { method: 'POST', body: { body: 'Hi **all**' } })
    expect(c.authorName).toBe('Bob')
    expect((await alice.req(`/api/comments/${c.id}`, { method: 'PATCH', body: { body: 'edit' } })).status).toBe(404)
    expect((await bob.req(`/api/comments/${c.id}`, { method: 'PATCH', body: { body: 'edited' } })).status).toBe(200)
    expect((await bob.req(`/api/cards/${cardId}/comments`, { method: 'POST', body: { body: '   ' } })).status).toBe(400)
    expect((await outsider.req(`/api/cards/${cardId}/comments`, { method: 'POST', body: { body: 'x' } })).status).toBe(404)

    // Reactions: grouped per emoji, idempotent, own rows only.
    expect(c.reactions).toEqual([])
    const reactions = `/api/comments/${c.id}/reactions`
    await alice.req(reactions, { method: 'PUT', body: { emoji: '👍' } })
    await alice.req(reactions, { method: 'PUT', body: { emoji: '👍' } })
    const { data: both } = await bob.req(reactions, { method: 'PUT', body: { emoji: '👍' } })
    expect(both).toEqual([{ emoji: '👍', count: 2, mine: true, names: ['Alice', 'Bob'] }])
    expect((await bob.req(reactions, { method: 'PUT', body: { emoji: '🦄' } })).status).toBe(400)
    expect((await outsider.req(reactions, { method: 'PUT', body: { emoji: '👍' } })).status).toBe(404)
    expect((await bob.req(reactions, { method: 'DELETE', body: { emoji: '👍' } })).data).toEqual([{ emoji: '👍', count: 1, mine: false, names: ['Alice'] }])
    const detail = (await alice.req<CardDetail>(`/api/cards/${cardId}`)).data
    expect(detail.comments.find(x => x.id === c.id)!.reactions).toEqual([{ emoji: '👍', count: 1, mine: true, names: ['Alice'] }])

    expect((await alice.req(`/api/comments/${c.id}`, { method: 'DELETE' })).status).toBe(200)
  })

  it('attachments: upload, safe download headers, size limit, delete', async () => {
    const form = new FormData()
    form.append('file', new Blob(['<script>alert(1)</script>'], { type: 'text/html' }), 'evil.html')
    form.append('file', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'pic.png')
    const { data: files } = await alice.req<Attachment[]>(`/api/cards/${cardId}/attachments`, { method: 'POST', body: form })
    expect(files.map(f => f.name)).toEqual(['evil.html', 'pic.png'])

    const html = await bob.req(`/api/attachments/${files[0]!.id}`)
    expect(html.headers.get('content-type')).toBe('application/octet-stream')
    expect(html.headers.get('content-disposition')).toMatch(/^attachment;/)
    expect(html.headers.get('x-content-type-options')).toBe('nosniff')
    const png = await bob.req(`/api/attachments/${files[1]!.id}`)
    expect(png.headers.get('content-type')).toBe('image/png')
    expect(png.headers.get('content-disposition')).toMatch(/^inline;/)
    expect((await bob.req(`/api/attachments/${files[1]!.id}?download`)).headers.get('content-disposition')).toMatch(/^attachment;/)
    expect((await outsider.req(`/api/attachments/${files[0]!.id}`)).status).toBe(404)

    const big = new FormData()
    big.append('file', new Blob([new Uint8Array(10 * 1024 * 1024 + 1)]), 'big.bin')
    expect((await alice.req(`/api/cards/${cardId}/attachments`, { method: 'POST', body: big })).status).toBe(413)

    expect((await alice.req(`/api/attachments/${files[0]!.id}`, { method: 'DELETE' })).status).toBe(200)
  })

  it('activity lists what happened, newest first', async () => {
    const { data } = await bob.req<CardDetail>(`/api/cards/${cardId}`)
    expect(data.activity.map(a => a.kind).reverse()).toEqual(['created', 'commented', 'attached', 'attached', 'detached'])
    expect(data.activity.at(-1)!.actorName).toBe('Alice')
  })
})

describe('watchers and links', () => {
  it('watch and unwatch; creators and commenters watch automatically', async () => {
    const card = await newCard('Watched')
    expect(card.watching).toBe(true)
    const watch = (u: typeof bob, method: string) => u.req<{ watching: boolean }>(`/api/cards/${card.id}/watch`, { method })
    expect((await watch(bob, 'PUT')).data).toEqual({ watching: true })
    expect((await watch(bob, 'PUT')).status).toBe(200)
    expect((await watch(outsider, 'PUT')).status).toBe(404)

    let detail = (await alice.req<CardDetail>(`/api/cards/${card.id}`)).data
    expect(detail.watching).toBe(true)
    expect(detail.watchers.map(w => w.name)).toEqual(['Alice', 'Bob'])
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.cards.find(c => c.id === card.id)!.watching).toBe(true)

    expect((await watch(bob, 'DELETE')).data).toEqual({ watching: false })
    detail = (await bob.req<CardDetail>(`/api/cards/${card.id}`)).data
    expect(detail.watching).toBe(false)
    expect(detail.watchers.map(w => w.name)).toEqual(['Alice'])

    await bob.req(`/api/cards/${card.id}/comments`, { method: 'POST', body: { body: 'following' } })
    expect((await bob.req<CardDetail>(`/api/cards/${card.id}`)).data.watching).toBe(true)
  })

  it('watching a column notifies about cards arriving in it, once per person', async () => {
    const review = col('Review').id
    const watchColumn = (u: typeof bob, method: string, id = review) => u.req<{ watching: boolean }>(`/api/columns/${id}/watch`, { method })
    expect((await watchColumn(bob, 'PUT')).data).toEqual({ watching: true })
    expect((await watchColumn(bob, 'PUT')).status).toBe(200)
    expect((await watchColumn(outsider, 'PUT')).status).toBe(404)
    expect((await watchColumn(bob, 'PUT', randomUUID())).status).toBe(404)
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.watchedColumnIds).toEqual([review])
    expect((await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.watchedColumnIds).toEqual([])

    // Bob is assigned to the card too: still one notification for the move.
    const card = await newCard('Into review')
    await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { assigneeIds: [userId('Bob')] } })
    await alice.req(`/api/cards/${card.id}/move`, { method: 'POST', body: { columnId: review, aboveId: null, belowId: null } })
    const created = (await alice.req<Card>(`/api/boards/${boardId}/cards`, { method: 'POST', body: { columnId: review, title: 'Born in review' } })).data
    // (Rules of earlier tests may add more activity, such as assignments, to cards entering Review.)
    const mine = (await bob.req<Inbox>('/api/notifications')).data.items.filter(n => n.cardId === card.id || n.cardId === created.id)
    expect(new Set(mine.map(n => n.activity.id)).size).toBe(mine.length)
    expect(mine.filter(n => ['created', 'moved'].includes(n.activity.kind)).map(n => [n.cardId, n.activity.kind])).toEqual([[created.id, 'created'], [card.id, 'moved']])
    const byColumn = (await bob.req<Inbox>('/api/notifications?event=column')).data.items.filter(n => n.cardId === card.id || n.cardId === created.id)
    expect(byColumn.map(n => n.activity.kind)).toEqual(['created', 'moved'])
    const moves = (await bob.req<Inbox>('/api/notifications?event=moved')).data.items.filter(n => n.cardId === card.id)
    expect(moves).toEqual([])

    expect((await watchColumn(bob, 'DELETE')).data).toEqual({ watching: false })
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.watchedColumnIds).toEqual([])
  })

  it('links cards of the same board; viewers read, editors add and remove', async () => {
    const [a, b, c] = [await newCard('Blocker'), await newCard('Blocked'), await newCard('Related')]
    const addLink = (u: typeof bob, from: string, toCardId: string, kind = 'blocks') =>
      u.req<CardLink>(`/api/cards/${from}/links`, { method: 'POST', body: { toCardId, kind } })

    const created = await addLink(bob, a.id, b.id)
    expect(created.status).toBe(200)
    expect(created.data).toMatchObject({ kind: 'blocks', direction: 'out', card: { id: b.id, title: 'Blocked', columnTitle: 'Backlog', archived: false, completed: false } })
    expect((await addLink(bob, a.id, b.id)).status).toBe(409)
    expect((await addLink(bob, b.id, a.id)).status).toBe(409)
    expect((await addLink(bob, a.id, a.id)).status).toBe(400)
    expect((await addLink(bob, a.id, b.id, 'nope')).status).toBe(400)
    expect((await addLink(outsider, a.id, b.id, 'relates')).status).toBe(404)
    expect((await addLink(alice, c.id, a.id, 'relates')).status).toBe(200)

    // "Blocked by": stored as the other card blocking this one, returned from this card's side.
    const [d, e] = [await newCard('Waiting'), await newCard('Prerequisite')]
    const reverse = await bob.req<CardLink>(`/api/cards/${d.id}/links`, { method: 'POST', body: { toCardId: e.id, kind: 'blocks', direction: 'in' } })
    expect(reverse.status).toBe(200)
    expect(reverse.data).toMatchObject({ kind: 'blocks', direction: 'in', card: { id: e.id } })
    expect((await bob.req<CardDetail>(`/api/cards/${e.id}`)).data.links).toContainEqual(expect.objectContaining({ id: reverse.data.id, direction: 'out', card: expect.objectContaining({ id: d.id }) }))
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.cards.find(x => x.id === d.id)!.blockerIds).toEqual([e.id])
    expect((await bob.req(`/api/card-links/${reverse.data.id}`, { method: 'DELETE' })).status).toBe(200)

    const other = (await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Other', template: 'basic' } })).data.id
    extraBoards.push(other)
    const otherBoard = (await alice.req<BoardDetail>(`/api/boards/${other}`)).data
    const foreign = (await alice.req<Card>(`/api/boards/${other}/cards`, { method: 'POST', body: { columnId: otherBoard.columns[0]!.id, title: 'Foreign' } })).data
    expect((await addLink(alice, a.id, foreign.id)).status).toBe(400)

    const vic = await signUp('Vic')
    await alice.req(`/api/boards/${boardId}/members`, { method: 'POST', body: { email: vic.email, role: 'viewer' } })
    expect((await addLink(vic, c.id, b.id, 'relates')).status).toBe(403)
    const detail = (await vic.req<CardDetail>(`/api/cards/${a.id}`)).data
    expect(detail.links.map(l => [l.kind, l.direction, l.card.title])).toEqual([['blocks', 'out', 'Blocked'], ['relates', 'in', 'Related']])
    // A completed linked card says so (it no longer blocks), and again not once reopened.
    const completedLink = async (completed: boolean) => {
      expect((await bob.req(`/api/cards/${a.id}`, { method: 'PATCH', body: { completed } })).status).toBe(200)
      return (await vic.req<CardDetail>(`/api/cards/${b.id}`)).data.links.find(l => l.card.id === a.id)!.card.completed
    }
    expect(await completedLink(true)).toBe(true)
    expect(await completedLink(false)).toBe(false)
    const onBoard = (await vic.req<BoardDetail>(`/api/boards/${boardId}`)).data.cards.find(x => x.id === b.id)!
    expect(onBoard.blockerIds).toEqual([a.id])
    expect((await vic.req(`/api/card-links/${created.data.id}`, { method: 'DELETE' })).status).toBe(404)
    expect((await bob.req(`/api/card-links/${created.data.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await alice.req<CardDetail>(`/api/cards/${b.id}`)).data.links).toEqual([])
    expect((await alice.req<CardDetail>(`/api/cards/${b.id}`)).data.activity.map(x => x.kind).slice(0, 2)).toEqual(['unlinked', 'linked'])
  })

  it('exports links by card index and imports them', async () => {
    const [a, b] = [await newCard('Export blocker'), await newCard('Export blocked')]
    await alice.req(`/api/cards/${a.id}/links`, { method: 'POST', body: { toCardId: b.id, kind: 'blocks' } })
    const exported = (await alice.req<string | Record<string, unknown>>(`/api/boards/${boardId}/export?format=json`)).data
    const data = typeof exported === 'string' ? JSON.parse(exported) : exported
    const titles = (data.cards as { title: string }[]).map(c => c.title)
    expect(data.links).toContainEqual({ from: titles.indexOf('Export blocker'), to: titles.indexOf('Export blocked'), kind: 'blocks' })

    // A reversed copy of the link would close a cycle and is skipped, as are bad indexes.
    const extra = [{ from: titles.indexOf('Export blocked'), to: titles.indexOf('Export blocker'), kind: 'blocks' }, { from: 0, to: 99999, kind: 'relates' }]
    const res = await alice.req<{ id: string, skipped: { links: number } }>('/api/boards/import', { method: 'POST', body: { name: 'Imported links', data: { ...data, links: [...data.links, ...extra] } } })
    expect(res.status).toBe(200)
    extraBoards.push(res.data.id)
    expect(res.data.skipped.links).toBe(2)
    const copy = (await alice.req<BoardDetail>(`/api/boards/${res.data.id}`)).data
    const blocker = copy.cards.find(c => c.title === 'Export blocker')!
    expect(copy.cards.find(c => c.title === 'Export blocked')!.blockerIds).toEqual([blocker.id])
  })
})

describe('custom fields', () => {
  it('editors define fields and set values; viewers read; values are validated', async () => {
    const { data: { id: fb } } = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Fields', template: 'basic' } })
    extraBoards.push(fb)
    const val = await signUp('Val')
    await alice.req(`/api/boards/${fb}/members`, { method: 'POST', body: { email: val.email, role: 'viewer' } })
    await alice.req(`/api/boards/${fb}/members`, { method: 'POST', body: { email: bob.email, role: 'editor' } })
    const column = (await alice.req<BoardDetail>(`/api/boards/${fb}`)).data.columns[0]!
    const { data: card } = await alice.req<Card>(`/api/boards/${fb}/cards`, { method: 'POST', body: { columnId: column.id, title: 'Deal' } })
    expect(card.fields).toEqual({})

    const add = (who: typeof alice, body: unknown) => who.req<BoardField>(`/api/boards/${fb}/fields`, { method: 'POST', body })
    const size = (await add(alice, { name: 'Size', kind: 'select', options: [{ label: 'S', color: '#22C55E' }, { label: 'L', color: '#ef4444' }], showOnCard: true })).data
    expect(size.options.map(o => [o.label, o.color])).toEqual([['S', '#22c55e'], ['L', '#ef4444']])
    expect(size.options.every(o => o.id)).toBe(true)
    const amount = (await add(bob, { name: 'Amount', kind: 'number' })).data
    const site = (await add(bob, { name: 'Site', kind: 'url' })).data
    expect((await add(alice, { name: 'size', kind: 'text' })).status).toBe(409)
    expect((await add(alice, { name: 'Bad', kind: 'colour' })).status).toBe(400)
    expect((await add(val, { name: 'Nope', kind: 'text' })).status).toBe(403)

    const put = (who: typeof alice, field: BoardField, value: unknown) =>
      who.req<{ value: unknown }>(`/api/cards/${card.id}/fields/${field.id}`, { method: 'PUT', body: { value } })
    expect((await put(bob, size, size.options[1]!.id)).data).toEqual({ value: size.options[1]!.id })
    expect((await put(bob, amount, 1200.5)).status).toBe(200)
    expect((await put(bob, amount, 'lots')).status).toBe(400)
    expect((await put(bob, size, 'nope')).status).toBe(400)
    expect((await put(bob, site, 'javascript:alert(1)')).status).toBe(400)
    expect((await put(bob, site, { x: 1 })).status).toBe(400)
    expect((await put(val, amount, 3)).status).toBe(403)
    expect((await put(val, amount, null)).status).toBe(403)
    expect((await put(outsider, amount, 3)).status).toBe(404)

    const board = (await val.req<BoardDetail>(`/api/boards/${fb}`)).data
    expect(board.fields.map(f => f.name)).toEqual(['Size', 'Amount', 'Site'])
    expect(board.cards[0]!.fields).toEqual({ [size.id]: size.options[1]!.id, [amount.id]: 1200.5 })
    const detail = (await val.req<CardDetail>(`/api/cards/${card.id}`)).data
    expect(detail.fields).toEqual(board.cards[0]!.fields)
    expect(detail.activity.filter(a => a.kind === 'field').map(a => a.data)).toEqual([
      { field: 'Amount', kind: 'number', from: null, to: '1200.5' },
      { field: 'Size', kind: 'select', from: null, to: 'L' },
    ])

    // Reorder: Site first. Removing option L clears the card's Size.
    expect((await bob.req<BoardField>(`/api/fields/${site.id}`, { method: 'PATCH', body: { aboveId: null, belowId: size.id } })).status).toBe(200)
    expect((await val.req(`/api/fields/${site.id}`, { method: 'PATCH', body: { name: 'x' } })).status).toBe(404)
    const patched = await alice.req<BoardField>(`/api/fields/${size.id}`, { method: 'PATCH', body: { options: [size.options[0]], name: 'T-shirt' } })
    expect(patched.data).toMatchObject({ name: 'T-shirt', options: [size.options[0]] })
    expect((await alice.req(`/api/fields/${amount.id}`, { method: 'PATCH', body: { options: [{ label: 'x', color: '#000000' }] } })).status).toBe(400)
    const after = (await alice.req<BoardDetail>(`/api/boards/${fb}`)).data
    expect(after.fields.map(f => f.name)).toEqual(['Site', 'T-shirt', 'Amount'])
    expect(after.cards[0]!.fields).toEqual({ [amount.id]: 1200.5 })

    expect((await put(bob, amount, null)).data).toEqual({ value: null })
    expect((await put(bob, amount, 7)).status).toBe(200)
    expect((await val.req(`/api/fields/${amount.id}`, { method: 'DELETE' })).status).toBe(404)
    expect((await bob.req(`/api/fields/${amount.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await alice.req<BoardDetail>(`/api/boards/${fb}`)).data.cards[0]!.fields).toEqual({})
  })

  it('exports, imports and copies fields and values', async () => {
    const { data: { id: fb } } = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Fields export', template: 'basic' } })
    extraBoards.push(fb)
    const column = (await alice.req<BoardDetail>(`/api/boards/${fb}`)).data.columns[0]!
    const { data: card } = await alice.req<Card>(`/api/boards/${fb}/cards`, { method: 'POST', body: { columnId: column.id, title: 'Valued' } })
    const size = (await alice.req<BoardField>(`/api/boards/${fb}/fields`, { method: 'POST', body: { name: 'Size', kind: 'select', options: [{ label: 'L', color: '#ef4444' }] } })).data
    const done = (await alice.req<BoardField>(`/api/boards/${fb}/fields`, { method: 'POST', body: { name: 'Done', kind: 'checkbox', showOnCard: true } })).data
    await alice.req(`/api/cards/${card.id}/fields/${size.id}`, { method: 'PUT', body: { value: size.options[0]!.id } })
    await alice.req(`/api/cards/${card.id}/fields/${done.id}`, { method: 'PUT', body: { value: true } })

    const exported = (await alice.req<string | Record<string, unknown>>(`/api/boards/${fb}/export?format=json`)).data
    const data = typeof exported === 'string' ? JSON.parse(exported) : exported
    expect(data.fields).toEqual([
      { name: 'Size', kind: 'select', options: [{ label: 'L', color: '#ef4444' }], showOnCard: false },
      { name: 'Done', kind: 'checkbox', options: [], showOnCard: true },
    ])
    expect(data.cards[0].fieldValues).toEqual({ Size: 'L', Done: true })
    const csv = (await alice.req<string>(`/api/boards/${fb}/export?format=csv`)).data
    expect(csv.split('\r\n')[0]).toMatch(/"Size","Done"$/)
    expect(csv.split('\r\n')[1]).toMatch(/"L","yes"$/)

    data.cards[0].fieldValues = { ...data.cards[0].fieldValues, Missing: 1, done: 'not a boolean' }
    const res = await alice.req<{ id: string, skipped: { fieldValues: number } }>('/api/boards/import', { method: 'POST', body: { name: 'Imported fields', data } })
    expect(res.status).toBe(200)
    extraBoards.push(res.data.id)
    expect(res.data.skipped.fieldValues).toBe(2)
    const imported = (await alice.req<BoardDetail>(`/api/boards/${res.data.id}`)).data
    const [iSize, iDone] = imported.fields
    expect(iSize).toMatchObject({ name: 'Size', kind: 'select', options: [{ label: 'L', color: '#ef4444' }] })
    expect(iSize!.id).not.toBe(size.id)
    expect(imported.cards[0]!.fields).toEqual({ [iSize!.id]: iSize!.options[0]!.id, [iDone!.id]: true })

    const { data: copy } = await alice.req<{ id: string }>(`/api/boards/${fb}/copy`, { method: 'POST', body: { name: 'Fields copy' } })
    extraBoards.push(copy.id)
    const copied = (await alice.req<BoardDetail>(`/api/boards/${copy.id}`)).data
    expect(copied.fields.map(f => f.name)).toEqual(['Size', 'Done'])
    expect(Object.values(copied.cards[0]!.fields)).toEqual(expect.arrayContaining([size.options[0]!.id, true]))
  })
})

describe('column groups', () => {
  it('editors manage groups; viewers read; export, import and copy keep them', async () => {
    const { data: { id: gb } } = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Groups', template: 'basic' } })
    extraBoards.push(gb)
    const val = await signUp('Gita')
    await alice.req(`/api/boards/${gb}/members`, { method: 'POST', body: { email: val.email, role: 'viewer' } })
    const [todo, doing, done] = (await alice.req<BoardDetail>(`/api/boards/${gb}`)).data.columns
    const add = (who: typeof alice, body: unknown) => who.req<ColumnGroup>(`/api/boards/${gb}/column-groups`, { method: 'POST', body })

    const dev = (await add(alice, { name: 'Dev', color: '#3B82F6', columnIds: [doing!.id, todo!.id] })).data
    expect(dev).toMatchObject({ name: 'Dev', color: '#3b82f6', columnIds: [todo!.id, doing!.id] })
    const qa = (await add(alice, { name: 'QA', columnIds: [doing!.id, done!.id] })).data
    expect((await add(alice, { name: 'dev' })).status).toBe(409)
    expect((await add(val, { name: 'Nope' })).status).toBe(403)

    const otherBoard = (await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Other', template: 'basic' } })).data.id
    extraBoards.push(otherBoard)
    const foreign = (await alice.req<BoardDetail>(`/api/boards/${otherBoard}`)).data.columns[0]!
    expect((await alice.req(`/api/column-groups/${dev.id}`, { method: 'PATCH', body: { columnIds: [foreign.id] } })).status).toBe(400)

    const patched = await alice.req<ColumnGroup>(`/api/column-groups/${qa.id}`, { method: 'PATCH', body: { columnIds: [done!.id], aboveId: null, belowId: dev.id, name: 'Test' } })
    expect(patched.data).toMatchObject({ name: 'Test', columnIds: [done!.id] })
    expect((await val.req(`/api/column-groups/${qa.id}`, { method: 'PATCH', body: { name: 'x' } })).status).toBe(404)
    const { data: col } = await alice.req<{ id: string }>(`/api/boards/${gb}/columns`, { method: 'POST', body: { title: 'Review', groupId: dev.id } })

    const board = (await val.req<BoardDetail>(`/api/boards/${gb}`)).data
    expect(board.columnGroups.map(g => [g.name, g.columnIds])).toEqual([['Test', [done!.id]], ['Dev', [todo!.id, doing!.id, col.id]]])

    const exported = (await alice.req<string | Record<string, unknown>>(`/api/boards/${gb}/export?format=json`)).data
    const data = typeof exported === 'string' ? JSON.parse(exported) : exported
    expect(data.columnGroups).toEqual([
      { name: 'Test', color: null, columns: [done!.title] },
      { name: 'Dev', color: '#3b82f6', columns: [todo!.title, doing!.title, 'Review'] },
    ])
    data.columnGroups[0].columns.push('Missing')
    const res = await alice.req<{ id: string }>('/api/boards/import', { method: 'POST', body: { name: 'Imported groups', data } })
    expect(res.status).toBe(200)
    extraBoards.push(res.data.id)
    const imported = (await alice.req<BoardDetail>(`/api/boards/${res.data.id}`)).data
    const title = new Map(imported.columns.map(c => [c.id, c.title]))
    expect(imported.columnGroups.map(g => [g.name, g.columnIds.map(c => title.get(c))])).toEqual([['Test', [done!.title]], ['Dev', [todo!.title, doing!.title, 'Review']]])

    const { data: copy } = await alice.req<{ id: string }>(`/api/boards/${gb}/copy`, { method: 'POST', body: { name: 'Groups copy' } })
    extraBoards.push(copy.id)
    expect((await alice.req<BoardDetail>(`/api/boards/${copy.id}`)).data.columnGroups.map(g => g.columnIds.length)).toEqual([1, 3])

    expect((await val.req(`/api/column-groups/${dev.id}`, { method: 'DELETE' })).status).toBe(404)
    expect((await alice.req(`/api/column-groups/${dev.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await alice.req<BoardDetail>(`/api/boards/${gb}`)).data.columnGroups.map(g => g.name)).toEqual(['Test'])
  })
})

describe('assignee groups', () => {
  it('editors manage groups of members; viewers read; export, import and copy keep them', async () => {
    const { data: { id: ab } } = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'People groups', template: 'basic' } })
    extraBoards.push(ab)
    const val = await signUp('Greta')
    await alice.req(`/api/boards/${ab}/members`, { method: 'POST', body: { email: val.email, role: 'viewer' } })
    const me = (await alice.req<BoardDetail>(`/api/boards/${ab}`)).data.members.find(m => m.email === alice.email)!.userId
    const valId = (await alice.req<BoardDetail>(`/api/boards/${ab}`)).data.members.find(m => m.email === val.email)!.userId
    const add = (who: typeof alice, body: unknown) => who.req<AssigneeGroup>(`/api/boards/${ab}/assignee-groups`, { method: 'POST', body })

    const crew = (await add(alice, { name: 'Crew', userIds: [me, valId, me] })).data
    expect(crew).toMatchObject({ name: 'Crew' })
    expect([...crew.userIds].sort()).toEqual([me, valId].sort())
    expect((await add(alice, { name: 'crew' })).status).toBe(409)
    expect((await add(val, { name: 'Nope' })).status).toBe(403)
    // Only people with access to the board.
    expect((await add(alice, { name: 'Outside', userIds: [randomUUID()] })).status).toBe(403)

    const patched = await alice.req<AssigneeGroup>(`/api/assignee-groups/${crew.id}`, { method: 'PATCH', body: { name: 'Core', userIds: [me] } })
    expect(patched.data).toEqual({ id: crew.id, name: 'Core', userIds: [me] })
    expect((await val.req(`/api/assignee-groups/${crew.id}`, { method: 'PATCH', body: { name: 'x' } })).status).toBe(404)
    expect((await val.req<BoardDetail>(`/api/boards/${ab}`)).data.assigneeGroups).toEqual([{ id: crew.id, name: 'Core', userIds: [me] }])

    const exported = (await alice.req<string | Record<string, unknown>>(`/api/boards/${ab}/export?format=json`)).data
    const data = typeof exported === 'string' ? JSON.parse(exported) : exported
    expect(data.assigneeGroups).toEqual([{ name: 'Core', members: [alice.email] }])
    data.assigneeGroups[0].members.push('nobody@example.invalid')
    const res = await alice.req<{ id: string, unmatched: string[] }>('/api/boards/import', { method: 'POST', body: { name: 'Imported people groups', data } })
    expect(res.status).toBe(200)
    extraBoards.push(res.data.id)
    expect(res.data.unmatched).toContain('nobody@example.invalid')
    expect((await alice.req<BoardDetail>(`/api/boards/${res.data.id}`)).data.assigneeGroups.map(g => [g.name, g.userIds])).toEqual([['Core', [me]]])

    const { data: copy } = await alice.req<{ id: string }>(`/api/boards/${ab}/copy`, { method: 'POST', body: { name: 'People groups copy' } })
    extraBoards.push(copy.id)
    expect((await alice.req<BoardDetail>(`/api/boards/${copy.id}`)).data.assigneeGroups.map(g => [g.name, g.userIds])).toEqual([['Core', [me]]])

    expect((await val.req(`/api/assignee-groups/${crew.id}`, { method: 'DELETE' })).status).toBe(404)
    expect((await alice.req(`/api/assignee-groups/${crew.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await alice.req<BoardDetail>(`/api/boards/${ab}`)).data.assigneeGroups).toEqual([])
  })
})

describe('saved views', () => {
  it('personal and shared views: saved, validated, listed on the board', async () => {
    const { data: { id: vb } } = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Views', template: 'basic' } })
    extraBoards.push(vb)
    const val = await signUp('Vera')
    await alice.req(`/api/boards/${vb}/members`, { method: 'POST', body: { email: val.email, role: 'viewer' } })
    const config = { view: 'list', groupBy: 'priority', columnGroupId: null, filter: { text: 'bug', tagIds: [], assigneeIds: ['none'], priorities: ['high'], due: 'week', fields: {} } }
    const add = (who: typeof alice, body: unknown) => who.req<SavedView>(`/api/boards/${vb}/saved-views`, { method: 'POST', body })

    const mine = (await add(alice, { name: ' Mine ', config })).data
    expect(mine).toMatchObject({ name: 'Mine', shared: false, config })
    const team = (await add(alice, { name: 'Team', shared: true, config: { ...config, view: 'calendar' } })).data
    expect(team.shared).toBe(true)
    const taken = await add(alice, { name: 'mine', config })
    expect(taken.status).toBe(409)
    // Forms show "name taken" only for this problem, not for every 409.
    expect((taken.data as unknown as { data?: { problem?: string } }).data?.problem).toBe('nameTaken')
    expect((await add(alice, { name: 'Bad', config: { ...config, view: 'gantt' } })).status).toBe(400)
    expect((await add(val, { name: 'Nope', shared: true, config })).status).toBe(403)
    const valView = (await add(val, { name: 'Mine', config })).data

    expect((await alice.req<BoardDetail>(`/api/boards/${vb}`)).data.savedViews.map(v => v.name)).toEqual(['Mine', 'Team'])
    expect((await val.req<BoardDetail>(`/api/boards/${vb}`)).data.savedViews.map(v => [v.name, v.shared])).toEqual([['Mine', false], ['Team', true]])

    const patched = await alice.req<SavedView>(`/api/saved-views/${mine.id}`, { method: 'PATCH', body: { name: 'Bugs', config: { ...config, view: 'board' } } })
    expect(patched.data).toMatchObject({ name: 'Bugs', config: { view: 'board' } })
    expect((await alice.req(`/api/saved-views/${mine.id}`, { method: 'PATCH', body: {} })).status).toBe(400)
    expect((await val.req(`/api/saved-views/${team.id}`, { method: 'PATCH', body: { name: 'x' } })).status).toBe(404)
    expect((await alice.req(`/api/saved-views/${valView.id}`, { method: 'DELETE' })).status).toBe(404)
    expect((await val.req(`/api/saved-views/${valView.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await alice.req(`/api/saved-views/${team.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await val.req<BoardDetail>(`/api/boards/${vb}`)).data.savedViews).toEqual([])
  })
})

describe('scheduling, time and cover', () => {
  it('start date, estimate: saved, validated, shown on the board', async () => {
    const card = await newCard('Scheduled')
    const { data } = await alice.req<Card>(`/api/cards/${card.id}`, { method: 'PATCH', body: { startDate: '2026-11-01', dueDate: '2026-11-03', estimate: 2.5 } })
    expect(data).toMatchObject({ startDate: '2026-11-01', dueDate: '2026-11-03', estimate: 2.5 })
    const late = await alice.req<{ statusMessage?: string, message?: string }>(`/api/cards/${card.id}`, { method: 'PATCH', body: { startDate: '2026-11-04' } })
    expect(late.status).toBe(400)
    expect(JSON.stringify(late.data)).toContain('start date')
    expect((await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { estimate: -1 } })).status).toBe(400)
    const onBoard = (await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.cards.find(c => c.id === card.id)!
    expect(onBoard).toMatchObject({ startDate: '2026-11-01', estimate: 2.5, timeMinutes: 0, coverAttachmentId: null })
    const kinds = (await bob.req<CardDetail>(`/api/cards/${card.id}`)).data.activity.map(a => a.kind)
    expect(kinds).toEqual(expect.arrayContaining(['start', 'due', 'estimate']))
  })

  it('time entries: log, edit own, delete; totals on the card and board', async () => {
    const card = await newCard('Timed')
    const log = (who: typeof alice, body: unknown) => who.req<TimeEntry>(`/api/cards/${card.id}/time`, { method: 'POST', body })
    const { status, data: a } = await log(alice, { minutes: 90, spentOn: '2026-10-01', note: 'pairing' })
    expect(status).toBe(200)
    expect(a).toMatchObject({ minutes: 90, spentOn: '2026-10-01', note: 'pairing', userName: 'Alice' })
    const { data: b } = await log(bob, { minutes: 30 })
    expect(b.spentOn).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect((await log(alice, { minutes: 0 })).status).toBe(400)
    expect((await log(outsider, { minutes: 5 })).status).toBe(404)

    expect((await alice.req(`/api/time-entries/${b.id}`, { method: 'PATCH', body: { minutes: 10 } })).status).toBe(404)
    const edited = await bob.req<TimeEntry>(`/api/time-entries/${b.id}`, { method: 'PATCH', body: { minutes: 45, note: 'review' } })
    expect(edited.data).toMatchObject({ minutes: 45, note: 'review', userName: 'Bob' })
    expect((await bob.req(`/api/time-entries/${b.id}`, { method: 'PATCH', body: {} })).status).toBe(400)

    const detail = (await bob.req<CardDetail>(`/api/cards/${card.id}`)).data
    expect(detail.timeTotal).toBe(135)
    expect(detail.timeEntries.map(e => e.minutes)).toEqual([45, 90])
    const onBoard = (await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.cards.find(c => c.id === card.id)!
    expect(onBoard.timeMinutes).toBe(135)

    // Bob cannot delete Alice's entry; Alice owns the board and can delete Bob's.
    expect((await bob.req(`/api/time-entries/${a.id}`, { method: 'DELETE' })).status).toBe(404)
    expect((await alice.req(`/api/time-entries/${b.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await bob.req<CardDetail>(`/api/cards/${card.id}`)).data.timeTotal).toBe(90)
  })

  it('cover: only an image of the same card; cleared when the image is deleted', async () => {
    const card = await newCard('Covered')
    const other = await newCard('Other')
    const upload = async (cardId: string, name: string, type: string) => {
      const form = new FormData()
      form.append('file', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type }), name)
      return (await alice.req<Attachment[]>(`/api/cards/${cardId}/attachments`, { method: 'POST', body: form })).data[0]!
    }
    const png = await upload(card.id, 'pic.png', 'image/png')
    const txt = await upload(card.id, 'notes.txt', 'text/plain')
    const elsewhere = await upload(other.id, 'other.png', 'image/png')
    const setCover = (id: string | null) => bob.req<Card>(`/api/cards/${card.id}`, { method: 'PATCH', body: { coverAttachmentId: id } })

    expect((await setCover(txt.id)).status).toBe(400)
    expect((await setCover(elsewhere.id)).status).toBe(400)
    expect((await setCover(png.id)).data.coverAttachmentId).toBe(png.id)
    expect((await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.cards.find(c => c.id === card.id)!.coverAttachmentId).toBe(png.id)

    await alice.req(`/api/attachments/${png.id}`, { method: 'DELETE' })
    expect((await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.cards.find(c => c.id === card.id)!.coverAttachmentId).toBeNull()
  })
})

describe('copy and export', () => {
  it('copies a board with cards into a new personal board', async () => {
    const { data } = await bob.req<{ id: string }>(`/api/boards/${boardId}/copy`, { method: 'POST', body: { name: 'Bob copy', withCards: true } })
    extraBoards.push(data.id)
    const copy = (await bob.req<BoardDetail>(`/api/boards/${data.id}`)).data
    expect(copy.role).toBe('owner')
    // Earlier tests add columns, so compare with the board as it is now.
    const source = (await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data
    expect(copy.columns.map(c => c.title)).toEqual(source.columns.map(c => c.title))
    expect(copy.cards.length).toBeGreaterThan(0)
    // Alice has no access to Bob's copy, so she is dropped from assignees and rules.
    expect(copy.cards.flatMap(c => c.assigneeIds)).not.toContain(userId('Alice'))
    const assignRules = (b: BoardDetail) => b.columns.flatMap(c => c.rules).flatMap(r => r.kind === 'assign_to' ? [r.userId] : [])
    expect(assignRules(source)).toContain(userId('Alice'))
    expect(assignRules(copy)).toEqual(assignRules(source).filter(id => id !== userId('Alice')))
    await bob.req(`/api/boards/${data.id}/members`, { method: 'POST', body: { email: alice.email, role: 'owner' } })
  })

  it('outsiders cannot copy', async () => {
    expect((await outsider.req(`/api/boards/${boardId}/copy`, { method: 'POST', body: { name: 'Steal' } })).status).toBe(403)
  })

  it('exports JSON and CSV', async () => {
    const json = await bob.req<string>(`/api/boards/${boardId}/export?format=json`)
    expect(json.headers.get('content-disposition')).toContain('API-test.json')
    const parsed = typeof json.data === 'string' ? JSON.parse(json.data) : json.data
    expect(parsed.name).toBe('API test')
    expect(parsed.cards.find((c: { title: string }) => c.title === 'Details').checklists)
      .toEqual([{ name: 'Checklist', items: [{ text: 'two', done: false }] }, { name: 'Elsewhere', items: [] }])

    await alice.req(`/api/boards/${boardId}/cards`, { method: 'POST', body: { columnId: col('Backlog').id, title: '=HYPERLINK("x")' } })
    const csv = await bob.req<string>(`/api/boards/${boardId}/export?format=csv`)
    expect(csv.headers.get('content-type')).toContain('text/csv')
    expect(csv.data).toContain('"Column","Title"')
    // Formula injection is neutralised.
    expect(csv.data).toContain(`"'=HYPERLINK(""x"")"`)
    expect((await outsider.req(`/api/boards/${boardId}/export`)).status).toBe(404)
  })
})

describe('board background', () => {
  const upload = (who: typeof alice, bytes: Buffer, name = 'bg.png') => {
    const form = new FormData()
    form.append('file', new Blob([bytes], { type: 'image/png' }), name)
    return who.req<{ background: BoardDetail['background'] }>(`/api/boards/${boardId}/background`, { method: 'POST', body: form })
  }
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

  it('owners set presets; unknown presets and editors are refused', async () => {
    const put = (who: typeof alice, body: unknown) => who.req<{ background: unknown }>(`/api/boards/${boardId}/background`, { method: 'PUT', body })
    // The Kanso logo goes on colours and gradients, not photos.
    const withLogo = await put(alice, { kind: 'gradient', value: 'ocean', logo: true })
    expect(withLogo.status).toBe(200)
    expect(withLogo.data.background).toEqual({ kind: 'gradient', value: 'ocean', logo: true })
    expect((await put(alice, { kind: 'photo', value: 'alps', logo: true })).status).toBe(400)
    expect((await put(alice, { kind: 'gradient', value: 'sunset' })).status).toBe(200)
    expect((await put(alice, { kind: 'gradient', value: 'nope' })).status).toBe(400)
    expect((await put(alice, { kind: 'upload', value: 'abc' })).status).toBe(400)
    expect((await put(bob, { kind: 'color', value: '#123456' })).status).toBe(404)
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.background).toEqual({ kind: 'gradient', value: 'sunset' })
    const tiles = (await bob.req<BoardSummary[]>('/api/boards')).data
    expect(tiles.find(b => b.id === boardId)!.background).toEqual({ kind: 'gradient', value: 'sunset' })
  })

  it('uploads an image, serves it to members, and copies it', async () => {
    expect((await upload(alice, Buffer.from('<html><script>alert(1)</script>'), 'x.png')).status).toBe(400)
    expect((await upload(bob, png)).status).toBe(403)
    const { data } = await upload(alice, png)
    expect(data.background).toMatchObject({ kind: 'upload' })
    const image = await bob.req<Buffer>(`/api/boards/${boardId}/background`)
    expect(image.headers.get('content-type')).toBe('image/png')
    expect(image.headers.get('x-content-type-options')).toBe('nosniff')
    expect(Buffer.compare(image.data, png)).toBe(0)
    expect((await outsider.req(`/api/boards/${boardId}/background`)).status).toBe(404)

    const copy = await alice.req<{ id: string }>(`/api/boards/${boardId}/copy`, { method: 'POST', body: { name: 'Background copy', withCards: false } })
    extraBoards.push(copy.data.id)
    expect((await alice.req<BoardDetail>(`/api/boards/${copy.data.id}`)).data.background).toEqual(data.background)
    expect((await alice.req(`/api/boards/${copy.data.id}/background`)).status).toBe(200)

    expect((await alice.req(`/api/boards/${boardId}/background`, { method: 'DELETE' })).status).toBe(200)
    expect((await bob.req(`/api/boards/${boardId}/background`)).status).toBe(404)
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.background).toBeNull()
  })
})

describe('profile picture', () => {
  const upload = (who: typeof alice, bytes: Buffer) => {
    const form = new FormData()
    form.append('file', new Blob([bytes], { type: 'image/png' }), 'me.png')
    return who.req<{ avatarUrl: string }>('/api/account/avatar', { method: 'POST', body: form })
  }
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

  it('uploads, shows it to people sharing a board, and removes it', async () => {
    expect((await upload(bob, Buffer.from('<svg/>'))).status).toBe(400)
    const { data } = await upload(bob, png)
    const members = (await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.members
    const bobId = members.find(m => m.email === bob.email)!.userId
    expect(data.avatarUrl).toMatch(new RegExp(`^/api/users/${bobId}/avatar\\?v=[0-9a-f]{12}$`))
    expect(members.find(m => m.userId === bobId)!.avatarUrl).toBe(data.avatarUrl)
    expect((await bob.req<{ user: { avatarUrl: string } }>('/api/_auth/session')).data.user.avatarUrl).toBe(data.avatarUrl)

    const image = await alice.req<Buffer>(data.avatarUrl)
    expect(image.headers.get('content-type')).toBe('image/png')
    expect(image.headers.get('x-content-type-options')).toBe('nosniff')
    expect(Buffer.compare(image.data, png)).toBe(0)
    expect((await outsider.req(data.avatarUrl)).status).toBe(404)

    expect((await bob.req('/api/account/avatar', { method: 'DELETE' })).status).toBe(200)
    expect((await alice.req(data.avatarUrl)).status).toBe(404)
    expect((await bob.req<{ avatarUrl: string | null }>('/api/account')).data.avatarUrl).toBeNull()
  })
})

describe('board accent', () => {
  it('owners set and clear it; members see it; copies keep it', async () => {
    const put = (who: typeof alice, accent: unknown) => who.req(`/api/boards/${boardId}/accent`, { method: 'PUT', body: { accent } })
    expect((await put(alice, 'teal')).status).toBe(200)
    expect((await put(alice, 'chartreuse')).status).toBe(400)
    expect((await put(bob, 'rose')).status).toBe(404)
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.accent).toBe('teal')
    expect((await bob.req<BoardSummary[]>('/api/boards')).data.find(b => b.id === boardId)!.accent).toBe('teal')

    const copy = await alice.req<{ id: string }>(`/api/boards/${boardId}/copy`, { method: 'POST', body: { name: 'Accent copy', withCards: false } })
    extraBoards.push(copy.data.id)
    expect((await alice.req<BoardDetail>(`/api/boards/${copy.data.id}`)).data.accent).toBe('teal')

    expect((await put(alice, null)).status).toBe(200)
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.accent).toBeNull()
  })
})

describe('card button alignment', () => {
  it('owners set and clear it; members see it; copies keep it', async () => {
    const put = (who: typeof alice, align: unknown) => who.req(`/api/boards/${boardId}/button-align`, { method: 'PUT', body: { align } })
    expect((await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.buttonAlign).toBeNull()
    expect((await put(alice, 'center')).status).toBe(200)
    expect((await put(alice, 'middle')).status).toBe(400)
    expect((await put(bob, 'right')).status).toBe(404)
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.buttonAlign).toBe('center')

    const copy = await alice.req<{ id: string }>(`/api/boards/${boardId}/copy`, { method: 'POST', body: { name: 'Align copy', withCards: false } })
    extraBoards.push(copy.data.id)
    expect((await alice.req<BoardDetail>(`/api/boards/${copy.data.id}`)).data.buttonAlign).toBe('center')

    expect((await put(alice, null)).status).toBe(200)
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.buttonAlign).toBeNull()
  })
})

describe('column outline', () => {
  it('owners set and clear it; members see it; copies keep it', async () => {
    const put = (who: typeof alice, outline: unknown) => who.req(`/api/boards/${boardId}/column-outline`, { method: 'PUT', body: { outline } })
    const outline = { color: '#0ea5e9', width: 2, glow: 3 }
    expect((await put(alice, outline)).status).toBe(200)
    expect((await put(alice, { color: 'blue', width: 2, glow: 0 })).status).toBe(400)
    expect((await put(alice, { color: null, width: 5, glow: 0 })).status).toBe(400)
    expect((await put(bob, { color: null, width: 1, glow: 0 })).status).toBe(404)
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.columnOutline).toEqual(outline)

    const copy = await alice.req<{ id: string }>(`/api/boards/${boardId}/copy`, { method: 'POST', body: { name: 'Outline copy', withCards: false } })
    extraBoards.push(copy.data.id)
    expect((await alice.req<BoardDetail>(`/api/boards/${copy.data.id}`)).data.columnOutline).toEqual(outline)

    expect((await put(alice, null)).status).toBe(200)
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.columnOutline).toBeNull()
  })

  it('columns override it; exports and imports keep the override', async () => {
    const board = (await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data
    const col = board.columns[0]!
    const patch = (who: typeof alice, outline: unknown) => who.req(`/api/columns/${col.id}`, { method: 'PATCH', body: { outline } })
    const outline = { color: 'column', width: 4, glow: 2 }
    expect((await patch(bob, outline)).status).toBe(200)
    expect((await patch(bob, { color: 'column', width: 4 })).status).toBe(400)
    expect((await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.columns[0]!.outline).toEqual(outline)

    const exported = (await alice.req<string | Record<string, unknown>>(`/api/boards/${boardId}/export?format=json`)).data
    const data = typeof exported === 'string' ? JSON.parse(exported) : exported
    expect(data.columns[0].outline).toEqual(outline)
    const res = await alice.req<{ id: string }>('/api/boards/import', { method: 'POST', body: { name: 'Imported outline', data } })
    expect(res.status).toBe(200)
    extraBoards.push(res.data.id)
    expect((await alice.req<BoardDetail>(`/api/boards/${res.data.id}`)).data.columns[0]!.outline).toEqual(outline)

    expect((await patch(bob, null)).status).toBe(200)
  })
})

describe('notifications', () => {
  it('notifies the assignee live, links to the card and marks read', async () => {
    const stream = await listen('/api/events?notifications=1', bob.cookie())
    await sleep(300)
    const card = await newCard('Notify me')
    await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { assigneeIds: [userId('Bob')] } })
    await alice.req(`/api/cards/${card.id}/comments`, { method: 'POST', body: { body: 'over to you' } })
    await sleep(800)
    stream.stop()
    expect(stream.events).toContain('notifications')

    const inbox = (await bob.req<Inbox>('/api/notifications')).data
    const mine = inbox.items.filter(n => n.cardId === card.id)
    expect(mine.map(n => n.activity.kind)).toEqual(['commented', 'assigned'])
    expect(mine[0]).toMatchObject({ boardId, cardTitle: 'Notify me', readAt: null, activity: { actorName: 'Alice' } })
    expect(inbox.unread).toBeGreaterThanOrEqual(2)
    expect((await alice.req<Inbox>('/api/notifications')).data.items.some(n => n.cardId === card.id)).toBe(false)

    expect((await alice.req(`/api/notifications/${mine[0]!.id}`, { method: 'PATCH', body: { read: true } })).status).toBe(404)
    expect((await bob.req(`/api/notifications/${mine[0]!.id}`, { method: 'PATCH', body: { read: true } })).status).toBe(200)
    expect((await bob.req('/api/notifications/read-all', { method: 'POST' })).status).toBe(200)
    expect((await bob.req<Inbox>('/api/notifications')).data.unread).toBe(0)
  })

  it('lists assigned cards due by tomorrow', async () => {
    const card = await newCard('Due soon')
    const today = new Date().toISOString().slice(0, 10)
    await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { dueDate: today, assigneeIds: [userId('Bob')] } })
    expect((await bob.req<Inbox>('/api/notifications')).data.dueSoon).toContainEqual(
      { boardId, boardName: 'API test', cardId: card.id, cardTitle: 'Due soon', dueDate: today })
    // Not once it is marked complete.
    await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { completed: true } })
    expect((await bob.req<Inbox>('/api/notifications')).data.dueSoon.some(d => d.cardId === card.id)).toBe(false)
  })

  it('assigns checklist items, notifies the assignee and lists open ones due soon', async () => {
    const card = await newCard('Item card')
    const today = new Date().toISOString().slice(0, 10)
    const item = (await alice.req<ChecklistItem>(`/api/cards/${card.id}/checklist`, { method: 'POST', body: { text: 'Check it' } })).data
    expect(item).toMatchObject({ assigneeId: null, dueDate: null })
    const res = await alice.req<ChecklistItem>(`/api/checklist-items/${item.id}`, { method: 'PATCH', body: { assigneeId: userId('Bob'), dueDate: today } })
    expect(res.data).toMatchObject({ id: item.id, assigneeId: userId('Bob'), dueDate: today })
    expect((await alice.req<CardDetail>(`/api/cards/${card.id}`)).data.checklists[0]!.items).toEqual([res.data])

    const inbox = (await bob.req<Inbox>('/api/notifications')).data
    expect(inbox.items.find(n => n.cardId === card.id)?.activity).toMatchObject({ kind: 'checklist_assigned', data: { item: 'Check it', user: 'Bob' } })
    expect(inbox.dueSoon).toContainEqual(
      { boardId, boardName: 'API test', cardId: card.id, cardTitle: 'Item card', dueDate: today, itemId: item.id, item: 'Check it' })

    await alice.req(`/api/checklist-items/${item.id}`, { method: 'PATCH', body: { done: true } })
    expect((await bob.req<Inbox>('/api/notifications')).data.dueSoon.some(d => d.itemId === item.id)).toBe(false)
    // Only people on the board.
    expect((await alice.req(`/api/checklist-items/${item.id}`, { method: 'PATCH', body: { assigneeId: randomUUID() } })).status).toBe(403)
    expect((await alice.req<ChecklistItem>(`/api/checklist-items/${item.id}`, { method: 'PATCH', body: { assigneeId: null, dueDate: null } })).data)
      .toMatchObject({ assigneeId: null, dueDate: null })
  })

  it('pages, filters, marks unread and deletes inbox notifications', async () => {
    const card = await newCard('Inbox card')
    const bobId = userId('Bob')
    await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { assigneeIds: [bobId] } })
    await alice.req(`/api/cards/${card.id}/comments`, { method: 'POST', body: { body: `hey @[Bob](user:${bobId})` } })
    await alice.req(`/api/cards/${card.id}/comments`, { method: 'POST', body: { body: 'plain' } })
    const kinds = async (q: string) => (await bob.req<Inbox>(`/api/notifications?${q}`)).data.items
      .filter(n => n.cardId === card.id).map(n => n.activity.kind)

    expect(await kinds('')).toEqual(['commented', 'commented', 'assigned'])
    expect(await kinds('event=mentioned')).toEqual(['commented'])
    expect(await kinds('event=commented')).toEqual(['commented'])
    expect(await kinds('event=assigned')).toEqual(['assigned'])
    expect(await kinds(`boardId=${randomUUID()}`)).toEqual([])

    const first = (await bob.req<Inbox>('/api/notifications?limit=1')).data
    expect(first.items).toHaveLength(1)
    expect(first.boards).toContainEqual(expect.objectContaining({ id: boardId, name: 'API test' }))
    const second = (await bob.req<Inbox>(`/api/notifications?limit=1&before=${first.nextCursor}`)).data
    expect(second.items[0]!.id).not.toBe(first.items[0]!.id)
    expect(second.items[0]!.activity.createdAt <= first.items[0]!.activity.createdAt).toBe(true)
    expect((await bob.req('/api/notifications?before=nope')).status).toBe(400)

    const [plain, mention, assigned] = (await bob.req<Inbox>('/api/notifications')).data.items.filter(n => n.cardId === card.id)
    await bob.req(`/api/notifications/${plain!.id}`, { method: 'PATCH', body: { read: true } })
    expect(await kinds('unread=1')).toEqual(['commented', 'assigned'])
    await bob.req(`/api/notifications/${plain!.id}`, { method: 'PATCH', body: { read: false } })
    expect(await kinds('unread=1')).toHaveLength(3)

    // Marking another board read leaves these alone; this board's go.
    await bob.req(`/api/notifications/read-all?boardId=${randomUUID()}`, { method: 'POST' })
    expect(await kinds('unread=1')).toHaveLength(3)
    await bob.req(`/api/notifications/read-all?boardId=${boardId}`, { method: 'POST' })
    expect(await kinds('unread=1')).toHaveLength(0)

    expect((await alice.req(`/api/notifications/${mention!.id}`, { method: 'DELETE' })).status).toBe(404)
    expect((await bob.req(`/api/notifications/${mention!.id}`, { method: 'DELETE' })).status).toBe(200)
    expect(await kinds('')).toEqual(['commented', 'assigned'])

    // Clearing deletes read ones only.
    await bob.req(`/api/notifications/${assigned!.id}`, { method: 'PATCH', body: { read: false } })
    expect((await bob.req(`/api/notifications/clear-read?boardId=${boardId}`, { method: 'POST' })).status).toBe(200)
    expect(await kinds('')).toEqual(['assigned'])
  })

  it('needs a session', async () => {
    expect((await fetch('/api/notifications')).status).toBe(401)
    expect((await fetch('/api/events?notifications=1')).status).toBe(401)
  })
})

describe('realtime', () => {
  const changes = (stream: { messages: { event: string, data: string }[] }) =>
    stream.messages.filter(m => m.event === 'change').map(m => JSON.parse(m.data) as { b: string, c: string[] })

  it('streams changes of several boards with their tabs, and drops a board once access is lost', async () => {
    const other = (await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Second stream board' } })).data.id
    extraBoards.push(other)
    const unknown = '00000000-0000-4000-8000-000000000000'
    const stream = await listen(`/api/events?boards=${boardId},${other},${unknown}&clients=${bob.clientId},another-tab`, bob.cookie())
    await sleep(300)
    // The second board is not Bob's, the third does not exist.
    expect(stream.messages.filter(m => m.event === 'gone').map(m => JSON.parse(m.data).b).sort()).toEqual([other, unknown].sort())
    expect(stream.events).toContain('ready')

    await newCard('Ping')
    await sleep(800)
    expect(changes(stream)).toEqual([{ b: boardId, c: [''] }])

    stream.messages.length = 0
    await bob.req(`/api/boards/${boardId}/cards`, { method: 'POST', body: { columnId: col('Backlog').id, title: 'Own' } })
    await sleep(800)
    expect(changes(stream)).toEqual([{ b: boardId, c: [bob.clientId] }])

    stream.messages.length = 0
    await alice.req(`/api/boards/${boardId}/members/${userId('Bob')}`, { method: 'DELETE' })
    await sleep(800)
    expect(stream.messages.filter(m => m.event === 'gone')).toEqual([{ event: 'gone', data: JSON.stringify({ b: boardId }) }])
    stream.stop()
    // Later tests share the board with Bob.
    expect((await alice.req(`/api/boards/${boardId}/members`, { method: 'POST', body: { email: bob.email, role: 'editor' } })).status).toBe(200)
  })

  it('needs a session and valid parameters', async () => {
    expect((await fetch(`/api/events?boards=${boardId}`)).status).toBe(401)
    expect((await fetch('/api/events?boards=nope', { headers: { cookie: outsider.cookie() } })).status).toBe(400)
  })
})

describe('email verification', () => {
  it('signs in only after the confirmation link is opened', async () => {
    const http = anon()
    const email = `verify-${randomUUID()}@api.test`
    expect((await http('/api/auth/register', { name: 'V', email, password: 'password123' })).status).toBe(200)
    expect((await http('/api/auth/login', { email, password: 'password123' })).status).toBe(403)
    expect((await http('/api/auth/resend-verification', { email })).status).toBe(204)
    expect((await http('/api/boards')).status).toBe(401)

    const verify = await http(`/auth/verify?token=${await tokenFor(email)}`)
    expect(verify.location).toBe('/')
    expect((await http('/api/boards')).status).toBe(200)
    expect((await http('/api/auth/login', { email, password: 'password123' })).status).toBe(200)
    // Verified accounts cannot be registered over.
    expect((await anon()('/api/auth/register', { name: 'X', email, password: 'password456' })).status).toBe(409)
  })

  it('registering over an unverified email replaces its password', async () => {
    const email = `squat-${randomUUID()}@api.test`
    await anon()('/api/auth/register', { name: 'Squatter', email, password: 'squatter123' })
    const owner = anon()
    expect((await owner('/api/auth/register', { name: 'Owner', email, password: 'owner12345' })).status).toBe(200)
    await owner(`/auth/verify?token=${await tokenFor(email)}`)
    expect((await anon()('/api/auth/login', { email, password: 'squatter123' })).status).toBe(401)
    expect((await anon()('/api/auth/login', { email, password: 'owner12345' })).status).toBe(200)
  })

  it('rejects a forged or expired link', async () => {
    const email = `forged-${randomUUID()}@api.test`
    const http = anon()
    await http('/api/auth/register', { name: 'F', email, password: 'password123' })
    const [u] = await authDb`select id from users where email = ${email}`
    for (const token of ['nope', signEmailToken(u!.id, email, 'wrong-secret'), signEmailToken(u!.id, email, process.env.NUXT_SESSION_PASSWORD!, -1)]) {
      const res = await http(`/auth/verify?token=${token}`)
      expect(res.location).toMatch(/^\/login\?error=/)
    }
    expect((await http('/api/boards')).status).toBe(401)
  })
})

describe('rate limit', () => {
  it('refuses the 11th login attempt per IP and email', async () => {
    const http = anon()
    const email = `nobody-${randomUUID()}@api.test`
    for (let i = 0; i < 10; i++) {
      expect((await http('/api/auth/login', { email, password: 'wrong-password' })).status).toBe(401)
    }
    expect((await http('/api/auth/login', { email, password: 'wrong-password' })).status).toBe(429)
    // Another IP is counted separately.
    expect((await anon()('/api/auth/login', { email, password: 'wrong-password' })).status).toBe(401)
  })
})

describe('admin', () => {
  it('the admin email becomes admin; others get 403', async () => {
    expect((await admin.req<{ isAdmin: boolean }>('/api/me')).data).toMatchObject({ isAdmin: true, locale: null, isBot: false })
    expect((await alice.req<{ isAdmin: boolean }>('/api/me')).data).toMatchObject({ isAdmin: false, locale: null, isBot: false, email: alice.email })
    expect((await alice.req('/api/admin/settings')).status).toBe(403)
    expect((await alice.req('/api/admin/settings', { method: 'PUT', body: savedSettings })).status).toBe(403)
    expect((await alice.req('/api/admin/users')).status).toBe(403)
    expect((await alice.req(`/api/admin/users/${bob.email}`, { method: 'DELETE' })).status).toBe(400)
  })

  it('restricts sign-up and invites by domain', async () => {
    const domain = `${randomUUID().slice(0, 8)}.test`
    const put = (body: Partial<InstanceSettings>) => admin.req<InstanceSettings>('/api/admin/settings', {
      method: 'PUT',
      body: { signupMode: 'restricted', allowedDomains: [], allowedEmails: [], allowExternalInvites: false, ...body },
    })
    try {
      expect((await put({ allowedDomains: ['not a domain'] })).status).toBe(400)
      const saved = await put({ allowedDomains: [`@${domain.toUpperCase()}`] })
      expect(saved.data.allowedDomains).toEqual([domain])
      expect((await admin.req<{ mode: string }>('/api/auth/signup')).data).toEqual({ mode: 'restricted' })

      const http = anon()
      const register = (email: string) => http('/api/auth/register', { name: 'X', email, password: 'password123' })
      expect((await register(`a-${randomUUID()}@${domain}`)).status).toBe(200)
      expect((await register(`b-${randomUUID()}@elsewhere.test`)).status).toBe(403)

      // Owners cannot invite outside the domain until external invites are on.
      const invite = (email: string) => alice.req(`/api/boards/${boardId}/members`, { method: 'POST', body: { email, role: 'viewer' } })
      const outside = `c-${randomUUID()}@elsewhere.test`
      const denied = await invite(outside)
      expect(denied.status).toBe(403)
      expect((denied.data as { statusMessage: string }).statusMessage).toMatch(/allowed email/)
      expect((await put({ allowedDomains: [domain], allowExternalInvites: true })).status).toBe(200)
      expect((await invite(outside)).status).toBe(200)
      expect((await register(outside)).status).toBe(200)
    }
    finally {
      await put({ signupMode: 'open' })
    }
  })

  it('promotes, demotes and removes users; a removed session stops working', async () => {
    const carol = await signUp('Carol')
    const users = (await admin.req<AdminUser[]>('/api/admin/users')).data
    const carolId = users.find(u => u.email === carol.email)!.id
    expect(users.find(u => u.email === adminEmail)).toMatchObject({ isAdmin: true, verified: true })

    expect((await admin.req(`/api/admin/users/${carolId}`, { method: 'PATCH', body: { admin: true } })).status).toBe(200)
    expect((await carol.req<{ isAdmin: boolean }>('/api/me')).data.isAdmin).toBe(true)
    expect((await carol.req('/api/admin/settings')).status).toBe(200)
    expect((await admin.req(`/api/admin/users/${carolId}`, { method: 'PATCH', body: { admin: false } })).status).toBe(200)
    expect((await carol.req('/api/admin/settings')).status).toBe(403)

    const kept = await carol.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Carol board' } })
    expect((await carol.req(`/api/boards/${kept.data.id}/members`, { method: 'POST', body: { email: bob.email, role: 'viewer' } })).status).toBe(200)

    expect((await admin.req(`/api/admin/users/${carolId}`, { method: 'DELETE' })).status).toBe(200)
    expect((await carol.req('/api/boards')).status).toBe(401)
    // Bob inherits Carol's board as its only remaining member.
    const inherited = await bob.req<BoardDetail>(`/api/boards/${kept.data.id}`)
    expect(inherited.data.role).toBe('owner')
    await bob.req(`/api/boards/${kept.data.id}`, { method: 'DELETE' })
  })
})

describe('password reset', () => {
  it('resets once, signs out other sessions and rejects other token kinds', async () => {
    const user = await signUp('Resetter')
    const other = anon()
    expect((await other('/api/auth/login', { email: user.email, password: 'password123' })).status).toBe(200)
    expect((await other('/api/boards')).status).toBe(200)

    expect((await anon()('/api/auth/forgot-password', { email: user.email })).status).toBe(204)
    expect((await anon()('/api/auth/forgot-password', { email: `nobody-${randomUUID()}@api.test` })).status).toBe(204)

    const http = anon()
    const verifyToken = await tokenFor(user.email)
    expect((await http('/api/auth/reset-password', { token: verifyToken, password: 'newpass123' })).status).toBe(400)
    const token = decodeURIComponent(await linkToken('password-reset', user.email))
    expect((await http('/api/auth/reset-password', { token, password: 'newpass123' })).status).toBe(200)
    expect((await http('/api/boards')).status).toBe(200)
    // Single use, and the other session and the old password are gone.
    expect((await anon()('/api/auth/reset-password', { token, password: 'again12345' })).status).toBe(400)
    expect((await other('/api/boards')).status).toBe(401)
    expect((await user.req('/api/boards')).status).toBe(401)
    expect((await anon()('/api/auth/login', { email: user.email, password: 'password123' })).status).toBe(401)
    expect((await anon()('/api/auth/login', { email: user.email, password: 'newpass123' })).status).toBe(200)
  })
})

describe('account', () => {
  it('shows and edits the profile', async () => {
    const user = await signUp('Profile')
    const acc = await user.req<Account>('/api/account')
    expect(acc.data).toEqual({ name: 'Profile', email: user.email, hasPassword: true, providers: [], digestEnabled: false, notificationPrefs: {}, notifyWatching: true, locale: null, uiStyle: null, twoFactorEnabled: false, recoveryCodesLeft: 0, avatarUrl: null })
    expect((await user.req('/api/account', { method: 'PATCH', body: { name: 'Renamed' } })).status).toBe(200)
    expect((await user.req<Account>('/api/account')).data).toMatchObject({ name: 'Renamed' })
    expect((await user.req('/api/account', { method: 'PATCH', body: {} })).status).toBe(400)
  })

  it('adds, changes and deletes email digests', async () => {
    const [user, other] = [await signUp('Digests'), await signUp('Outsider')]
    const body = { name: 'Morning', sendTime: '07:30', timeZone: 'Europe/Berlin', weekdays: [5, 1, 1], includeNotifications: true, includeDue: false, cards: null, active: true }
    const created = await user.req<Digest>('/api/account/digests', { method: 'POST', body })
    expect(created.status).toBe(200)
    expect(created.data).toMatchObject({ name: 'Morning', sendTime: '07:30', weekdays: [1, 5], lastSentAt: null })
    expect(created.data.notificationBoardIds).toBeNull()
    const boardIds = [randomUUID()]
    expect((await user.req<Digest>(`/api/account/digests/${created.data.id}`, { method: 'PATCH', body: { notificationBoardIds: boardIds } })).data.notificationBoardIds).toEqual(boardIds)
    expect((await user.req<Digest>(`/api/account/digests/${created.data.id}`, { method: 'PATCH', body: { notificationBoardIds: [] } })).data.notificationBoardIds).toBeNull()
    expect(Date.parse(created.data.nextRunAt!)).toBeGreaterThan(Date.now())
    // Email notifications now reach a digest.
    expect((await user.req<Account>('/api/account')).data.digestEnabled).toBe(true)

    const taken = await user.req('/api/account/digests', { method: 'POST', body })
    expect(taken.status).toBe(409)
    expect((taken.data as unknown as { data?: { problem?: string } }).data?.problem).toBe('nameTaken')
    expect((await user.req('/api/account/digests', { method: 'POST', body: { ...body, name: 'Zone', timeZone: 'Nowhere/Atlantis' } })).status).toBe(400)
    expect((await user.req('/api/account/digests', { method: 'POST', body: { ...body, name: 'Empty', includeNotifications: false } })).status).toBe(400)
    expect((await user.req('/api/account/digests', { method: 'POST', body: { ...body, name: 'Late', sendTime: '25:00' } })).status).toBe(400)

    const cards = { people: 'anyone', userIds: [], columns: ['Doing'], boardIds: [], tags: [], priorities: ['urgent'], due: [], showDone: false }
    const patched = await user.req<Digest>(`/api/account/digests/${created.data.id}`, { method: 'PATCH', body: { includeNotifications: false, cards } })
    expect(patched.data).toMatchObject({ includeNotifications: false, cards })
    expect((await user.req<Account>('/api/account')).data.digestEnabled).toBe(false)
    // Leaving nothing to send is refused.
    expect((await user.req(`/api/account/digests/${created.data.id}`, { method: 'PATCH', body: { cards: null } })).status).toBe(400)
    expect((await user.req<Digest>(`/api/account/digests/${created.data.id}`, { method: 'PATCH', body: { active: false } })).data.nextRunAt).toBeNull()

    // Personal: others neither see nor change it.
    expect((await other.req<Digest[]>('/api/account/digests')).data).toEqual([])
    expect((await other.req(`/api/account/digests/${created.data.id}`, { method: 'PATCH', body: { name: 'Mine' } })).status).toBe(404)
    expect((await other.req(`/api/account/digests/${created.data.id}`, { method: 'DELETE' })).status).toBe(404)
    expect((await user.req<Digest[]>('/api/account/digests')).data.map(d => d.name)).toEqual(['Morning'])

    // At most DIGESTS_MAX.
    for (let i = 1; i < DIGESTS_MAX; i++) {
      expect((await user.req('/api/account/digests', { method: 'POST', body: { ...body, name: `D${i}`, active: false } })).status).toBe(200)
    }
    expect((await user.req('/api/account/digests', { method: 'POST', body: { ...body, name: 'One too many' } })).status).toBe(409)

    expect((await user.req(`/api/account/digests/${created.data.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await user.req<Digest[]>('/api/account/digests')).data).toHaveLength(DIGESTS_MAX - 1)
    // Off again: a dev server's scheduled digest would otherwise mail this address.
    for (const d of (await user.req<Digest[]>('/api/account/digests')).data) await user.req(`/api/account/digests/${d.id}`, { method: 'DELETE' })
  })

  it('keeps digests in the app only and shows their recorded runs', async () => {
    const [user, other] = [await signUp('DigestRuns'), await signUp('RunOutsider')]
    const body = { name: 'App', sendTime: '07:30', timeZone: 'UTC', weekdays: [1], includeNotifications: true, includeDue: false, cards: null, active: true }
    const created = await user.req<Digest>('/api/account/digests', { method: 'POST', body })
    // sendEmail defaults to on.
    expect(created.data.sendEmail).toBe(true)
    const patched = await user.req<Digest>(`/api/account/digests/${created.data.id}`, { method: 'PATCH', body: { sendEmail: false } })
    expect(patched.data.sendEmail).toBe(false)
    // An in-app digest carries no email notifications.
    expect((await user.req<Account>('/api/account')).data.digestEnabled).toBe(false)
    const id = created.data.id

    expect((await user.req<DigestRunSummary[]>(`/api/account/digests/${id}/runs`)).data).toEqual([])
    expect((await user.req(`/api/account/digests/${id}/runs/latest`)).status).toBe(404)
    const record = (n: number) => authDb`select app.record_user_digest_run(${id}, false, ${authDb.json({ items: [], due: null, cards: [{ boardId: randomUUID(), boardName: 'B', cardId: randomUUID(), cardTitle: `Card ${n}`, columnTitle: 'Doing', dueDate: null, priority: null }] })}) as id`
    const [{ id: first }] = await record(1) as unknown as [{ id: string }]
    await record(2)
    const runs = (await user.req<DigestRunSummary[]>(`/api/account/digests/${id}/runs`)).data
    expect(runs).toHaveLength(2)
    expect(runs[1]!.id).toBe(first)
    expect((await user.req<DigestRun>(`/api/account/digests/${id}/runs/latest`)).data.content.cards![0]!.cardTitle).toBe('Card 2')
    expect((await user.req<DigestRun>(`/api/account/digests/${id}/runs/${first}`)).data).toMatchObject({ id: first, digestId: id, emailed: false })
    expect((await user.req(`/api/account/digests/${id}/runs/nope`)).status).toBe(400)

    // Update now: a new latest run, never mailed, schedule untouched.
    const next = (await user.req<Digest[]>('/api/account/digests')).data.find(d => d.id === id)!.nextRunAt
    const fresh = await user.req<DigestRun>(`/api/account/digests/${id}/runs`, { method: 'POST' })
    expect(fresh.status).toBe(200)
    expect(fresh.data).toMatchObject({ digestId: id, emailed: false, content: { items: [], due: null, cards: null } })
    expect((await user.req<DigestRun>(`/api/account/digests/${id}/runs/latest`)).data.id).toBe(fresh.data.id)
    expect((await user.req<DigestRunSummary[]>(`/api/account/digests/${id}/runs`)).data).toHaveLength(3)
    expect((await user.req<Digest[]>('/api/account/digests')).data.find(d => d.id === id)!.nextRunAt).toBe(next)
    expect((await other.req(`/api/account/digests/${id}/runs`, { method: 'POST' })).status).toBe(404)

    // Personal.
    expect((await other.req(`/api/account/digests/${id}/runs`)).status).toBe(404)
    expect((await other.req(`/api/account/digests/${id}/runs/latest`)).status).toBe(404)
    expect((await other.req(`/api/account/digests/${id}/runs/${first}`)).status).toBe(404)

    // The home page lists only digests marked for it, with their latest run.
    expect(created.data.showOnHome).toBe(false)
    expect((await user.req<HomeDigest[]>('/api/account/digests/home')).data).toEqual([])
    const second = await user.req<Digest>('/api/account/digests', { method: 'POST', body: { ...body, name: 'Fresh', showOnHome: true } })
    expect(second.data.showOnHome).toBe(true)
    expect((await user.req<Digest>(`/api/account/digests/${id}`, { method: 'PATCH', body: { showOnHome: true } })).data.showOnHome).toBe(true)
    const home = (await user.req<HomeDigest[]>('/api/account/digests/home')).data
    expect(home.map(h => h.digest.name)).toEqual(['App', 'Fresh'])
    // The latest run is the one "Update now" just made.
    expect(home[0]!.run!.id).toBe(fresh.data.id)
    expect(home[1]!.run).toBeNull()
    expect((await other.req<HomeDigest[]>('/api/account/digests/home')).data).toEqual([])

    expect((await user.req(`/api/account/digests/${id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await user.req(`/api/account/digests/${second.data.id}`, { method: 'DELETE' })).status).toBe(200)
  })

  it('limits a digest\'s due soon list to the boards picked', async () => {
    const me = (await bob.req<{ id: string }>('/api/me')).data.id
    const card = await newCard('Due soon in a digest')
    expect((await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { assigneeIds: [me], dueDate: new Date().toISOString().slice(0, 10) } })).status).toBe(200)
    const body = { name: 'Due boards', sendTime: '07:30', timeZone: 'UTC', weekdays: [1], includeNotifications: false, includeDue: true, cards: null, active: true, sendEmail: false }
    const created = await bob.req<Digest>('/api/account/digests', { method: 'POST', body })
    // Every board unless some are picked.
    expect(created.data.dueBoardIds).toEqual([])
    const due = async () => (await bob.req<DigestRun>(`/api/account/digests/${created.data.id}/runs`, { method: 'POST' })).data.content.due!.map(d => d.cardId)
    expect(await due()).toContain(card.id)
    const other = randomUUID()
    const patched = await bob.req<Digest>(`/api/account/digests/${created.data.id}`, { method: 'PATCH', body: { dueBoardIds: [other, other] } })
    expect(patched.data.dueBoardIds).toEqual([other])
    expect(await due()).not.toContain(card.id)
    expect((await bob.req<Digest>(`/api/account/digests/${created.data.id}`, { method: 'PATCH', body: { dueBoardIds: [boardId] } })).data.dueBoardIds).toEqual([boardId])
    expect(await due()).toContain(card.id)
    expect((await bob.req(`/api/account/digests/${created.data.id}`, { method: 'PATCH', body: { dueBoardIds: ['nope'] } })).status).toBe(400)
    expect((await bob.req(`/api/account/digests/${created.data.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { assigneeIds: [], dueDate: null } })).status).toBe(200)
  })

  it('lists others\' board activity in a digest run', async () => {
    const activity = { boardIds: [boardId, boardId], kinds: ['created'] }
    const body = { name: 'Activity', sendTime: '07:30', timeZone: 'UTC', weekdays: [1], includeNotifications: false, includeDue: false, cards: null, activity, active: true, sendEmail: false }
    const created = await bob.req<Digest>('/api/account/digests', { method: 'POST', body })
    expect(created.status).toBe(200)
    expect(created.data.activity).toEqual({ boardIds: [boardId], kinds: ['created'] })
    const theirs = await newCard('Digest activity by Alice')
    const mine = (await bob.req<Card>(`/api/boards/${boardId}/cards`, { method: 'POST', body: { columnId: col('Backlog').id, title: 'Digest activity by Bob' } })).data
    const run = (await bob.req<DigestRun>(`/api/account/digests/${created.data.id}/runs`, { method: 'POST' })).data
    const entries = run.content.activity!.entries
    expect(entries).toContainEqual(expect.objectContaining({ cardId: theirs.id, kind: 'created', actorName: 'Alice', boardId }))
    expect(entries.some(e => e.cardId === mine.id)).toBe(false)
    expect(entries.every(e => e.kind === 'created')).toBe(true)
    expect(run.content).toMatchObject({ items: null, due: null, cards: null })
    // Unknown kinds are refused; turning it off leaves nothing to send.
    expect((await bob.req(`/api/account/digests/${created.data.id}`, { method: 'PATCH', body: { activity: { boardIds: [], kinds: ['nope'] } } })).status).toBe(400)
    expect((await bob.req(`/api/account/digests/${created.data.id}`, { method: 'PATCH', body: { activity: null } })).status).toBe(400)
    expect((await bob.req<Digest>(`/api/account/digests/${created.data.id}`, { method: 'PATCH', body: { activity: { boardIds: [], kinds: [] } } })).data.activity).toEqual({ boardIds: [], kinds: [] })
    expect((await bob.req(`/api/account/digests/${created.data.id}`, { method: 'DELETE' })).status).toBe(200)
  })

  it('saves notification settings', async () => {
    const user = await signUp('Prefs')
    const prefs = { commented: { push: false }, moved: { inbox: false } }
    expect((await user.req('/api/account', { method: 'PATCH', body: { notificationPrefs: prefs, notifyWatching: false } })).data)
      .toMatchObject({ notificationPrefs: prefs, notifyWatching: false })
    expect((await user.req<Account>('/api/account')).data).toMatchObject({ notificationPrefs: prefs, notifyWatching: false })
    expect((await user.req('/api/account', { method: 'PATCH', body: { notificationPrefs: { moved: { sms: true } } } })).status).toBe(400)
    expect((await user.req('/api/account', { method: 'PATCH', body: { notificationPrefs: { nope: {} } } })).status).toBe(400)
  })

  it('saves the language, shown by /api/me', async () => {
    const user = await signUp('Sprache')
    expect((await user.req('/api/account', { method: 'PATCH', body: { locale: 'de' } })).status).toBe(200)
    expect((await user.req<{ locale: string | null }>('/api/me')).data.locale).toBe('de')
    expect((await user.req<Account>('/api/account')).data.locale).toBe('de')
    expect((await user.req('/api/account', { method: 'PATCH', body: { locale: 'fr' } })).status).toBe(400)
    expect((await user.req('/api/account', { method: 'PATCH', body: { locale: null } })).status).toBe(200)
    expect((await user.req<{ locale: string | null }>('/api/me')).data.locale).toBeNull()
  })

  it('saves the look, shown by /api/me', async () => {
    const user = await signUp('Depth')
    expect((await user.req<{ uiStyle: string | null }>('/api/me')).data.uiStyle).toBeNull()
    expect((await user.req('/api/account', { method: 'PATCH', body: { uiStyle: 'depth' } })).data).toMatchObject({ uiStyle: 'depth' })
    expect((await user.req<{ uiStyle: string | null }>('/api/me')).data.uiStyle).toBe('depth')
    expect((await user.req<Account>('/api/account')).data.uiStyle).toBe('depth')
    for (const uiStyle of ['raised', 'paper', 'glass', 'embossed', 'outlined', 'floating', 'neon', 'retro']) {
      expect((await user.req('/api/account', { method: 'PATCH', body: { uiStyle } })).data).toMatchObject({ uiStyle })
    }
    expect((await user.req('/api/account', { method: 'PATCH', body: { uiStyle: 'skeuo' } })).status).toBe(400)
    expect((await user.req('/api/account', { method: 'PATCH', body: { uiStyle: null } })).status).toBe(200)
    expect((await user.req<{ uiStyle: string | null }>('/api/me')).data.uiStyle).toBeNull()
  })

  it('changes the password with the current one and keeps this session', async () => {
    const user = await signUp('Passworder')
    const other = anon()
    await other('/api/auth/login', { email: user.email, password: 'password123' })
    const change = (body: unknown) => user.req('/api/account/password', { method: 'POST', body })
    expect((await change({ currentPassword: 'wrong', newPassword: 'newpass123' })).status).toBe(400)
    expect((await change({ newPassword: 'newpass123' })).status).toBe(400)
    expect((await change({ currentPassword: 'password123', newPassword: 'newpass123' })).status).toBe(200)
    expect((await user.req('/api/boards')).status).toBe(200)
    expect((await other('/api/boards')).status).toBe(401)
  })

  it('changes the email only once the link to the new address is opened', async () => {
    const user = await signUp('Mover')
    const newEmail = `moved-${randomUUID()}@api.test`
    expect((await user.req('/api/account/email', { method: 'POST', body: { email: newEmail } })).status).toBe(400)
    expect((await user.req('/api/account/email', { method: 'POST', body: { email: alice.email, password: 'password123' } })).status).toBe(409)
    expect((await user.req('/api/account/email', { method: 'POST', body: { email: newEmail, password: 'password123' } })).data).toEqual({ sentTo: newEmail })
    expect((await user.req<Account>('/api/account')).data.email).toBe(user.email)

    const token = await linkToken('email-change', user.email, newEmail)
    const confirm = await user.req(`/auth/confirm-email?token=${token}`, { redirect: 'manual' })
    expect(confirm.headers.get('location')).toBe('/account?emailChanged=1')
    expect((await user.req<Account>('/api/account')).data.email).toBe(newEmail)
    const again = await user.req(`/auth/confirm-email?token=${token}`, { redirect: 'manual' })
    expect(again.headers.get('location')).toMatch(/^\/account\?error=/)
    expect((await anon()('/api/auth/login', { email: newEmail, password: 'password123' })).status).toBe(200)
  })

  it('deletes the account after confirmation', async () => {
    const user = await signUp('Leaver')
    expect((await user.req('/api/account', { method: 'DELETE', body: { confirm: 'nope' } })).status).toBe(400)
    expect((await user.req('/api/account', { method: 'DELETE', body: { confirm: user.email.toUpperCase() } })).status).toBe(200)
    expect((await user.req('/api/boards')).status).toBe(401)
    expect((await anon()('/api/auth/login', { email: user.email, password: 'password123' })).status).toBe(401)
  })
})

describe('board import', () => {
  it('round-trips an export and skips people without access', async () => {
    const carol = await signUp('Carol')
    const added = await alice.req<{ userId: string }>(`/api/boards/${boardId}/members`, { method: 'POST', body: { email: carol.email, role: 'editor' } })
    expect(added.status).toBe(200)
    const members = (await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.members
    const card = await newCard('Imported card')
    const patched = await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { assigneeIds: [members.find(m => m.email === carol.email)!.userId], priority: 'high', startDate: '2026-11-01', dueDate: '2026-11-02', estimate: 3 } })
    expect(patched.status).toBe(200)
    await alice.req(`/api/cards/${card.id}/checklist`, { method: 'POST', body: { text: 'Step one' } })
    const { data: said } = await carol.req<Comment>(`/api/cards/${card.id}/comments`, { method: 'POST', body: { body: 'Carol was here' } })
    const exported = (await alice.req<Record<string, unknown>>(`/api/boards/${boardId}/export?format=json`)).data
    const data = typeof exported === 'string' ? JSON.parse(exported) : exported
    expect(data.version).toBe(1)

    const res = await alice.req<{ id: string, skipped: { assignees: number, rules: number } }>('/api/boards/import', { method: 'POST', body: { name: 'Imported', data } })
    expect(res.status).toBe(200)
    extraBoards.push(res.data.id)
    // A personal board starts with only Alice: Carol's assignment is skipped.
    expect(res.data.skipped.assignees).toBeGreaterThan(0)

    const copy = (await alice.req<BoardDetail>(`/api/boards/${res.data.id}`)).data
    const original = (await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data
    expect(copy.columns.map(c => c.title)).toEqual(original.columns.map(c => c.title))
    expect(copy.tags.map(t => t.name).sort()).toEqual(original.tags.map(t => t.name).sort())
    expect(copy.cards.map(c => c.title).sort()).toEqual(original.cards.map(c => c.title).sort())
    // The column rules test added an assign_mover rule to column "Mover".
    expect(data.columns.find((c: { title: string }) => c.title === 'Mover').rules).toEqual([{ kind: 'assign_mover' }])
    expect(copy.columns.find(c => c.title === 'Mover')!.rules).toEqual([{ id: expect.any(String), kind: 'assign_mover' }])
    const imported = copy.cards.find(c => c.title === 'Imported card')!
    expect(imported).toMatchObject({ priority: 'high', assigneeIds: [], checklist: { done: 0, total: 1 }, startDate: '2026-11-01', estimate: 3 })
    expect(data.cards.find((c: { title: string }) => c.title === 'Imported card').checklists).toEqual([{ name: 'Checklist', items: [{ text: 'Step one', done: false }] }])

    // Older exports carry one unnamed checklist per card.
    const legacy = await alice.req<{ id: string }>('/api/boards/import', { method: 'POST', body: { name: 'Legacy', data: {
      version: 1, name: 'Legacy', columns: [{ title: 'A' }], cards: [{ column: 'A', title: 'Old', checklist: [{ text: 'x', done: true }] }],
    } } })
    expect(legacy.status).toBe(200)
    extraBoards.push(legacy.data.id)
    const old = (await alice.req<BoardDetail>(`/api/boards/${legacy.data.id}`)).data.cards[0]!
    expect((await alice.req<CardDetail>(`/api/cards/${old.id}`)).data.checklists.map(l => [l.name, l.items.map(i => [i.text, i.done])]))
      .toEqual([['Checklist', [['x', true]]]])

    // Carol's comment comes over under her name and time, written by nobody:
    // no activity, nobody can edit it, the owner can delete it.
    const detail = (await alice.req<CardDetail>(`/api/cards/${imported.id}`)).data
    expect(detail.comments).toEqual([expect.objectContaining({
      authorId: null, authorName: null, importedAuthor: 'Carol', body: 'Carol was here', createdAt: said.createdAt, updatedAt: said.createdAt,
    })])
    expect(detail.activity.map(a => a.kind)).not.toContain('commented')
    const importedComment = detail.comments[0]!.id
    expect((await alice.req(`/api/comments/${importedComment}`, { method: 'PATCH', body: { body: 'mine now' } })).status).toBe(404)
    expect((await alice.req(`/api/comments/${importedComment}`, { method: 'DELETE' })).status).toBe(200)

    const bad = await alice.req('/api/boards/import', { method: 'POST', body: { name: 'Bad', data: { ...data, cards: [{ column: 'Nope', title: 'x' }] } } })
    expect(bad.status).toBe(400)
  })

  interface ImportResult { id: string | null, skipped: Record<string, number>, unmatched: string[], ignoredColumns: string[], counts: { columns: number, cards: number, tags: number } }
  const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')

  it('imports a Trello export, matching members by name, after a dry run that leaves nothing behind', async () => {
    const trello = JSON.parse(fixture('trello-board.json'))
    const before = (await alice.req<BoardSummary[]>('/api/boards')).data.length
    const preview = await alice.req<ImportResult>('/api/boards/import', { method: 'POST', body: { name: 'Trello', data: trello, dryRun: true } })
    expect(preview.status).toBe(200)
    expect(preview.data).toMatchObject({ id: null, counts: { columns: 3, cards: 3, tags: 3 }, unmatched: ['Zed Unknown'] })
    expect((await alice.req<BoardSummary[]>('/api/boards')).data.length).toBe(before)

    const res = await alice.req<ImportResult>('/api/boards/import', { method: 'POST', body: { name: 'Trello', format: 'trello', data: trello } })
    expect(res.status).toBe(200)
    extraBoards.push(res.data.id!)
    expect(res.data.skipped).toMatchObject({ assignees: 1, cards: 1, comments: 1, attachments: 3, fields: 1, invalidValues: 1 })

    const b = (await alice.req<BoardDetail>(`/api/boards/${res.data.id}`)).data
    expect(b.columns.map(c => c.title)).toEqual(['To Do', 'Doing', 'Done'])
    // The archived card is left out of the board.
    expect(b.cards.map(c => c.title)).toEqual(['Fix the login', 'Second task'])
    const card = b.cards[0]!
    const aliceId = b.members.find(m => m.email === alice.email)!.userId
    expect(card).toMatchObject({ assigneeIds: [aliceId], startDate: '2026-11-01', dueDate: '2026-11-20', checklist: { done: 1, total: 3 } })
    expect(card.tagIds.map(t => b.tags.find(x => x.id === t)!.name).sort()).toEqual(['Bug', 'Green dark'])
    const size = b.fields.find(f => f.name === 'Size')!
    expect(card.fields[size.id]).toBe(size.options.find(o => o.label === 'Large')!.id)
    expect(Object.keys(card.fields)).toHaveLength(5)
    const { comments, checklists } = (await alice.req<CardDetail>(`/api/cards/${card.id}`)).data
    expect(checklists.map(l => [l.name, l.items.map(i => i.text)])).toEqual([['Steps', ['Reproduce', 'Fix it']], ['Later', ['Write a test']]])
    expect(comments.map(c => [c.importedAuthor, c.body, c.createdAt])).toEqual([
      ['Former Colleague', 'Seen this too', '2026-10-02T08:00:00.000Z'],
      ['Zed Unknown', 'Me too', '2026-10-03T08:00:00.000Z'],
    ])
    const archived = (await alice.req<Card[]>(`/api/boards/${res.data.id}/archived`)).data
    expect(archived.map(c => c.title)).toEqual(['Ship it'])
  })

  it('imports a Jira CSV with issue keys, and rejects files it cannot read', async () => {
    const csv = fixture('jira-issues.csv')
    const res = await alice.req<ImportResult>('/api/boards/import', { method: 'POST', body: { name: 'Jira', data: csv, issueKeys: true } })
    expect(res.status).toBe(200)
    extraBoards.push(res.data.id!)
    expect(res.data).toMatchObject({ skipped: { cards: 1, invalidValues: 3, assignees: 1 }, unmatched: ['Zed Unknown'], ignoredColumns: ['Issue id', 'Issue Type', 'Reporter', 'Created'] })
    const b = (await alice.req<BoardDetail>(`/api/boards/${res.data.id}`)).data
    expect(b.columns.map(c => c.title)).toEqual(['In Progress', 'To Do', 'Done'])
    expect(b.tags.map(t => t.name).sort()).toEqual(['backend', 'frontend', 'urgent'])
    const first = b.cards.find(c => c.title === 'KAN-1 Fix login timeout')!
    expect(first).toMatchObject({ priority: 'urgent', estimate: 5, dueDate: '2026-11-20', description: 'Users get logged out.\nSteps: "open", wait' })
    expect(first.assigneeIds).toEqual([b.members.find(m => m.email === alice.email)!.userId])
    expect(b.cards).toHaveLength(4)

    expect((await alice.req('/api/boards/import', { method: 'POST', body: { name: 'x', data: 'Status\nDone' } })).status).toBe(400)
    expect((await alice.req('/api/boards/import', { method: 'POST', body: { name: 'x', format: 'trello', data: { name: 'x' } } })).status).toBe(400)
  })

  it('round-trips our CSV export', async () => {
    const card = await newCard('CSV round trip')
    // Someone else on the board (Carol, added above), who has no access to the copy.
    const other = (await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.members.find(m => m.email !== alice.email)!
    expect((await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { priority: 'low', dueDate: '2026-12-24', estimate: 2, assigneeIds: [other.userId] } })).status).toBe(200)
    const csv = (await alice.req<string>(`/api/boards/${boardId}/export?format=csv`)).data
    const res = await alice.req<ImportResult>('/api/boards/import', { method: 'POST', body: { name: 'CSV copy', teamId: null, data: csv } })
    expect(res.status).toBe(200)
    extraBoards.push(res.data.id!)
    const copy = (await alice.req<BoardDetail>(`/api/boards/${res.data.id}`)).data
    const original = (await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data
    // Only columns holding cards appear in a CSV, in board order.
    const titles = copy.columns.map(c => c.title)
    expect(original.columns.map(c => c.title).filter(t => titles.includes(t))).toEqual(titles)
    expect(copy.cards.map(c => c.title).sort()).toEqual(original.cards.map(c => c.title).sort())
    expect(copy.cards.find(c => c.title === 'CSV round trip')).toMatchObject({ priority: 'low', dueDate: '2026-12-24', estimate: 2, assigneeIds: [] })
    expect(res.data.unmatched).toContain(other.email)
  })
})

describe('search', () => {
  it('finds cards by prefix in title, description and comments, only on reachable boards', async () => {
    const word = `wombat${randomUUID().slice(0, 6)}`
    const titled = await newCard(`Feed the ${word}`)
    const described = await newCard('Described card')
    await alice.req(`/api/cards/${described.id}`, { method: 'PATCH', body: { description: `Notes about the ${word} habitat` } })
    const commented = await newCard('Commented card', 'Sprint')
    await alice.req(`/api/cards/${commented.id}/comments`, { method: 'POST', body: { body: `Ask the ${word} keeper` } })
    const archived = await newCard(`Old ${word}`)
    await alice.req(`/api/cards/${archived.id}`, { method: 'PATCH', body: { archived: true } })

    const res = await alice.req<SearchResults>(`/api/search?q=${word.slice(0, 8)}`)
    expect(res.status).toBe(200)
    expect(res.data.cards.map(c => c.id).sort()).toEqual([titled.id, described.id, commented.id].sort())
    // Title matches outrank description and comment matches.
    expect(res.data.cards[0]!.id).toBe(titled.id)
    expect(res.data.cards.find(c => c.id === described.id)).toMatchObject({
      boardId, boardName: 'API test', columnName: 'Backlog', inComment: false, archived: false, snippet: `Notes about the ${word} habitat`,
    })
    expect(res.data.cards.find(c => c.id === commented.id)).toMatchObject({ inComment: true, columnName: 'Sprint', snippet: `Ask the ${word} keeper` })

    const withArchived = await alice.req<SearchResults>(`/api/search?q=${word}&archived=1`)
    expect(withArchived.data.cards.find(c => c.id === archived.id)?.archived).toBe(true)

    expect((await outsider.req<SearchResults>(`/api/search?q=${word}`)).data.cards).toEqual([])
  })

  it('finds boards and columns, and ignores queries without words', async () => {
    const res = await alice.req<SearchResults>('/api/search?q=api%20tes')
    expect(res.data.boards.map(b => b.id)).toContain(boardId)
    const cols = await alice.req<SearchResults>('/api/search?q=in%20prog')
    expect(cols.data.columns.find(c => c.boardId === boardId)).toMatchObject({ title: 'In progress', boardName: 'API test' })
    expect((await outsider.req<SearchResults>('/api/search?q=api%20tes')).data.boards.map(b => b.id)).not.toContain(boardId)
    expect((await alice.req<SearchResults>('/api/search?q=%20%21%3F')).data).toEqual({ cards: [], boards: [], columns: [] })
    expect((await alice.req(`/api/search?q=${'x'.repeat(201)}`)).status).toBe(400)
  })
})

describe('stars, archive, activity and teams', () => {
  // The realtime tests removed Bob from the main board.
  beforeAll(async () => {
    expect((await alice.req(`/api/boards/${boardId}/members`, { method: 'POST', body: { email: bob.email, role: 'editor' } })).status).toBe(200)
  })

  it('suggests people the caller shares a board with, never the caller or strangers', async () => {
    const all = (await alice.req<Person[]>('/api/people')).data
    expect(all.map(p => p.email)).toContain(bob.email)
    expect(all.map(p => p.email)).not.toContain(alice.email)
    expect(all.map(p => p.email)).not.toContain(outsider.email)
    const byName = (await alice.req<Person[]>('/api/people?q=bo')).data
    expect(byName.find(p => p.email === bob.email)).toMatchObject({ name: 'Bob', avatarUrl: null })
    expect((await alice.req<Person[]>(`/api/people?q=${encodeURIComponent(outsider.email)}`)).data).toEqual([])
    // LIKE wildcards are matched literally.
    expect((await alice.req<Person[]>('/api/people?q=%25')).data).toEqual([])
    expect((await outsider.req<Person[]>(`/api/people?q=${encodeURIComponent(bob.email)}`)).data).toEqual([])
  })

  it('stars and unstars a board for the caller only', async () => {
    expect((await bob.req(`/api/boards/${boardId}/star`, { method: 'PUT' })).status).toBe(200)
    expect((await bob.req(`/api/boards/${boardId}/star`, { method: 'PUT' })).status).toBe(200)
    expect((await bob.req<BoardSummary[]>('/api/boards')).data.find(b => b.id === boardId)?.starred).toBe(true)
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.starred).toBe(true)
    expect((await alice.req<BoardSummary[]>('/api/boards')).data.find(b => b.id === boardId)?.starred).toBe(false)
    expect((await outsider.req(`/api/boards/${boardId}/star`, { method: 'PUT' })).status).toBe(404)
    expect((await bob.req(`/api/boards/${boardId}/star`, { method: 'DELETE' })).status).toBe(200)
    expect((await bob.req<BoardSummary[]>('/api/boards')).data.find(b => b.id === boardId)?.starred).toBe(false)
  })

  it('sets the caller notification level for a board', async () => {
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.notificationLevel).toBe('all')
    expect((await bob.req(`/api/boards/${boardId}/notifications`, { method: 'PUT', body: { level: 'direct' } })).status).toBe(200)
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.notificationLevel).toBe('direct')
    expect((await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.notificationLevel).toBe('all')
    expect((await bob.req(`/api/boards/${boardId}/notifications`, { method: 'PUT', body: { level: 'none' } })).status).toBe(200)
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.notificationLevel).toBe('none')
    expect((await bob.req(`/api/boards/${boardId}/notifications`, { method: 'PUT', body: { level: 'loud' } })).status).toBe(400)
    expect((await outsider.req(`/api/boards/${boardId}/notifications`, { method: 'PUT', body: { level: 'none' } })).status).toBe(404)
    expect((await bob.req(`/api/boards/${boardId}/notifications`, { method: 'PUT', body: { level: 'all' } })).status).toBe(200)
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.notificationLevel).toBe('all')
  })

  it('keeps per-board notification overrides next to the level', async () => {
    const url = `/api/boards/${boardId}/notifications`
    const detail = async () => (await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data
    expect(await detail()).toMatchObject({ notificationLevel: 'all', notificationPrefs: {}, notifyWatching: null })
    const put = await bob.req(url, { method: 'PUT', body: { prefs: { moved: { email: false } }, notifyWatching: false } })
    expect(put.data).toEqual({ level: 'all', prefs: { moved: { email: false } }, notifyWatching: false })
    // Leaving fields out keeps them.
    await bob.req(url, { method: 'PUT', body: { level: 'direct' } })
    expect(await detail()).toMatchObject({ notificationLevel: 'direct', notificationPrefs: { moved: { email: false } }, notifyWatching: false })
    expect((await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data).toMatchObject({ notificationPrefs: {}, notifyWatching: null })
    expect((await bob.req(url, { method: 'PUT', body: { prefs: { moved: { sms: false } } } })).status).toBe(400)
    // Back at the defaults, the row goes.
    await bob.req(url, { method: 'PUT', body: { level: 'all', prefs: {}, notifyWatching: null } })
    expect(await detail()).toMatchObject({ notificationLevel: 'all', notificationPrefs: {}, notifyWatching: null })
  })

  it('archives a board read-only; only owners archive and unarchive', async () => {
    const { data: { id } } = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'To archive', template: 'basic' } })
    extraBoards.push(id)
    await alice.req(`/api/boards/${id}/members`, { method: 'POST', body: { email: bob.email, role: 'editor' } })
    const columnId = (await alice.req<BoardDetail>(`/api/boards/${id}`)).data.columns[0]!.id

    expect((await bob.req(`/api/boards/${id}/archive`, { method: 'PUT' })).status).toBe(403)
    expect((await outsider.req(`/api/boards/${id}/archive`, { method: 'PUT' })).status).toBe(404)
    const archived = await alice.req<{ archivedAt: string }>(`/api/boards/${id}/archive`, { method: 'PUT' })
    expect(archived.status).toBe(200)
    expect(archived.data.archivedAt).toBeTruthy()
    expect((await bob.req<BoardDetail>(`/api/boards/${id}`)).data.archivedAt).toBe(archived.data.archivedAt)
    expect((await bob.req<BoardSummary[]>('/api/boards')).data.find(b => b.id === id)?.archivedAt).toBe(archived.data.archivedAt)

    for (const u of [alice, bob]) {
      expect((await u.req(`/api/boards/${id}/cards`, { method: 'POST', body: { columnId, title: 'Nope' } })).status).toBe(403)
    }
    expect((await alice.req(`/api/boards/${id}`, { method: 'PATCH', body: { name: 'Renamed' } })).status).toBe(404)

    expect((await bob.req(`/api/boards/${id}/archive`, { method: 'DELETE' })).status).toBe(403)
    expect((await alice.req(`/api/boards/${id}/archive`, { method: 'DELETE' })).data).toEqual({ archivedAt: null })
    expect((await bob.req(`/api/boards/${id}/cards`, { method: 'POST', body: { columnId, title: 'Yes' } })).status).toBe(200)
  })

  it('search leaves out cards of archived boards unless archived=1', async () => {
    const word = `okapi${randomUUID().slice(0, 8)}`
    const { data: { id } } = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Archived search', template: 'basic' } })
    extraBoards.push(id)
    const columnId = (await alice.req<BoardDetail>(`/api/boards/${id}`)).data.columns[0]!.id
    const card = (await alice.req<Card>(`/api/boards/${id}/cards`, { method: 'POST', body: { columnId, title: `Find ${word}` } })).data
    await alice.req(`/api/boards/${id}/archive`, { method: 'PUT' })
    expect((await alice.req<SearchResults>(`/api/search?q=${word}`)).data.cards).toEqual([])
    const all = await alice.req<SearchResults>(`/api/search?q=${word}&archived=1`)
    expect(all.data.cards.find(c => c.id === card.id)?.archived).toBe(true)
  })

  it('pages through the board activity feed', async () => {
    const card = await newCard('Feed card')
    for (const title of ['Feed 1', 'Feed 2', 'Feed 3']) {
      await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { title } })
    }
    const seen: string[] = []
    let cursor: string | null = null
    let pages = 0
    do {
      const res: Res<BoardActivityPage> = await bob.req<BoardActivityPage>(`/api/boards/${boardId}/activity?limit=2${cursor ? `&before=${cursor}` : ''}`)
      expect(res.status).toBe(200)
      expect(res.data.items.length).toBeLessThanOrEqual(2)
      seen.push(...res.data.items.map(a => a.id))
      if (pages === 0) {
        expect(res.data.items[0]).toMatchObject({ cardId: card.id, cardTitle: 'Feed 3', kind: 'renamed', actorName: 'Alice' })
      }
      cursor = res.data.nextCursor
      pages++
    } while (cursor && pages < 3)
    expect(pages).toBe(3)
    expect(new Set(seen).size).toBe(seen.length)
    // Same order as one big page.
    const all = (await bob.req<BoardActivityPage>(`/api/boards/${boardId}/activity?limit=6`)).data.items.map(a => a.id)
    expect(seen).toEqual(all)

    expect((await outsider.req(`/api/boards/${boardId}/activity`)).status).toBe(404)
    expect((await bob.req(`/api/boards/${boardId}/activity?before=nonsense`)).status).toBe(400)
  })

  it('gets a team with members and boards', async () => {
    const { data: team } = await alice.req<{ id: string }>('/api/teams', { method: 'POST', body: { name: 'Team page' } })
    await alice.req(`/api/teams/${team.id}/members`, { method: 'POST', body: { email: bob.email, role: 'viewer' } })
    const { data: b } = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Team board', teamId: team.id } })

    const res = await bob.req<TeamDetail>(`/api/teams/${team.id}`)
    expect(res.status).toBe(200)
    expect(res.data).toMatchObject({ id: team.id, name: 'Team page', role: 'viewer', invites: [] })
    expect(res.data.members.map(m => [m.name, m.role])).toEqual([['Alice', 'owner'], ['Bob', 'viewer']])
    expect(res.data.boards).toMatchObject([{ id: b.id, name: 'Team board', role: 'viewer', starred: false, archivedAt: null }])

    expect((await outsider.req(`/api/teams/${team.id}`)).status).toBe(404)
    expect((await alice.req(`/api/teams/${team.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await bob.req(`/api/teams/${team.id}`)).status).toBe(404)
  })
})

describe('card templates and recurring cards', () => {
  it('saves a card as a template that stays off the board, search and due soon', async () => {
    const word = `tmpl${randomUUID().slice(0, 8)}`
    const card = await newCard(`Report ${word}`)
    const tag = board.tags[0]!.id
    await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { tagIds: [tag], assigneeIds: [userId('Bob')], estimate: 2 } })
    await alice.req(`/api/cards/${card.id}/checklist`, { method: 'POST', body: { text: 'Step' } })
    const { status, data: tpl } = await alice.req<Card>(`/api/cards/${card.id}/template`, { method: 'POST', body: { withAssignees: true } })
    expect(status).toBe(200)
    expect(tpl).toMatchObject({ title: `Report ${word}`, tagIds: [tag], assigneeIds: [userId('Bob')], estimate: 2, checklist: { done: 0, total: 1 } })
    // Without a body the assignees are left out.
    const bare = (await alice.req<Card>(`/api/cards/${card.id}/template`, { method: 'POST' })).data
    expect(bare.assigneeIds).toEqual([])

    const detail = (await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data
    expect(detail.templates.map(t => t.id)).toEqual(expect.arrayContaining([tpl.id, bare.id]))
    expect(detail.cards.some(c => c.id === tpl.id)).toBe(false)
    const hits = (await alice.req<SearchResults>(`/api/search?q=${word}`)).data.cards.map(c => c.id)
    expect(hits).toEqual([card.id])

    // Templates are edited through the card routes; a due date on one is not "due soon".
    const today = new Date().toISOString().slice(0, 10)
    const patched = await alice.req<Card>(`/api/cards/${tpl.id}`, { method: 'PATCH', body: { title: 'Weekly report', dueDate: today } })
    expect(patched.data.title).toBe('Weekly report')
    const inbox = (await bob.req<Inbox>('/api/notifications')).data
    expect(inbox.dueSoon.some(d => d.cardId === tpl.id)).toBe(false)
    expect(inbox.items.some(n => n.cardId === tpl.id)).toBe(false)
    await alice.req(`/api/cards/${bare.id}`, { method: 'DELETE' })
  })

  it('creates cards from a template; only templates of the board', async () => {
    const src = await newCard('Checklist source')
    await alice.req(`/api/cards/${src.id}/checklist`, { method: 'POST', body: { text: 'One' } })
    const tpl = (await alice.req<Card>(`/api/cards/${src.id}/template`, { method: 'POST', body: {} })).data
    const target = board.columns[1]!
    const { status, data: card } = await bob.req<Card>(`/api/boards/${boardId}/cards`, { method: 'POST', body: { columnId: target.id, templateId: tpl.id } })
    expect(status).toBe(200)
    expect(card).toMatchObject({ title: 'Checklist source', columnId: target.id, checklist: { done: 0, total: 1 } })
    const named = await bob.req<Card>(`/api/boards/${boardId}/cards`, { method: 'POST', body: { columnId: target.id, templateId: tpl.id, title: 'Renamed' } })
    expect(named.data.title).toBe('Renamed')
    expect((await bob.req<BoardDetail>(`/api/boards/${boardId}`)).data.cards.map(c => c.id)).toEqual(expect.arrayContaining([card.id, named.data.id]))
    // Normal cards are not templates; outsiders cannot use them; a title or template is required.
    expect((await bob.req(`/api/boards/${boardId}/cards`, { method: 'POST', body: { columnId: target.id, templateId: src.id } })).status).toBe(400)
    expect((await outsider.req(`/api/boards/${boardId}/cards`, { method: 'POST', body: { columnId: target.id, templateId: tpl.id } })).status).toBe(404)
    expect((await bob.req(`/api/boards/${boardId}/cards`, { method: 'POST', body: { columnId: target.id } })).status).toBe(400)
  })

  it('schedules a template; editors manage, outsiders cannot', async () => {
    const tpl = (await alice.req<Card>(`/api/cards/${(await newCard('Standup notes')).id}/template`, { method: 'POST', body: {} })).data
    const target = board.columns[0]!
    const body = { columnId: target.id, rule: 'weekly', interval: 1, weekdays: [5, 1, 1], dueInDays: 1 }
    const { status, data: rec } = await bob.req<CardRecurrence>(`/api/cards/${tpl.id}/recurrence`, { method: 'PUT', body })
    expect(status).toBe(200)
    expect(rec).toMatchObject({ templateId: tpl.id, columnId: target.id, rule: 'weekly', weekdays: [1, 5], dayOfMonth: null, dueInDays: 1, active: true })
    expect(Date.parse(rec.nextRunAt)).toBeGreaterThan(Date.now() - 8 * 86_400_000)
    expect((await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.recurrences.find(r => r.templateId === tpl.id)?.id).toBe(rec.id)

    // Replacing keeps one schedule per template.
    const monthly = await alice.req<CardRecurrence>(`/api/cards/${tpl.id}/recurrence`, { method: 'PUT', body: { columnId: target.id, rule: 'monthly', dayOfMonth: 31 } })
    expect(monthly.data).toMatchObject({ id: rec.id, rule: 'monthly', dayOfMonth: 31, weekdays: null })
    expect((await alice.req(`/api/cards/${tpl.id}/recurrence`, { method: 'PUT', body: { columnId: target.id, rule: 'weekly' } })).status).toBe(400)
    expect((await outsider.req(`/api/cards/${tpl.id}/recurrence`, { method: 'PUT', body })).status).toBe(404)
    // Normal cards repeat only with a due date.
    const plain = await newCard('Not a template')
    const noDue = await alice.req<{ statusMessage: string }>(`/api/cards/${plain.id}/recurrence`, { method: 'PUT', body })
    expect(noDue.status).toBe(400)
    expect(noDue.data.statusMessage).toBe('Repeating cards need a due date')

    expect((await bob.req(`/api/cards/${tpl.id}/recurrence`, { method: 'DELETE' })).status).toBe(200)
    expect((await bob.req(`/api/cards/${tpl.id}/recurrence`, { method: 'DELETE' })).status).toBe(404)
    expect((await alice.req(`/api/cards/${tpl.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data.templates.some(t => t.id === tpl.id)).toBe(false)
  })

  it('repeats a card with a due date when it is completed', async () => {
    const card = await newCard('Water the plants')
    const [first, second] = board.columns
    const due = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
    await bob.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { dueDate: due(2) } })
    const { status, data: rec } = await bob.req<CardRecurrence>(`/api/cards/${card.id}/recurrence`, { method: 'PUT', body: { columnId: second!.id, rule: 'daily', interval: 3, dueInDays: 4 } })
    expect(status).toBe(200)
    expect(rec).toMatchObject({ templateId: card.id, dueInDays: null })
    let detail = (await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data
    expect(detail.cards.find(c => c.id === card.id)?.recurring).toBe(true)
    expect(detail.recurrences.some(r => r.templateId === card.id)).toBe(true)

    expect((await bob.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { completed: true } })).status).toBe(200)
    detail = (await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data
    const next = detail.recurrences.find(r => r.id === rec.id)!.templateId
    expect(next).not.toBe(card.id)
    expect(detail.cards.find(c => c.id === card.id)).toMatchObject({ recurring: false, columnId: first!.id })
    expect(detail.cards.find(c => c.id === next)).toMatchObject({ title: 'Water the plants', columnId: second!.id, recurring: true, completedAt: null })

    // Clearing the due date stops it.
    await bob.req(`/api/cards/${next}`, { method: 'PATCH', body: { dueDate: null } })
    detail = (await alice.req<BoardDetail>(`/api/boards/${boardId}`)).data
    expect(detail.recurrences.some(r => r.id === rec.id)).toBe(false)
    expect(detail.cards.find(c => c.id === next)?.recurring).toBe(false)
  })
})

describe('board views', () => {
  it('renders the board page in each view (server-side)', async () => {
    const card = await newCard('Viewed card')
    // Dated today, so the calendar's current month shows it.
    const d = new Date()
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: { startDate: today, dueDate: today, priority: 'high' } })
    for (const view of ['board', 'list', 'calendar', 'timeline']) {
      const { status, data } = await bob.req<string>(`/boards/${boardId}?view=${view}`)
      expect(status, view).toBe(200)
      expect(data, view).toContain('Viewed card')
    }
  })
})

describe('two-factor authentication', () => {
  async function enable(user: Awaited<ReturnType<typeof signUp>>) {
    const setup = await user.req<{ secret: string, qr: string, uri: string }>('/api/account/two-factor/setup', { method: 'POST' })
    expect(setup.status).toBe(200)
    expect(setup.data.qr).toMatch(/^data:image\/svg\+xml;base64,/)
    expect(setup.data.uri).toContain(`secret=${setup.data.secret}`)
    // Nothing is on until a code confirms it.
    expect((await user.req<Account>('/api/account')).data.twoFactorEnabled).toBe(false)
    return setup.data.secret
  }

  it('asks for a code after the password; codes and recovery codes work once; reset and links do not skip it', async () => {
    const user = await signUp('Twofa')
    const other = anon()
    expect((await other('/api/auth/login', { email: user.email, password: 'password123' })).status).toBe(200)
    const secret = await enable(user)
    const on = await user.req<{ recoveryCodes: string[] }>('/api/account/two-factor/enable', { method: 'POST', body: { code: await totp(secret, -1) } })
    expect(on.status).toBe(200)
    const codes = on.data.recoveryCodes
    expect(codes).toHaveLength(10)
    // This session is renewed; the other one, which never passed two-factor, is signed out.
    expect((await user.req('/api/boards')).status).toBe(200)
    expect((await other('/api/boards')).status).toBe(401)
    expect((await user.req<Account>('/api/account')).data).toMatchObject({ twoFactorEnabled: true, recoveryCodesLeft: 10 })
    expect((await user.req('/api/account/two-factor/setup', { method: 'POST' })).status).toBe(409)

    const http = anon()
    const login = await http('/api/auth/login', { email: user.email, password: 'password123' })
    expect(login.data).toEqual({ twoFactor: true })
    expect((await http('/api/boards')).status).toBe(401)
    expect((await http('/api/auth/two-factor')).data).toEqual({ pending: true })
    expect((await http('/api/auth/two-factor', { code: 'nope' })).status).toBe(400)
    const code = await totp(secret)
    const done = await http('/api/auth/two-factor', { code })
    expect(done.status).toBe(200)
    expect(done.data.user.email).toBe(user.email)
    expect((await http('/api/boards')).status).toBe(200)

    // The same code is refused in another sign-in; a recovery code works, once.
    const second = anon()
    await second('/api/auth/login', { email: user.email, password: 'password123' })
    expect((await second('/api/auth/two-factor', { code })).status).toBe(400)
    const recovered = await second('/api/auth/two-factor', { code: codes[0]!.toUpperCase() })
    expect(recovered.status).toBe(200)
    expect(recovered.data.recoveryCodesLeft).toBe(9)
    const third = anon()
    await third('/api/auth/login', { email: user.email, password: 'password123' })
    expect((await third('/api/auth/two-factor', { code: codes[0] })).status).toBe(400)
    // Without a pending sign-in there is nothing to finish.
    const fresh = anon()
    expect((await fresh('/api/auth/two-factor')).data).toEqual({ pending: false })
    expect((await fresh('/api/auth/two-factor', { code: codes[1] })).status).toBe(401)

    // An emailed sign-in link still asks for the second factor.
    const link = anon()
    expect((await link(`/auth/verify?token=${await tokenFor(user.email)}`)).location).toBe('/login/2fa')
    expect((await link('/api/boards')).status).toBe(401)

    // So does a password reset.
    const reset = anon()
    const token = decodeURIComponent(await linkToken('password-reset', user.email))
    const res = await reset('/api/auth/reset-password', { token, password: 'newpass123' })
    expect(res.data).toEqual({ twoFactor: true })
    expect((await reset('/api/boards')).status).toBe(401)
    expect((await reset('/api/auth/two-factor', { code: codes[1] })).status).toBe(200)
    expect((await reset('/api/boards')).status).toBe(200)
  })

  it('regenerates recovery codes with a code from the app and turns off with the password', async () => {
    const user = await signUp('Twofa2')
    const secret = await enable(user)
    expect((await user.req('/api/account/two-factor/enable', { method: 'POST', body: { code: 'abcdef' } })).status).toBe(400)
    const { recoveryCodes: old } = (await user.req<{ recoveryCodes: string[] }>('/api/account/two-factor/enable', { method: 'POST', body: { code: await totp(secret, -1) } })).data

    const regen = (code: string) => user.req<{ recoveryCodes: string[] }>('/api/account/two-factor/recovery-codes', { method: 'POST', body: { code } })
    expect((await regen(old[0]!)).status).toBe(400)
    const fresh = await regen(await totp(secret))
    expect(fresh.status).toBe(200)
    expect(fresh.data.recoveryCodes).not.toContain(old[1])
    const http = anon()
    await http('/api/auth/login', { email: user.email, password: 'password123' })
    expect((await http('/api/auth/two-factor', { code: old[1] })).status).toBe(400)

    const disable = (body: unknown) => user.req('/api/account/two-factor/disable', { method: 'POST', body })
    expect((await disable({ password: 'wrong-password' })).status).toBe(400)
    expect((await disable({ password: 'password123' })).status).toBe(200)
    expect((await user.req<Account>('/api/account')).data).toMatchObject({ twoFactorEnabled: false, recoveryCodesLeft: 0 })
    const login = await anon()('/api/auth/login', { email: user.email, password: 'password123' })
    expect(login.data.email).toBe(user.email)
  })
})

describe('sessions', () => {
  it('lists sessions, revokes one, the others, or this one', async () => {
    const user = await signUp('Sessions')
    const phone = anon()
    await phone('/api/auth/login', { email: user.email, password: 'password123' })
    const list = (await user.req<AccountSession[]>('/api/account/sessions')).data
    expect(list).toHaveLength(2)
    expect(list.filter(s => s.current)).toHaveLength(1)
    expect(list.every(s => s.ip?.startsWith('10.'))).toBe(true)
    const phoneId = list.find(s => !s.current)!.id

    // Not someone else's.
    expect((await alice.req(`/api/account/sessions/${phoneId}`, { method: 'DELETE' })).status).toBe(404)
    expect((await user.req(`/api/account/sessions/${phoneId}`, { method: 'DELETE' })).data).toEqual({ current: false })
    expect((await phone('/api/boards')).status).toBe(401)
    expect((await user.req(`/api/account/sessions/${phoneId}`, { method: 'DELETE' })).status).toBe(404)

    const [laptop, tablet] = [anon(), anon()]
    await laptop('/api/auth/login', { email: user.email, password: 'password123' })
    await tablet('/api/auth/login', { email: user.email, password: 'password123' })
    expect((await user.req('/api/account/sessions/revoke-others', { method: 'POST' })).data).toEqual({ revoked: 2 })
    expect((await laptop('/api/boards')).status).toBe(401)
    expect((await tablet('/api/account')).status).toBe(401)
    expect((await user.req('/api/boards')).status).toBe(200)

    const mine = (await user.req<AccountSession[]>('/api/account/sessions')).data
    expect(mine).toHaveLength(1)
    expect((await user.req(`/api/account/sessions/${mine[0]!.id}`, { method: 'DELETE' })).data).toEqual({ current: true })
    expect((await user.req('/api/boards')).status).toBe(401)
  })

  it('the session cookie outlives the browser session (installed apps)', async () => {
    const ip = `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250)).join('.')}`
    const user = await signUp('Persistent')
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'x-forwarded-for': ip, 'content-type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: 'password123' }),
    })
    expect(res.status).toBe(200)
    const session = res.headers.getSetCookie().find(c => /^(nuxt|kanso)-session=./.test(c))!
    expect(session).toMatch(/; Max-Age=5184000/i)
    // A fresh cookie is not re-written on every request (once a day only).
    const again = await fetch('/api/boards', { headers: { 'cookie': session.split(';')[0]!, 'x-forwarded-for': ip } })
    expect(again.status).toBe(200)
    expect(again.headers.getSetCookie().filter(c => /^(nuxt|kanso)-session=/.test(c))).toEqual([])
  })

  it('signing out revokes the session row', async () => {
    const user = await signUp('Logout')
    const live = async () => (await authDb`select count(*)::int as n from user_sessions s join users u on u.id = s.user_id
      where u.email = ${user.email} and s.revoked_at is null`)[0]!.n
    expect(await live()).toBe(1)
    expect((await user.req('/api/auth/logout', { method: 'POST' })).status).toBe(200)
    expect(await live()).toBe(0)
  })
})

describe('admin audit log', () => {
  it('admins page through it; others get 403', async () => {
    expect((await alice.req('/api/admin/audit-log')).status).toBe(403)
    expect((await admin.req('/api/admin/audit-log?page=0')).status).toBe(400)
    const page = (await admin.req<AuditLogPage>('/api/admin/audit-log')).data
    expect(page.pageSize).toBe(50)
    expect(page.total).toBeGreaterThan(0)
    const mine = page.entries.filter(e => e.data.actor_email === adminEmail)
    expect(mine.map(e => e.action)).toContain('settings.update')
    expect(mine.map(e => e.action)).toContain('admin.bootstrap')
  })
})

describe('my work', () => {
  it('lists cards the caller is assigned to or watches, across boards', async () => {
    const { data: { id } } = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'My work', template: 'basic' } })
    extraBoards.push(id)
    await alice.req(`/api/boards/${id}/members`, { method: 'POST', body: { email: bob.email, role: 'editor' } })
    const detail = (await alice.req<BoardDetail>(`/api/boards/${id}`)).data
    const [todo, , done] = detail.columns
    const bobId = detail.members.find(m => m.name === 'Bob')!.userId
    const add = async (title: string, columnId = todo!.id, patch: Record<string, unknown> = { assigneeIds: [bobId] }) => {
      const card = (await alice.req<Card>(`/api/boards/${id}/cards`, { method: 'POST', body: { columnId, title } })).data
      await alice.req(`/api/cards/${card.id}`, { method: 'PATCH', body: patch })
      return card
    }
    const assigned = await add('Assigned', todo!.id, { assigneeIds: [bobId], dueDate: '2026-01-02', priority: 'high' })
    const watched = await add('Watched', todo!.id, {})
    await bob.req(`/api/cards/${watched.id}/watch`, { method: 'PUT' })
    const finished = await add('Finished', done!.id)
    await add('Archived', todo!.id, { assigneeIds: [bobId], archived: true })
    const notMine = await add('Not mine', todo!.id, {})
    const viaItem = await add('Item for Bob', todo!.id, {})
    const item = (await alice.req<ChecklistItem>(`/api/cards/${viaItem.id}/checklist`, { method: 'POST', body: { text: 'Review', assigneeId: bobId, dueDate: '2026-01-01' } })).data
    expect(item).toMatchObject({ text: 'Review', assigneeId: bobId, dueDate: '2026-01-01', done: false })
    // Done items and other people's items do not count.
    await alice.req(`/api/cards/${notMine.id}/checklist`, { method: 'POST', body: { text: 'Mine', assigneeId: detail.members.find(m => m.name === 'Alice')!.userId } })
    const doneItem = (await alice.req<ChecklistItem>(`/api/cards/${notMine.id}/checklist`, { method: 'POST', body: { text: 'Done', assigneeId: bobId } })).data
    await alice.req(`/api/checklist-items/${doneItem.id}`, { method: 'PATCH', body: { done: true } })
    await alice.req(`/api/cards/${assigned.id}/template`, { method: 'POST', body: { withAssignees: true } })

    const mine = async (u: typeof bob) => {
      const res = await u.req<MyWork>('/api/my-work')
      expect(res.status).toBe(200)
      return res.data.cards.filter(c => c.boardId === id)
    }
    const cards = await mine(bob)
    expect(cards.map(c => c.title)).toEqual(['Assigned', 'Watched', 'Item for Bob', 'Finished'])
    expect(cards.find(c => c.id === viaItem.id)).toMatchObject({
      assigned: false, watching: false, checklistItems: [{ id: item.id, text: 'Review', dueDate: '2026-01-01' }],
    })
    expect(cards[0]).toEqual({
      id: assigned.id, title: 'Assigned', boardId: id, boardName: 'My work', columnId: todo!.id, columnTitle: 'To do',
      startDate: null, dueDate: '2026-01-02', priority: 'high', estimate: null, assigned: true, watching: false, done: false, completed: false, checklistItems: [],
      assignees: [{ id: bobId, name: 'Bob', avatarUrl: null }], tags: [],
    })
    expect(cards.find(c => c.id === finished.id)).toMatchObject({ done: true, columnTitle: 'Done' })
    expect(cards.find(c => c.id === watched.id)).toMatchObject({ assigned: false, watching: true })
    // Alice watches the cards she created; the outsider sees nothing of the board.
    expect((await mine(alice)).map(c => c.title).sort()).toEqual(['Assigned', 'Finished', 'Item for Bob', 'Not mine', 'Watched'])
    expect(await mine(outsider)).toEqual([])

    // Panel queries: whose cards, column titles and tag names (any case, any board), boards, priority.
    const tag = (await alice.req<{ id: string }>(`/api/boards/${id}/tags`, { method: 'POST', body: { name: 'Urgent stuff', color: '#ff0000' } })).data
    await alice.req(`/api/cards/${notMine.id}`, { method: 'PATCH', body: { tagIds: [tag.id], priority: 'low' } })
    const panel = async (u: typeof bob, q: string) => {
      const res = await u.req<MyWork>(`/api/my-work?${q}`)
      expect(res.status).toBe(200)
      return res.data.cards.filter(c => c.boardId === id).map(c => c.title).sort()
    }
    expect(await panel(bob, 'people=assigned')).toEqual(['Assigned', 'Finished', 'Item for Bob'])
    expect(await panel(bob, 'people=watching')).toEqual(['Watched'])
    expect(await panel(bob, 'people=anyone')).toEqual(['Assigned', 'Finished', 'Item for Bob', 'Not mine', 'Watched'])
    expect(await panel(bob, 'people=assigned&column=TO%20DO')).toEqual(['Assigned', 'Item for Bob'])
    expect(await panel(bob, 'people=anyone&column=Done&column=nope')).toEqual(['Finished'])
    expect(await panel(bob, `people=people&user=${bobId}`)).toEqual(['Assigned', 'Finished'])
    expect(await panel(bob, 'people=people')).toEqual([])
    expect(await panel(bob, 'people=anyone&tag=urgent%20STUFF')).toEqual(['Not mine'])
    expect((await alice.req<MyWork>('/api/my-work')).data.cards.find(c => c.id === notMine.id)!.tags).toEqual([{ id: tag.id, name: 'Urgent stuff', color: '#ff0000' }])
    await alice.req(`/api/cards/${notMine.id}`, { method: 'PATCH', body: { completed: true } })
    expect((await alice.req<MyWork>('/api/my-work')).data.cards.find(c => c.id === notMine.id)).toMatchObject({ completed: true, done: true })
    await alice.req(`/api/cards/${notMine.id}`, { method: 'PATCH', body: { completed: false } })
    expect(await panel(bob, 'people=anyone&priority=high&priority=low')).toEqual(['Assigned', 'Not mine'])
    expect(await panel(bob, 'people=anyone&priority=none')).toEqual(['Finished', 'Item for Bob', 'Watched'])
    expect(await panel(bob, `people=anyone&board=${randomUUID()}`)).toEqual([])
    expect(await panel(bob, `people=anyone&board=${id}&column=Done`)).toEqual(['Finished'])
    expect(await panel(outsider, 'people=anyone')).toEqual([])
    expect((await bob.req('/api/my-work?people=everyone')).status).toBe(400)

    // Archived boards drop out.
    await alice.req(`/api/boards/${id}/archive`, { method: 'PUT' })
    expect(await mine(bob)).toEqual([])
  })
})

describe('my work panels', () => {
  it('saves personal panels in order and offers choices from visible boards', async () => {
    const config = { people: 'assigned', userIds: [], columns: ['To do'], boardIds: [], tags: [], priorities: [], due: ['overdue'], showDone: false }
    const create = (u: typeof bob, name: string) => u.req<MyWorkPanel>('/api/my-work/panels', { method: 'POST', body: { name, config } })
    const a = await create(bob, ' To do ')
    expect(a.status).toBe(200)
    expect(a.data).toEqual({ id: expect.any(String), name: 'To do', config })
    const b = (await create(bob, 'Second')).data
    expect((await create(bob, '')).status).toBe(400)
    expect((await bob.req('/api/my-work/panels', { method: 'POST', body: { name: 'X', config: { ...config, people: 'nobody' } } })).status).toBe(400)

    const list = async (u: typeof bob) => (await u.req<MyWorkPanel[]>('/api/my-work/panels')).data.map(p => p.name)
    expect(await list(bob)).toEqual(['To do', 'Second'])
    expect(await list(alice)).toEqual([])
    // Others can neither change nor delete them.
    expect((await alice.req(`/api/my-work/panels/${a.data.id}`, { method: 'PATCH', body: { name: 'Mine' } })).status).toBe(404)
    expect((await alice.req(`/api/my-work/panels/${a.data.id}`, { method: 'DELETE' })).status).toBe(404)

    const renamed = await bob.req<MyWorkPanel>(`/api/my-work/panels/${a.data.id}`, { method: 'PATCH', body: { name: 'Renamed', config: { ...config, showDone: true } } })
    expect(renamed.data).toMatchObject({ name: 'Renamed', config: { showDone: true } })
    expect((await bob.req(`/api/my-work/panels/${a.data.id}`, { method: 'PATCH', body: {} })).status).toBe(400)

    expect((await bob.req('/api/my-work/panels/order', { method: 'PUT', body: { ids: [b.id] } })).status).toBe(409)
    const ordered = await bob.req<MyWorkPanel[]>('/api/my-work/panels/order', { method: 'PUT', body: { ids: [b.id, a.data.id] } })
    expect(ordered.data.map(p => p.name)).toEqual(['Second', 'Renamed'])
    expect(await list(bob)).toEqual(['Second', 'Renamed'])

    expect((await bob.req(`/api/my-work/panels/${b.id}`, { method: 'DELETE' })).status).toBe(200)
    expect(await list(bob)).toEqual(['Renamed'])

    const { data: { id } } = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Panel choices', template: 'basic' } })
    extraBoards.push(id)
    await alice.req(`/api/boards/${id}/tags`, { method: 'POST', body: { name: 'Panel tag', color: '#00ff00' } })
    const options = (await alice.req<MyWorkOptions>('/api/my-work/options')).data
    expect(options.boards).toContainEqual({ id, name: 'Panel choices' })
    expect(options.columns).toEqual(expect.arrayContaining(['To do', 'Done']))
    expect(options.tags).toContainEqual({ name: 'Panel tag', color: '#00ff00' })
    expect(options.people[0]).toMatchObject({ name: 'Alice', isBot: false })
    expect((await outsider.req<MyWorkOptions>('/api/my-work/options')).data.boards.map(b => b.id)).not.toContain(id)
  })
})

describe('member access', () => {
  it('owners limit a member to columns and cards; the board follows', async () => {
    const id = (await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Limits', template: 'scrum' } })).data.id
    extraBoards.push(id)
    expect((await alice.req(`/api/boards/${id}/members`, { method: 'POST', body: { email: bob.email, role: 'editor' } })).status).toBe(200)
    const full = (await alice.req<BoardDetail>(`/api/boards/${id}`)).data
    const [backlog, sprint, progress] = full.columns
    const add = async (columnId: string, title: string) =>
      (await alice.req<Card>(`/api/boards/${id}/cards`, { method: 'POST', body: { columnId, title } })).data
    const mine = await add(backlog!.id, 'Mine')
    const seen = await add(sprint!.id, 'Seen')
    const secret = await add(progress!.id, 'Secret')
    const bobId = full.members.find(m => m.name === 'Bob')!.userId
    const aliceId = full.members.find(m => m.name === 'Alice')!.userId
    const url = `/api/boards/${id}/members/${bobId}/access`
    const access = { defaultAccess: 'none', columns: { [backlog!.id]: 'edit', [sprint!.id]: 'read' }, cards: {}, tags: {}, columnGroups: {} }

    expect((await bob.req(url, { method: 'PUT', body: access })).status).toBe(403)
    expect((await alice.req(`/api/boards/${id}/members/${aliceId}/access`, { method: 'PUT', body: access })).status).toBe(403)
    const put = await alice.req(url, { method: 'PUT', body: access })
    expect(put.status).toBe(200)
    expect(put.data).toEqual(access)

    const b = (await bob.req<BoardDetail>(`/api/boards/${id}`)).data
    expect(b.myAccess).toEqual(access)
    expect(b.columns.map(c => c.id)).toEqual([backlog!.id, sprint!.id])
    expect(b.cards.map(c => c.title).sort()).toEqual(['Mine', 'Seen'])
    expect(Object.keys(b.memberAccess)).toEqual([bobId])
    expect((await bob.req(`/api/cards/${secret.id}`)).status).toBe(404)
    expect((await bob.req(`/api/cards/${seen.id}`, { method: 'PATCH', body: { title: 'x' } })).status).toBe(404)
    expect((await bob.req(`/api/cards/${mine.id}`, { method: 'PATCH', body: { title: 'Mine 2' } })).status).toBe(200)
    expect((await bob.req(`/api/cards/${mine.id}/move`, { method: 'POST', body: { columnId: sprint!.id, aboveId: null, belowId: null } })).status).toBe(403)
    expect((await bob.req(`/api/boards/${id}/cards`, { method: 'POST', body: { columnId: sprint!.id, title: 'No' } })).status).toBe(403)
    expect((await bob.req(`/api/boards/${id}/columns`, { method: 'POST', body: { title: 'No' } })).status).toBe(403)
    const search = await bob.req<SearchResults>(`/api/search?q=Secret`)
    expect(JSON.stringify(search.data)).not.toContain(secret.id)

    // A card entry wins over its column.
    expect((await alice.req(url, { method: 'PUT', body: { ...access, cards: { [secret.id]: 'read' } } })).status).toBe(200)
    expect((await bob.req(`/api/cards/${secret.id}`)).status).toBe(200)
    expect((await alice.req<BoardDetail>(`/api/boards/${id}`)).data.memberAccess[bobId]!.cards).toEqual({ [secret.id]: 'read' })

    // A card tag entry wins over the column; the card PATCH adds before it
    // removes, so Bob may swap the tag that lets him edit for another one.
    const newTag = async (name: string) =>
      (await alice.req<{ id: string }>(`/api/boards/${id}/tags`, { method: 'POST', body: { name, color: '#00ff00' } })).data.id
    const [client, partner] = [await newTag('Client'), await newTag('Partner')]
    expect((await alice.req(`/api/cards/${secret.id}`, { method: 'PATCH', body: { tagIds: [client] } })).status).toBe(200)
    const tagged = { ...access, tags: { [client]: 'edit', [partner]: 'edit' } }
    expect((await alice.req(url, { method: 'PUT', body: tagged })).data).toEqual(tagged)
    expect((await bob.req(`/api/cards/${secret.id}`, { method: 'PATCH', body: { title: 'Secret 2' } })).status).toBe(200)
    expect((await bob.req(`/api/cards/${secret.id}`, { method: 'PATCH', body: { tagIds: [] } })).status).toBe(403)
    expect((await bob.req(`/api/cards/${secret.id}`, { method: 'PATCH', body: { tagIds: [partner] } })).status).toBe(200)

    // A column tag entry gives columns without their own entry its access.
    expect((await bob.req(`/api/boards/${id}/cards`, { method: 'POST', body: { columnId: progress!.id, title: 'Grouped' } })).status).toBe(403)
    const group = (await alice.req<{ id: string }>(`/api/boards/${id}/column-groups`, { method: 'POST', body: { name: 'Work', columnIds: [progress!.id] } })).data.id
    const grouped = { ...access, columnGroups: { [group]: 'edit' } }
    expect((await alice.req(url, { method: 'PUT', body: grouped })).data).toEqual(grouped)
    expect((await bob.req<BoardDetail>(`/api/boards/${id}`)).data.myAccess).toEqual(grouped)
    expect((await bob.req(`/api/boards/${id}/cards`, { method: 'POST', body: { columnId: progress!.id, title: 'Grouped' } })).status).toBe(200)

    expect((await alice.req(url, { method: 'DELETE' })).status).toBe(204)
    const after = (await bob.req<BoardDetail>(`/api/boards/${id}`)).data
    expect(after.myAccess).toBeNull()
    expect(after.cards).toHaveLength(4)
  })
  it('owners give several members the same limits through an access group', async () => {
    const id = (await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Access groups', template: 'scrum' } })).data.id
    extraBoards.push(id)
    expect((await alice.req(`/api/boards/${id}/members`, { method: 'POST', body: { email: bob.email, role: 'editor' } })).status).toBe(200)
    const full = (await alice.req<BoardDetail>(`/api/boards/${id}`)).data
    const [backlog, sprint, progress] = full.columns
    await alice.req<Card>(`/api/boards/${id}/cards`, { method: 'POST', body: { columnId: backlog!.id, title: 'Open' } })
    await alice.req<Card>(`/api/boards/${id}/cards`, { method: 'POST', body: { columnId: progress!.id, title: 'Secret' } })
    const bobId = full.members.find(m => m.name === 'Bob')!.userId
    const aliceId = full.members.find(m => m.name === 'Alice')!.userId
    const access = { defaultAccess: 'none', columns: { [backlog!.id]: 'edit', [sprint!.id]: 'read' }, cards: {}, tags: {}, columnGroups: {} }

    expect((await bob.req(`/api/boards/${id}/access-groups`, { method: 'POST', body: { name: 'Clients', access } })).status).toBe(403)
    // Owners cannot be put in a group.
    expect((await alice.req(`/api/boards/${id}/access-groups`, { method: 'POST', body: { name: 'Clients', access, userIds: [aliceId] } })).status).toBe(403)
    const created = await alice.req<AccessGroup>(`/api/boards/${id}/access-groups`, { method: 'POST', body: { name: 'Clients', access, userIds: [bobId] } })
    expect(created.status).toBe(200)
    expect(created.data).toMatchObject({ name: 'Clients', access, userIds: [bobId] })
    const groupId = created.data.id
    expect((await alice.req(`/api/boards/${id}/access-groups`, { method: 'POST', body: { name: 'clients', access } })).status).toBe(409)

    let b = (await bob.req<BoardDetail>(`/api/boards/${id}`)).data
    expect(b.myAccess).toEqual({ ...access, groupId })
    expect(b.accessGroups).toEqual([])
    expect(b.cards.map(c => c.title)).toEqual(['Open'])
    const owner = (await alice.req<BoardDetail>(`/api/boards/${id}`)).data
    expect(owner.accessGroups.map(g => g.id)).toEqual([groupId])
    expect(owner.memberAccess[bobId]!.groupId).toBe(groupId)

    // Changing the group changes Bob's access.
    const patched = await alice.req<AccessGroup>(`/api/access-groups/${groupId}`, { method: 'PATCH', body: { access: { ...access, defaultAccess: 'read' } } })
    expect(patched.status).toBe(200)
    b = (await bob.req<BoardDetail>(`/api/boards/${id}`)).data
    expect(b.cards.map(c => c.title).sort()).toEqual(['Open', 'Secret'])
    expect((await bob.req(`/api/access-groups/${groupId}`, { method: 'PATCH', body: { name: 'Mine' } })).status).toBe(404)

    // His own limits take him out of the group.
    const url = `/api/boards/${id}/members/${bobId}/access`
    expect((await alice.req(url, { method: 'PUT', body: access })).status).toBe(200)
    expect((await alice.req<AccessGroup>(`/api/access-groups/${groupId}`, { method: 'PATCH', body: { name: 'Customers' } })).data.userIds).toEqual([])
    b = (await bob.req<BoardDetail>(`/api/boards/${id}`)).data
    expect(b.myAccess).toEqual(access)
    expect(b.cards.map(c => c.title)).toEqual(['Open'])

    // Deleting the group keeps the limits of its members.
    expect((await alice.req(`/api/access-groups/${groupId}`, { method: 'PATCH', body: { userIds: [bobId] } })).status).toBe(200)
    expect((await bob.req(`/api/access-groups/${groupId}`, { method: 'DELETE' })).status).toBe(404)
    expect((await alice.req(`/api/access-groups/${groupId}`, { method: 'DELETE' })).status).toBe(200)
    b = (await bob.req<BoardDetail>(`/api/boards/${id}`)).data
    expect(b.myAccess).toEqual({ ...access, defaultAccess: 'read' })
  })
})

describe('pwa', () => {
  it('serves the web app manifest, the service worker and links them', async () => {
    const manifest = await fetch('/manifest.webmanifest')
    expect(manifest.status).toBe(200)
    expect(manifest.headers.get('content-type')).toContain('manifest+json')
    const m = await manifest.json() as { name: string, display: string, start_url: string, icons: { src: string, purpose?: string }[] }
    expect(m).toMatchObject({ name: 'Kanso', display: 'standalone', start_url: '/' })
    expect(m.icons.some(i => i.purpose === 'maskable')).toBe(true)
    for (const icon of m.icons) expect((await fetch(icon.src)).status).toBe(200)

    const sw = await fetch('/sw.js')
    expect(sw.status).toBe(200)
    const source = await sw.text()
    // Per-user runtime caches (cleared by app/plugins/cacheOwner.client.ts); no SSE or auth routes.
    expect(source).toContain('kanso-api')
    expect(source).toContain('kanso-pages')
    expect(source).not.toContain('events')

    const page = await (await fetch('/login')).text()
    expect(page).toContain('rel="manifest" href="/manifest.webmanifest"')
    expect(page).toContain('apple-touch-icon')
  })
})
