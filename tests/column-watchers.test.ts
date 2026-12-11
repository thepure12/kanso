// Watched columns (0196/0197_column_watchers_rls.sql): personal rows, and
// app.fan_out_notification telling watchers about cards that land in the
// column, once per person and activity, under the `column` event.
import { randomBytes, randomUUID } from 'node:crypto'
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

type User = { id: string, email: string, name: string }

async function createUser(name: string): Promise<User> {
  const [u] = await auth`insert into users (email, name) values (${`${name}-${randomUUID()}@test.local`}, ${name}) returning id, email, name`
  return u as User
}

let ann: User, bob: User, cid: User, eve: User
let boardId: string, todoId: string, doingId: string, doneId: string

const watch = (u: User, columnId: string) =>
  as(u.id, sql => sql`insert into column_watchers (column_id, board_id, user_id) values (${columnId}, ${boardId}, ${u.id}) on conflict do nothing`)
const unwatch = (u: User, columnId: string) =>
  as(u.id, sql => sql`delete from column_watchers where column_id = ${columnId} and user_id = ${u.id}`)

const setPrefs = (u: User, prefs: object) =>
  as(u.id, sql => sql`update users set notification_prefs = ${sql.json(prefs as postgres.JSONValue)} where id = ${u.id}`)

const setLevel = (u: User, level: 'direct' | 'none' | null) =>
  as(u.id, sql => level
    ? sql`insert into board_notification_settings (user_id, board_id, level) values (${u.id}, ${boardId}, ${level})
          on conflict (user_id, board_id) do update set level = excluded.level`
    : sql`delete from board_notification_settings where user_id = ${u.id} and board_id = ${boardId}`)

const newCard = (u: User, columnId = todoId, ...assignees: User[]) =>
  as(u.id, async (sql) => {
    const [c] = await sql`insert into cards (board_id, column_id, title, position, created_by) values (${boardId}, ${columnId}, 'Card', 1, ${u.id}) returning id`
    for (const a of assignees) await sql`insert into card_assignees (card_id, user_id, board_id) values (${c!.id}, ${a.id}, ${boardId})`
    return c!.id as string
  })

const move = (u: User, cardId: string, columnId: string) =>
  as(u.id, sql => sql`update cards set column_id = ${columnId} where id = ${cardId}`)

// The notifications a user has for a card: activity kind and whether it came through a watched column.
const inbox = (u: User, cardId: string) =>
  as(u.id, async sql => (await sql`
    select a.kind, n.column_watch from notifications n join card_activity a on a.id = n.activity_id
    where n.card_id = ${cardId} order by a.created_at, a.id`).map(r => `${r.kind}${r.column_watch ? ':column' : ''}`))

beforeAll(async () => {
  ;[ann, bob, cid, eve] = await Promise.all(['ann', 'bob', 'cid', 'eve'].map(createUser))
  // A board created in the same transaction notifies nobody, so in two steps.
  const [{ id }] = await as(ann.id, sql => sql`select id from app.create_board('Column watchers board')`) as any
  boardId = id
  await as(ann.id, async (sql) => {
    ;[{ id: todoId }] = await sql`insert into columns (board_id, title, position) values (${boardId}, 'Todo', 1) returning id` as any
    ;[{ id: doingId }] = await sql`insert into columns (board_id, title, position) values (${boardId}, 'Doing', 2) returning id` as any
    ;[{ id: doneId }] = await sql`insert into columns (board_id, title, position) values (${boardId}, 'Done', 3) returning id` as any
    await sql`select app.add_board_member(${boardId}, ${bob.email}, 'editor')`
    await sql`select app.add_board_member(${boardId}, ${cid.email}, 'viewer')`
  })
})

afterAll(async () => {
  await as(ann.id, sql => sql`delete from boards where id = ${boardId}`)
  await owner_`delete from users where id in ${owner_([ann.id, bob.id, cid.id, eve.id])}`
  await Promise.all([app.end(), auth.end(), owner_.end()])
})

