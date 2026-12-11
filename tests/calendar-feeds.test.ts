// Calendar feeds (0194_calendar_feeds_rls.sql): own rows only, the token hash
// is never readable by kanban_app, board feeds only for visible boards, bots
// make none; app.resolve_calendar_feed (kanban_auth) finds a feed by hash.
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

const created: string[] = []
async function createUser(name: string) {
  const [u] = await auth`insert into users (email, name, locale) values (${`${name}-${randomUUID()}@test.local`}, ${name}, 'de') returning id`
  created.push(u!.id)
  return u!.id as string
}

let ada: string, bob: string, boardId: string, bot: string

const addFeed = (userId: string, hash: string, board: string | null = null) => as(userId, sql => sql`
  insert into calendar_feeds (user_id, name, board_id, token_hash, prefix)
  values (${userId}, 'Feed', ${board}, ${hash}, 'kc_x') returning id`)

beforeAll(async () => {
  ;[ada, bob] = await Promise.all([createUser('ada'), createUser('bob')]) as [string, string]
  await as(ada, async (sql) => {
    ;[{ id: boardId }] = await sql`select id from app.create_board('Feed board')` as any
    ;[{ id: bot }] = await sql`select app.create_board_bot(${boardId}, 'Agent', 'editor') as id` as any
  })
})

afterAll(async () => {
  await as(ada, sql => sql`delete from boards where id = ${boardId}`)
  await owner_`delete from users where id = any(${created})`
  await Promise.all([app.end(), auth.end(), owner_.end()])
})

describe('calendar feeds', () => {
  const hash = `h-${randomUUID()}`

  it('people make their own feeds and read them back without the hash', async () => {
    const [row] = await addFeed(ada, hash)
    const rows = await as(ada, sql => sql`select id, name, board_id, prefix, last_used_at from calendar_feeds`)
    expect(rows).toEqual([{ id: row!.id, name: 'Feed', board_id: null, prefix: 'kc_x', last_used_at: null }])
    await expect(as(ada, sql => sql`select token_hash from calendar_feeds`)).rejects.toMatchObject({ code: '42501' })
  })

  it('others neither see, make for someone else, change nor delete them', async () => {
    expect(await as(bob, sql => sql`select 1 from calendar_feeds`)).toHaveLength(0)
    await expect(addFeed(bob, `h-${randomUUID()}`).then(() => as(bob, sql => sql`
      insert into calendar_feeds (user_id, name, token_hash, prefix) values (${ada}, 'x', ${`h-${randomUUID()}`}, 'kc_x')`)))
      .rejects.toMatchObject({ code: '42501' })
    await expect(as(bob, sql => sql`update calendar_feeds set name = 'x'`)).rejects.toMatchObject({ code: '42501' })
    expect(await as(bob, sql => sql`delete from calendar_feeds where user_id = ${ada} returning 1`)).toHaveLength(0)
  })

  it('board feeds only for boards the caller sees; bots make none', async () => {
    const [own] = await addFeed(ada, `h-${randomUUID()}`, boardId)
    expect(own!.id).toBeTruthy()
    await expect(addFeed(bob, `h-${randomUUID()}`, boardId)).rejects.toMatchObject({ code: '42501' })
    await expect(addFeed(bot, `h-${randomUUID()}`)).rejects.toMatchObject({ code: '42501' })
  })

  it('resolves by hash for kanban_auth only and stamps last_used_at', async () => {
    await expect(as(ada, sql => sql`select * from app.resolve_calendar_feed(${hash})`)).rejects.toMatchObject({ code: '42501' })
    const [feed] = await auth`select * from app.resolve_calendar_feed(${hash})`
    expect(feed).toMatchObject({ user_id: ada, board_id: null, name: 'Feed', locale: 'de' })
    expect(await auth`select * from app.resolve_calendar_feed('nope')`).toHaveLength(0)
    const [row] = await as(ada, sql => sql`select last_used_at from calendar_feeds where id = ${feed!.feed_id}`)
    expect(row!.last_used_at).not.toBeNull()
  })

  it('owners delete their own; app.delete_calendar_feeds drops all of a person', async () => {
    const [extra] = await addFeed(bob, `h-${randomUUID()}`)
    expect(await as(bob, sql => sql`delete from calendar_feeds where id = ${extra!.id} returning 1`)).toHaveLength(1)
    await auth`select app.delete_calendar_feeds(${ada})`
    expect(await as(ada, sql => sql`select 1 from calendar_feeds`)).toHaveLength(0)
    expect(await auth`select * from app.resolve_calendar_feed(${hash})`).toHaveLength(0)
  })
})
