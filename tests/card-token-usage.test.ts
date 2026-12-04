// Token usage on cards (0188_card_token_usage_rls.sql): only bots log it, as
// themselves, on cards they may edit; readers of the card read it; the bot
// that logged it or a board owner deletes it.
import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const app = postgres(process.env.NUXT_DATABASE_URL!, { onnotice: () => {} })
const auth = postgres(process.env.NUXT_AUTH_DATABASE_URL!, { onnotice: () => {} })
const owner_ = postgres(process.env.MIGRATION_DATABASE_URL!, { onnotice: () => {} })

function as<T>(userId: string, fn: (sql: postgres.TransactionSql) => Promise<T>) {
  return app.begin(async (sql) => {
    await sql`select set_config('app.user_id', ${userId}, true)`
    return fn(sql)
  }) as Promise<T>
}

async function rejectsWith(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ code })
}

const created: string[] = []
async function createUser(name: string) {
  const [u] = await auth`insert into users (email, name) values (${`${name}-${randomUUID()}@test.local`}, ${name}) returning id, email`
  created.push(u!.id)
  return u as { id: string, email: string }
}

type User = { id: string, email: string }
let owner: User, editor: User, viewer: User, outsider: User
let boardId: string, cardId: string, bot: string, viewerBot: string

const log = (userId: string, card = cardId, board = boardId) => as(userId, sql => sql`
  insert into card_token_usage (card_id, board_id, user_id, model, input_tokens, output_tokens, cost_usd)
  values (${card}, ${board}, ${userId}, 'claude-opus-5-5', 1000, 200, 0.05) returning id`).then(r => r[0]!.id as string)

beforeAll(async () => {
  ;[owner, editor, viewer, outsider] = await Promise.all(['owner', 'editor', 'viewer', 'outsider'].map(createUser)) as User[]
  await as(owner.id, async (sql) => {
    ;[{ id: boardId }] = await sql`select id from app.create_board('Token board')` as any
    const [{ id: col }] = await sql`insert into columns (board_id, title, position) values (${boardId}, 'Todo', 1) returning id` as any
    ;[{ id: cardId }] = await sql`insert into cards (board_id, column_id, title, position, created_by) values (${boardId}, ${col}, 'Work', 1, ${owner.id}) returning id` as any
    await sql`select app.add_board_member(${boardId}, ${editor.email}, 'editor')`
    await sql`select app.add_board_member(${boardId}, ${viewer.email}, 'viewer')`
    ;[{ id: bot }] = await sql`select app.create_board_bot(${boardId}, 'Agent', 'editor') as id` as any
    ;[{ id: viewerBot }] = await sql`select app.create_board_bot(${boardId}, 'Watcher', 'viewer') as id` as any
  })
})

afterAll(async () => {
  await as(owner.id, sql => sql`delete from boards where id = ${boardId}`)
  await owner_`delete from users where id = any(${created})`
  await Promise.all([app.end(), auth.end(), owner_.end()])
})

describe('card token usage', () => {
  it('bots that can edit the card log usage as themselves; members read it', async () => {
    const id = await log(bot)
    for (const u of [owner.id, editor.id, viewer.id]) {
      expect(await as(u, sql => sql`select id, model, input_tokens, cost_usd::text as cost from card_token_usage where card_id = ${cardId}`))
        .toEqual([{ id, model: 'claude-opus-5-5', input_tokens: 1000, cost: '0.050000' }])
    }
    expect(await as(outsider.id, sql => sql`select id from card_token_usage where card_id = ${cardId}`)).toHaveLength(0)
  })

  it('people, read-only bots and bots logging for someone else are refused', async () => {
    await rejectsWith(log(owner.id), '42501')
    await rejectsWith(log(editor.id), '42501')
    await rejectsWith(log(viewerBot), '42501')
    await rejectsWith(as(bot, sql => sql`
      insert into card_token_usage (card_id, board_id, user_id, input_tokens) values (${cardId}, ${boardId}, ${viewerBot}, 1)`), '42501')
  })

  it('has no update; negative counts are refused', async () => {
    const id = await log(bot)
    await rejectsWith(as(bot, sql => sql`update card_token_usage set input_tokens = 1 where id = ${id}`), '42501')
    await rejectsWith(as(bot, sql => sql`
      insert into card_token_usage (card_id, board_id, user_id, input_tokens) values (${cardId}, ${boardId}, ${bot}, -1)`), '23514')
  })

  it('the bot that logged it or a board owner deletes it, editors do not', async () => {
    const a = await log(bot)
    const b = await log(bot)
    expect(await as(editor.id, sql => sql`delete from card_token_usage where id = ${a} returning id`)).toHaveLength(0)
    expect(await as(viewerBot, sql => sql`delete from card_token_usage where id = ${a} returning id`)).toHaveLength(0)
    expect(await as(bot, sql => sql`delete from card_token_usage where id = ${a} returning id`)).toHaveLength(1)
    expect(await as(owner.id, sql => sql`delete from card_token_usage where id = ${b} returning id`)).toHaveLength(1)
  })

  it('goes with the card and keeps rows of deleted bots without a user', async () => {
    const id = await log(bot)
    await as(owner.id, sql => sql`select app.delete_board_bot(${bot})`)
    expect(await owner_`select user_id from card_token_usage where id = ${id}`).toEqual([{ user_id: null }])
    await owner_`delete from cards where id = ${cardId}`
    expect(await owner_`select id from card_token_usage where card_id = ${cardId}`).toHaveLength(0)
  })
})
