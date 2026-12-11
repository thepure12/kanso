// Calendar (iCal) feeds: /api/account/calendar-feeds manages them (cookie
// only), GET /ical/<token>.ics serves the owner's dated cards as text/calendar
// without signing in.
import { randomUUID } from 'node:crypto'
import { url } from '@nuxt/test-utils/e2e'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { BoardDetail } from '#shared/types/board'
import type { CalendarFeed } from '#shared/types/account'
import type { InstanceSettings } from '#shared/types/admin'
import { signEmailToken } from '../../server/utils/emailToken'
import { setupApi } from './server'

const domain = 'calendar-feeds.test'
const adminEmail = `admin-${randomUUID()}@${domain}`
await setupApi({ NUXT_ADMIN_EMAIL: adminEmail, NUXT_MAIL_SMTP_URL: '', NUXT_MAIL_LOG_LINKS: 'true' })

let base = ''
beforeAll(() => { base = url('/').replace(/\/$/, '') })
const authDb = postgres(process.env.NUXT_AUTH_DATABASE_URL!, { onnotice: () => {} })
const ownerDb = postgres(process.env.MIGRATION_DATABASE_URL!, { onnotice: () => {} })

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
  const data = (res.headers.get('content-type') ?? '').includes('json') ? await res.json() : await res.text()
  return { status: res.status, data: data as T, headers: res.headers }
}

async function signUp(name: string, email = `${name.toLowerCase()}-${randomUUID()}@${domain}`) {
  const ip = randomIp()
  expect((await call('/api/auth/register', { method: 'POST', body: { name, email, password: 'password123' }, ip })).status).toBe(200)
  const [u] = await authDb`select id from users where email = ${email}`
  const verify = await globalThis.fetch(`${base}/auth/verify?token=${signEmailToken(u!.id, email, process.env.NUXT_SESSION_PASSWORD!)}`, { redirect: 'manual', headers: { 'x-forwarded-for': ip } })
  const cookie = verify.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
  const req = <T = any>(path: string, init: { method?: string, body?: unknown, headers?: Record<string, string> } = {}) => call<T>(path, { ...init, cookie, ip })
  return { req, email, id: u!.id as string }
}

/** The path of a feed URL below the site (the test server's origin). */
const feedPath = (feedUrl: string) => new URL(feedUrl).pathname

let admin: Awaited<ReturnType<typeof signUp>>
let savedSettings: InstanceSettings
let alice: Awaited<ReturnType<typeof signUp>>
let bob: Awaited<ReturnType<typeof signUp>>
let board: BoardDetail
let cardId: string

beforeAll(async () => {
  admin = await signUp('Admin', adminEmail)
  savedSettings = (await admin.req<InstanceSettings>('/api/admin/settings')).data
  expect((await admin.req('/api/admin/settings', { method: 'PUT', body: { ...savedSettings, signupMode: 'open' } })).status).toBe(200)
  alice = await signUp('Alice')
  bob = await signUp('Bob')
  const created = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Feed board', template: 'basic' } })
  board = (await alice.req<BoardDetail>(`/api/boards/${created.data.id}`)).data
  expect((await alice.req(`/api/boards/${board.id}/members`, { method: 'POST', body: { email: bob.email, role: 'viewer' } })).status).toBe(200)
  const card = await alice.req<{ id: string }>(`/api/boards/${board.id}/cards`, { method: 'POST', body: { columnId: board.columns[0]!.id, title: 'Launch, phase 1' } })
  cardId = card.data.id
  expect((await alice.req(`/api/cards/${cardId}`, { method: 'PATCH', body: { startDate: '2026-12-01', dueDate: '2026-12-04' } })).status).toBe(200)
  // No date: never in a feed.
  await alice.req(`/api/boards/${board.id}/cards`, { method: 'POST', body: { columnId: board.columns[0]!.id, title: 'Someday' } })
})

afterAll(async () => {
  if (board) await alice?.req(`/api/boards/${board.id}`, { method: 'DELETE' })
  await admin?.req('/api/admin/settings', { method: 'PUT', body: savedSettings })
  await ownerDb`delete from admin_audit_log where data->>'actor_email' like ${`%@${domain}`} or data->>'target_email' like ${`%@${domain}`}`
  await ownerDb`delete from users where email like ${`%@${domain}`}`
  await Promise.all([authDb.end(), ownerDb.end()])
})

