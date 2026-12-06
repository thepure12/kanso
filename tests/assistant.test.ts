// AI assistant credentials (0190_assistant_rls.sql): own rows only, the sealed
// secret is never readable by kanban_app (app.my_assistant_secret returns the
// caller's own), bots get none; app.assistant_enabled reads the instance switch.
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
  const [u] = await auth`insert into users (email, name) values (${`${name}-${randomUUID()}@test.local`}, ${name}) returning id`
  created.push(u!.id)
  return u!.id as string
}

let ada: string, bob: string, boardId: string, bot: string

const save = (userId: string, secret = 'sealed-ada') => as(userId, sql => sql`
  insert into user_assistant_credentials (user_id, provider, kind, secret_enc, secret_hint, model)
  values (${userId}, 'anthropic', 'api_key', ${secret}, 'abcd', 'claude-sonnet-5-5')`)

beforeAll(async () => {
  ;[ada, bob] = await Promise.all([createUser('ada'), createUser('bob')]) as [string, string]
  await as(ada, async (sql) => {
    ;[{ id: boardId }] = await sql`select id from app.create_board('Assistant board')` as any
    ;[{ id: bot }] = await sql`select app.create_board_bot(${boardId}, 'Agent', 'editor') as id` as any
  })
})

afterAll(async () => {
  await as(ada, sql => sql`delete from boards where id = ${boardId}`)
  await owner_`delete from users where id = any(${created})`
  await owner_`update instance_settings set assistant_enabled = true`
  // The switch flips above are audited without an actor.
  await owner_`delete from admin_audit_log where action = 'settings.update' and actor_id is null and data -> 'changes' ? 'assistant_enabled'`
  await Promise.all([app.end(), auth.end(), owner_.end()])
})

describe('assistant credentials', () => {
  it('people keep their own credential and read it back without the secret', async () => {
    await save(ada)
    const rows = await as(ada, sql => sql`select provider, kind, secret_hint, model from user_assistant_credentials`)
    expect(rows).toEqual([{ provider: 'anthropic', kind: 'api_key', secret_hint: 'abcd', model: 'claude-sonnet-5-5' }])
    await expect(as(ada, sql => sql`select secret_enc from user_assistant_credentials`)).rejects.toMatchObject({ code: '42501' })
    const [own] = await as(ada, sql => sql`select app.my_assistant_secret('anthropic') as s`)
    expect(own!.s).toBe('sealed-ada')
  })

  it('others neither see, change, delete nor read the secret of it', async () => {
    expect(await as(bob, sql => sql`select 1 from user_assistant_credentials`)).toHaveLength(0)
    const [theirs] = await as(bob, sql => sql`select app.my_assistant_secret('anthropic') as s`)
    expect(theirs!.s).toBeNull()
    expect(await as(bob, sql => sql`update user_assistant_credentials set model = 'x' where user_id = ${ada} returning 1`)).toHaveLength(0)
    expect(await as(bob, sql => sql`delete from user_assistant_credentials where user_id = ${ada} returning 1`)).toHaveLength(0)
    await expect(save(bob).then(() => as(bob, sql => sql`
      insert into user_assistant_credentials (user_id, provider, secret_enc, model) values (${ada}, 'anthropic', 'x', 'm')`)))
      .rejects.toMatchObject({ code: '42501' })
  })

  it('owners update and delete their own; unknown providers are refused', async () => {
    const [u] = await as(ada, sql => sql`update user_assistant_credentials set model = 'claude-opus-5-5', secret_enc = 'new' where user_id = ${ada} returning model`)
    expect(u!.model).toBe('claude-opus-5-5')
    await expect(as(ada, sql => sql`
      insert into user_assistant_credentials (user_id, provider, secret_enc, model) values (${ada}, 'other', 'x', 'm')`))
      .rejects.toMatchObject({ code: '23514' })
    expect(await as(ada, sql => sql`delete from user_assistant_credentials where user_id = ${ada} returning 1`)).toHaveLength(1)
  })

  it('bots get no credential', async () => {
    await expect(save(bot)).rejects.toMatchObject({ code: '42501' })
  })

  it('everyone reads the instance switch; only admins change it', async () => {
    const [on] = await as(bob, sql => sql`select app.assistant_enabled() as on`)
    expect(on!.on).toBe(true)
    expect(await as(bob, sql => sql`update instance_settings set assistant_enabled = false returning 1`)).toHaveLength(0)
    await owner_`update instance_settings set assistant_enabled = false`
    const [off] = await as(bob, sql => sql`select app.assistant_enabled() as on`)
    expect(off!.on).toBe(false)
    await owner_`update instance_settings set assistant_enabled = true`
  })
})

describe('assistant per board (0192_board_assistant_rls.sql)', () => {
  const visibleBoards = (userId: string) => as(userId, async (sql) => {
    await sql`select app.limit_to_assistant_boards()`
    return (await sql`select id from boards where id = ${boardId}`).map(r => r.id)
  })

  it('is off by default; only owners turn it on', async () => {
    const [b] = await as(ada, sql => sql`select assistant_enabled from boards where id = ${boardId}`)
    expect(b!.assistant_enabled).toBe(false)
    const [{ email }] = await owner_`select email from users where id = ${bob}` as any
    await as(ada, sql => sql`select app.add_board_member(${boardId}, ${email}, 'editor')`)
    expect(await as(bob, sql => sql`update boards set assistant_enabled = true where id = ${boardId} returning 1`)).toHaveLength(0)
  })

  it('limits a transaction to the boards with the assistant on', async () => {
    expect(await as(ada, sql => sql`select id from boards where id = ${boardId}`)).toHaveLength(1)
    expect(await visibleBoards(ada)).toEqual([])
    await expect(as(ada, async (sql) => {
      await sql`select app.limit_to_assistant_boards()`
      await sql`insert into columns (board_id, title, position) values (${boardId}, 'Nope', 99)`
    })).rejects.toMatchObject({ code: '42501' })

    expect(await as(ada, sql => sql`update boards set assistant_enabled = true where id = ${boardId} returning 1`)).toHaveLength(1)
    expect(await visibleBoards(ada)).toEqual([boardId])
    expect(await visibleBoards(bob)).toEqual([boardId])
  })
})
