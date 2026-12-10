// The column page (/boards/:id/lists/:columnId): one column of a board on its own
// page with its own layout, rendered on the server like the board itself.
import { randomUUID } from 'node:crypto'
import { url } from '@nuxt/test-utils/e2e'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { BoardDetail } from '#shared/types/board'
import type { InstanceSettings } from '#shared/types/admin'
import { signEmailToken } from '../../server/utils/emailToken'
import { setupApi } from './server'

const adminEmail = `admin-${randomUUID()}@column-page.test`
await setupApi({ NUXT_ADMIN_EMAIL: adminEmail, NUXT_MAIL_SMTP_URL: '', NUXT_MAIL_LOG_LINKS: 'true' })

let base = ''
beforeAll(() => { base = url('/').replace(/\/$/, '') })
const authDb = postgres(process.env.NUXT_AUTH_DATABASE_URL!, { onnotice: () => {} })
const ownerDb = postgres(process.env.MIGRATION_DATABASE_URL!, { onnotice: () => {} })

const randomIp = () => `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250)).join('.')}`

async function call<T = any>(path: string, init: { method?: string, body?: unknown, cookie?: string, ip?: string } = {}) {
  const res = await globalThis.fetch(base + path, {
    method: init.method ?? 'GET',
    redirect: 'manual',
    headers: {
      'x-forwarded-for': init.ip ?? randomIp(),
      ...(init.cookie && { cookie: init.cookie }),
      ...(init.body !== undefined && { 'content-type': 'application/json' }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const data = (res.headers.get('content-type') ?? '').includes('json') ? await res.json() : await res.text()
  return { status: res.status, data: data as T, headers: res.headers }
}

async function signUp(name: string, email = `${name.toLowerCase()}-${randomUUID()}@column-page.test`) {
  const ip = randomIp()
  expect((await call('/api/auth/register', { method: 'POST', body: { name, email, password: 'password123' }, ip })).status).toBe(200)
  const [u] = await authDb`select id from users where email = ${email}`
  const verify = await globalThis.fetch(`${base}/auth/verify?token=${signEmailToken(u!.id, email, process.env.NUXT_SESSION_PASSWORD!)}`, { redirect: 'manual', headers: { 'x-forwarded-for': ip } })
  const cookie = verify.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
  const req = <T = any>(path: string, init: { method?: string, body?: unknown } = {}) => call<T>(path, { ...init, cookie, ip })
  return { req, email, id: u!.id as string }
}

let admin: Awaited<ReturnType<typeof signUp>>
let savedSettings: InstanceSettings
let alice: Awaited<ReturnType<typeof signUp>>
let board: BoardDetail

beforeAll(async () => {
  admin = await signUp('Admin', adminEmail)
  savedSettings = (await admin.req<InstanceSettings>('/api/admin/settings')).data
  expect((await admin.req('/api/admin/settings', { method: 'PUT', body: { ...savedSettings, signupMode: 'open' } })).status).toBe(200)
  alice = await signUp('Alice')
  const created = await alice.req<{ id: string }>('/api/boards', { method: 'POST', body: { name: 'Column page board', template: 'basic' } })
  board = (await alice.req<BoardDetail>(`/api/boards/${created.data.id}`)).data
})

afterAll(async () => {
  if (board) await alice?.req(`/api/boards/${board.id}`, { method: 'DELETE' })
  await admin?.req('/api/admin/settings', { method: 'PUT', body: savedSettings })
  await ownerDb`delete from admin_audit_log where data->>'actor_email' like '%@column-page.test' or data->>'target_email' like '%@column-page.test'`
  await ownerDb`delete from users where email = ${adminEmail}`
  await Promise.all([authDb.end(), ownerDb.end()])
})

describe('column page', () => {
  it('shows one column of the board under the board name', async () => {
    const column = board.columns[1]!
    const res = await alice.req<string>(`/boards/${board.id}/lists/${column.id}`)
    expect(res.status).toBe(200)
    const heading = res.data.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1]?.trim()
    expect(heading).toBe(column.title)
    expect(res.data).toContain(`href="/boards/${board.id}"`)
  })

  it('lists only the cards of that column, with a description excerpt', async () => {
    const [here, other] = [board.columns[1]!, board.columns[0]!]
    const add = (columnId: string, title: string) => alice.req<{ id: string }>(`/api/boards/${board.id}/cards`, { method: 'POST', body: { columnId, title } })
    const shown = await add(here.id, 'Card on the column page')
    expect(shown.status).toBe(200)
    expect((await alice.req(`/api/cards/${shown.data.id}`, { method: 'PATCH', body: { description: '## Plan\n\nShip **the** [page](https://example.com)' } })).status).toBe(200)
    const hidden = await add(other.id, 'Card of another column')
    expect(hidden.status).toBe(200)

    const res = await alice.req<string>(`/boards/${board.id}/lists/${here.id}`)
    expect(res.status).toBe(200)
    // The page payload holds the whole board, so look at the rendered cards.
    expect(res.data).toContain(`data-card-id="${shown.data.id}"`)
    expect(res.data).toContain('Plan Ship the page')
    expect(res.data).not.toContain(`data-card-id="${hidden.data.id}"`)
  })

  it('falls back to the whole board for an unknown column', async () => {
    const res = await alice.req(`/boards/${board.id}/lists/${randomUUID()}`)
    expect([301, 302, 307]).toContain(res.status)
    expect(new URL(res.headers.get('location')!, base).pathname).toBe(`/boards/${board.id}`)
  })
})