describe('rows', () => {
  it('are personal: own rows only, on columns one can see; viewers too', async () => {
    await watch(cid, doneId)
    await rejectsWith(as(bob.id, sql => sql`insert into column_watchers (column_id, board_id, user_id) values (${doneId}, ${boardId}, ${ann.id})`), '42501')
    await rejectsWith(watch(eve, doneId), '42501')
    // The column must be of the given board.
    await rejectsWith(as(bob.id, sql => sql`insert into column_watchers (column_id, board_id, user_id) values (${doneId}, ${randomUUID()}, ${bob.id})`), '42501')
    expect(await as(bob.id, sql => sql`select user_id from column_watchers where board_id = ${boardId}`)).toEqual([])
    expect((await as(cid.id, sql => sql`select user_id from column_watchers where board_id = ${boardId}`)).map(r => r.user_id)).toEqual([cid.id])
    const removed = await as(bob.id, sql => sql`delete from column_watchers where user_id = ${cid.id}`)
    expect(removed.count).toBe(0)
    await unwatch(cid, doneId)
  })

  it('go with their column', async () => {
    const [{ id: extra }] = await as(ann.id, sql => sql`insert into columns (board_id, title, position) values (${boardId}, 'Extra', 9) returning id`) as any
    await watch(bob, extra)
    await as(ann.id, sql => sql`delete from columns where id = ${extra}`)
    expect(await owner_`select 1 from column_watchers where column_id = ${extra}`).toHaveLength(0)
  })

  it('limited members watch only columns they can see', async () => {
    await as(ann.id, async (sql) => {
      await sql`insert into board_member_limits (board_id, user_id, default_access) values (${boardId}, ${bob.id}, 'edit')`
      await sql`insert into board_member_access (board_id, user_id, column_id, access) values (${boardId}, ${bob.id}, ${doingId}, 'none')`
    })
    await rejectsWith(watch(bob, doingId), '42501')
    await watch(bob, doneId)
    await unwatch(bob, doneId)
    await as(ann.id, sql => sql`delete from board_member_limits where board_id = ${boardId} and user_id = ${bob.id}`)
  })
})