describe('calendar feeds', () => {
  let feed: CalendarFeed & { token: string, url: string }

  it('creates a My work feed whose URL serves the dated cards without signing in', async () => {
    const res = await alice.req<CalendarFeed & { token: string, url: string }>('/api/account/calendar-feeds', { method: 'POST', body: { name: 'Alice work' } })
    expect(res.status).toBe(200)
    feed = res.data
    expect(feed).toMatchObject({ name: 'Alice work', boardId: null, boardName: null, lastUsedAt: null })
    expect(feed.token).toMatch(/^kc_[\w-]{43}$/)
    expect(feed.prefix).toBe(feed.token.slice(0, 10))
    // NUXT_PUBLIC_SITE_URL when set, else the request origin.
    expect(feed.url).toMatch(new RegExp(`^https?://[^/]+/ical/${feed.token}\\.ics$`))

    const ics = await call<string>(feedPath(feed.url))
    expect(ics.status).toBe(200)
    expect(ics.headers.get('content-type')).toBe('text/calendar; charset=utf-8')
    const lines = ics.data.split('\r\n')
    expect(lines).toEqual(expect.arrayContaining([
      'X-WR-CALNAME:Alice work', `UID:card-${cardId}@kanso`, 'SUMMARY:Launch\\, phase 1',
      'DTSTART;VALUE=DATE:20261201', 'DTEND;VALUE=DATE:20261205',
    ]))
    expect(lines.filter(l => l === 'BEGIN:VEVENT')).toHaveLength(1)
    expect(ics.data).not.toContain('Someday')

    const list = await alice.req<CalendarFeed[]>('/api/account/calendar-feeds')
    expect(list.data).toHaveLength(1)
    expect(list.data[0]!.lastUsedAt).not.toBeNull()
    expect(list.data[0]).not.toHaveProperty('token')
  })

  it('board feeds hold every dated card of the board; My work only one\'s own', async () => {
    const mine = await bob.req<{ url: string }>('/api/account/calendar-feeds', { method: 'POST', body: { name: 'Bob work' } })
    expect((await call<string>(feedPath(mine.data.url))).data).not.toContain('BEGIN:VEVENT')
    const onBoard = await bob.req<CalendarFeed & { url: string }>('/api/account/calendar-feeds', { method: 'POST', body: { name: 'Feed board', boardId: board.id } })
    expect(onBoard.data).toMatchObject({ boardId: board.id, boardName: 'Feed board' })
    expect((await call<string>(feedPath(onBoard.data.url))).data).toContain(`UID:card-${cardId}@kanso`)

    // Once Bob leaves the board, the feed is empty (cards are read as him under RLS).
    expect((await alice.req(`/api/boards/${board.id}/members/${bob.id}`, { method: 'DELETE' })).status).toBe(200)
    const after = await call<string>(feedPath(onBoard.data.url))
    expect(after.status).toBe(200)
    expect(after.data).not.toContain('BEGIN:VEVENT')
    const list = await bob.req<CalendarFeed[]>('/api/account/calendar-feeds')
    expect(list.data.find(f => f.id === onBoard.data.id)).toMatchObject({ boardId: board.id, boardName: null })
    // ...and he cannot make a new one for it.
    expect((await bob.req('/api/account/calendar-feeds', { method: 'POST', body: { name: 'x', boardId: board.id } })).status).toBe(403)
  })

  it('unknown tokens get 404; others cannot revoke a feed; API tokens cannot manage feeds', async () => {
    expect((await call(`/ical/kc_${'A'.repeat(43)}.ics`)).status).toBe(404)
    expect((await call('/ical/whatever')).status).toBe(404)
    expect((await bob.req(`/api/account/calendar-feeds/${feed.id}`, { method: 'DELETE' })).status).toBe(404)
    const token = await alice.req<{ token: string }>('/api/account/tokens', { method: 'POST', body: { name: 'script', scopes: ['read', 'write'] } })
    expect((await call('/api/account/calendar-feeds', { headers: { authorization: `Bearer ${token.data.token}` } })).status).toBe(403)
  })

  it('revoking a feed stops its URL', async () => {
    expect((await alice.req(`/api/account/calendar-feeds/${feed.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await call(feedPath(feed.url))).status).toBe(404)
    expect((await alice.req(`/api/account/calendar-feeds/${feed.id}`, { method: 'DELETE' })).status).toBe(404)
  })
})