describe('notifications', () => {
  it('cards created in or moved into a watched column notify its watchers, not the actor', async () => {
    await watch(bob, doingId)
    await watch(cid, doingId)
    const created = await newCard(ann, doingId)
    expect(await inbox(bob, created)).toEqual(['created:column'])
    const moved = await newCard(ann)
    await move(ann, moved, doingId)
    expect(await inbox(bob, moved)).toEqual(['moved:column'])
    expect(await inbox(cid, moved)).toEqual(['moved:column'])
    // Moves out of it or between other columns say nothing.
    await move(ann, moved, doneId)
    await move(ann, moved, todoId)
    expect(await inbox(bob, moved)).toEqual(['moved:column'])
    // One's own moves never notify oneself.
    await move(bob, moved, doingId)
    expect(await inbox(bob, moved)).toEqual(['moved:column'])
    expect(await inbox(cid, moved)).toEqual(['moved:column', 'moved:column'])
    // Nor does a card one creates there.
    const own = await newCard(bob, doingId)
    expect(await inbox(bob, own)).toEqual([])
    await unwatch(bob, doingId)
    await unwatch(cid, doingId)
  })

  it('one notification per person, also when assigned to or watching the card', async () => {
    await watch(bob, doneId)
    const id = await newCard(ann, todoId, bob)
    await as(bob.id, sql => sql`insert into card_watchers (card_id, board_id, user_id) values (${id}, ${boardId}, ${bob.id}) on conflict do nothing`)
    await move(ann, id, doneId)
    expect(await inbox(bob, id)).toEqual(['assigned', 'moved:column'])
    expect(await owner_`select 1 from notifications where card_id = ${id} and user_id = ${bob.id}`).toHaveLength(2)
    await unwatch(bob, doneId)
  })

  it('event `column`: its own inbox setting, apart from `moved`', async () => {
    await watch(bob, doneId)
    // Moves muted, column arrivals still come.
    await setPrefs(bob, { moved: { inbox: false } })
    const a = await newCard(ann, todoId, bob)
    await move(ann, a, doneId)
    expect(await inbox(bob, a)).toEqual(['assigned', 'moved:column'])
    // Column arrivals muted: an assignee still gets the move, as a plain move.
    await setPrefs(bob, { column: { inbox: false } })
    const b = await newCard(ann, todoId, bob)
    await move(ann, b, doneId)
    expect(await inbox(bob, b)).toEqual(['assigned', 'moved'])
    // Both muted: nothing.
    await setPrefs(bob, { moved: { inbox: false }, column: { inbox: false } })
    const c = await newCard(ann, todoId, bob)
    await move(ann, c, doneId)
    expect(await inbox(bob, c)).toEqual(['assigned'])
    await setPrefs(bob, {})
    await unwatch(bob, doneId)
  })

  // In one transaction that is rolled back: a running server claims queued push messages
  // as soon as they are committed (NOTIFY push_messages).
  it('push follows the `column` event', async () => {
    const result = await owner_.begin(async (sql) => {
      const [{ id: sid }] = await sql`insert into user_sessions (user_id, user_agent, ip) values (${bob.id}, 'test', '10.0.0.1') returning id` as any
      await sql`insert into push_subscriptions (user_id, endpoint, p256dh, auth, session_id) values (${bob.id}, ${`https://push.example.test/${randomUUID()}`},
        ${randomBytes(65).toString('base64url')}, ${randomBytes(16).toString('base64url')}, ${sid})`
      await sql`insert into column_watchers (column_id, board_id, user_id) values (${doneId}, ${boardId}, ${bob.id})`
      await sql`select set_config('app.user_id', ${ann.id}, true)`
      const queued = async (prefs: object) => {
        await sql`update users set notification_prefs = ${sql.json(prefs as postgres.JSONValue)} where id = ${bob.id}`
        const [{ id }] = await sql`insert into cards (board_id, column_id, title, position) values (${boardId}, ${todoId}, 'Push', 1) returning id` as any
        await sql`insert into card_assignees (card_id, user_id, board_id) values (${id}, ${bob.id}, ${boardId})`
        await sql`update cards set column_id = ${doneId} where id = ${id}`
        return (await sql`select a.kind from push_messages m join notifications n on n.id = m.notification_id
          join card_activity a on a.id = n.activity_id where n.card_id = ${id} order by a.created_at`).map(r => r.kind as string)
      }
      const out = [await queued({ column: { push: false } }), await queued({ moved: { push: false } })]
      throw Object.assign(new Error('rollback'), { out })
    }).catch((e: { out?: string[][] }) => {
      if (!e.out) throw e
      return e.out
    })
    // Arrived in a watched column: event `column`, whose push is off.
    expect(result[0]).toEqual(['assigned'])
    // Moves muted for push, column arrivals not.
    expect(result[1]).toEqual(['assigned', 'moved'])
  })

  it('email follows the `column` event in the digest', async () => {
    await auth`update users set email_verified_at = now() where id = ${cid.id}`
    await watch(cid, doneId)
    await setPrefs(cid, { column: { email: false } })
    const id = await newCard(ann)
    await move(ann, id, doneId)
    expect(await inbox(cid, id)).toEqual(['moved:column'])
    await owner_`insert into user_digests (user_id, name, time_zone) values (${cid.id}, 'Test digest', 'UTC')`
    await owner_`update user_digests set next_run_at = now() - interval '1 minute' where user_id = ${cid.id}`
    const [row] = await auth`select * from app.claim_user_digests(${cid.id})`
    expect(row?.items ?? []).toEqual([])
    await owner_`delete from user_digests where user_id = ${cid.id}`
    await setPrefs(cid, {})
    await unwatch(cid, doneId)
  })

  it('board level: direct still sends them, none silences them', async () => {
    await watch(bob, doneId)
    await setLevel(bob, 'direct')
    const id = await newCard(ann)
    await move(ann, id, doneId)
    expect(await inbox(bob, id)).toEqual(['moved:column'])
    await setLevel(bob, 'none')
    const quiet = await newCard(ann, doneId)
    expect(await inbox(bob, quiet)).toEqual([])
    await setLevel(bob, null)
    await unwatch(bob, doneId)
  })

  it('only cards the watcher can see', async () => {
    await watch(bob, doneId)
    const hidden = await newCard(ann)
    await as(ann.id, async (sql) => {
      await sql`insert into board_member_limits (board_id, user_id, default_access) values (${boardId}, ${bob.id}, 'edit')`
      await sql`insert into board_member_access (board_id, user_id, card_id, access) values (${boardId}, ${bob.id}, ${hidden}, 'none')`
    })
    await move(ann, hidden, doneId)
    expect(await owner_`select 1 from notifications where card_id = ${hidden} and user_id = ${bob.id}`).toHaveLength(0)
    await as(ann.id, sql => sql`delete from board_member_limits where board_id = ${boardId} and user_id = ${bob.id}`)
    // Nor after leaving the board.
    await owner_`delete from board_members where board_id = ${boardId} and user_id = ${cid.id}`
    await owner_`insert into column_watchers (column_id, board_id, user_id) values (${doneId}, ${boardId}, ${cid.id})`
    const gone = await newCard(ann, doneId)
    expect(await owner_`select 1 from notifications where card_id = ${gone} and user_id = ${cid.id}`).toHaveLength(0)
    await unwatch(bob, doneId)
  })
})
