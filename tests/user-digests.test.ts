// Email digests (0167_user_digests_rls.sql): personal rows, the schedule
// trigger (app.digest_next_run) and app.claim_user_digests. Created users are
// deleted at the end as the owner role (their digests go with them).
import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const app = postgres(process.env.NUXT_DATABASE_URL!, { onnotice: () => {} })
const auth = postgres(process.env.NUXT_AUTH_DATABASE_URL!, { onnotice: () => {} })
const owner = postgres(process.env.MIGRATION_DATABASE_URL!, { onnotice: () => {} })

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
type User = { id: string, email: string }
async function createUser(name: string, verified = true): Promise<User> {
  const [u] = await auth`insert into users (email, name, email_verified_at) values (${`${name}-${randomUUID()}@test.local`}, ${name}, ${verified ? new Date() : null}) returning id, email`
  created.push(u!.id)
  return u as User
}

async function addDigest(user: User, fields: Record<string, unknown> = {}): Promise<string> {
  const row = { user_id: user.id, name: `Digest ${randomUUID().slice(0, 8)}`, time_zone: 'UTC', ...fields }
  const [d] = await as(user.id, sql => sql`insert into user_digests ${sql(row)} returning id`)
  return d!.id
}

/** Makes a digest due now, as if its send time had just passed. */
const makeDue = (id: string) => owner`update user_digests set next_run_at = now() - interval '1 minute' where id = ${id}`
const claim = (user: User) => auth`select * from app.claim_user_digests(${user.id})`

afterAll(async () => {
  await owner`delete from boards where id in (select board_id from board_members where user_id = any(${created}))`
  await owner`delete from users where id = any(${created})`
  await Promise.all([app.end(), auth.end(), owner.end()])
})

describe('app.digest_next_run', () => {
  const next = async (time: string, tz: string, days: number[], after: string) =>
    (await owner`select app.digest_next_run(${time}, ${tz}, ${days}::smallint[], ${after}::timestamptz) as t`)[0]!.t as Date

  it('takes today when the time has not passed, else the next picked weekday', async () => {
    // 2026-12-02 is a Wednesday.
    expect((await next('07:00', 'UTC', [1, 2, 3, 4, 5, 6, 7], '2026-12-02T06:00Z')).toISOString()).toBe('2026-12-02T07:00:00.000Z')
    expect((await next('07:00', 'UTC', [1, 2, 3, 4, 5, 6, 7], '2026-12-02T07:00Z')).toISOString()).toBe('2026-12-03T07:00:00.000Z')
    // Monday only: the following Monday.
    expect((await next('07:00', 'UTC', [1], '2026-12-02T06:00Z')).toISOString()).toBe('2026-12-07T07:00:00.000Z')
    // Wednesday only, already past: a week later.
    expect((await next('07:00', 'UTC', [3], '2026-12-02T08:00Z')).toISOString()).toBe('2026-12-09T07:00:00.000Z')
  })

  it('counts the time and the weekday in the digest\'s zone', async () => {
    // 08:30 in Berlin (UTC+1 in winter) is 07:30 UTC.
    expect((await next('08:30', 'Europe/Berlin', [3], '2026-12-02T00:00Z')).toISOString()).toBe('2026-12-02T07:30:00.000Z')
    // 23:00 UTC Tuesday is already Wednesday in Tokyo.
    expect((await next('09:00', 'Asia/Tokyo', [3], '2026-12-01T23:00Z')).toISOString()).toBe('2026-12-02T00:00:00.000Z')
  })
})

describe('user_digests rows', () => {
  let me: User, other: User
  beforeAll(async () => {
    ;[me, other] = [await createUser('me'), await createUser('other')]
  })

  it('are personal: each user sees and changes only their own', async () => {
    const id = await addDigest(me)
    expect(await as(me.id, sql => sql`select id from user_digests where id = ${id}`)).toHaveLength(1)
    expect(await as(other.id, sql => sql`select id from user_digests where id = ${id}`)).toHaveLength(0)
    expect((await as(other.id, sql => sql`update user_digests set name = 'Mine' where id = ${id}`)).count).toBe(0)
    expect((await as(other.id, sql => sql`delete from user_digests where id = ${id}`)).count).toBe(0)
    await rejectsWith(as(other.id, sql => sql`insert into user_digests (user_id, name, time_zone) values (${me.id}, 'Sneaky', 'UTC')`), '42501')
    // The schedule, the send state and the owner are not the user's to set.
    await rejectsWith(as(me.id, sql => sql`update user_digests set next_run_at = now() where id = ${id}`), '42501')
    await rejectsWith(as(me.id, sql => sql`update user_digests set last_sent_at = now() where id = ${id}`), '42501')
    await rejectsWith(as(me.id, sql => sql`update user_digests set user_id = ${other.id} where id = ${id}`), '42501')
  })

  it('get their next send time from the schedule, and none while off', async () => {
    const id = await addDigest(me, { send_time: '07:00', weekdays: [1] })
    const [a] = await owner`select next_run_at, (next_run_at at time zone 'UTC')::time::text as t, extract(isodow from next_run_at at time zone 'UTC')::int as d from user_digests where id = ${id}`
    expect(a!.next_run_at.getTime()).toBeGreaterThan(Date.now())
    expect(a).toMatchObject({ t: '07:00:00', d: 1 })
    await as(me.id, sql => sql`update user_digests set send_time = '18:15', weekdays = '{5}' where id = ${id}`)
    const [b] = await owner`select (next_run_at at time zone 'UTC')::time::text as t, extract(isodow from next_run_at at time zone 'UTC')::int as d from user_digests where id = ${id}`
    expect(b).toMatchObject({ t: '18:15:00', d: 5 })
    await as(me.id, sql => sql`update user_digests set active = false where id = ${id}`)
    expect((await owner`select next_run_at from user_digests where id = ${id}`)[0]!.next_run_at).toBeNull()
    await as(me.id, sql => sql`update user_digests set active = true where id = ${id}`)
    expect((await owner`select next_run_at from user_digests where id = ${id}`)[0]!.next_run_at).not.toBeNull()
  })

  it('refuse bad schedules and empty digests', async () => {
    await rejectsWith(addDigest(me, { time_zone: 'Nowhere/Atlantis' }), '22023')
    await rejectsWith(addDigest(me, { send_time: '24:00' }), '23514')
    await rejectsWith(addDigest(me, { weekdays: [] }), '23514')
    await rejectsWith(addDigest(me, { weekdays: [0, 1] }), '23514')
    await rejectsWith(addDigest(me, { include_notifications: false, include_due: false }), '23514')
    // Board activity alone is enough.
    await addDigest(me, { include_notifications: false, include_due: false, activity: owner.json({ boardIds: [], kinds: [] }) })
    // A card list alone is enough.
    await addDigest(me, { include_notifications: false, include_due: false, cards: owner.json({ people: 'assigned' }) })
  })

  it('have names unique per user, case-insensitively', async () => {
    await addDigest(me, { name: 'Morning' })
    await rejectsWith(addDigest(me, { name: 'morning' }), '23505')
    await addDigest(other, { name: 'Morning' })
  })
})

describe('app.claim_user_digests', () => {
  let boardOwner: User, reader: User, unverified: User
  let cardId: string

  beforeAll(async () => {
    ;[boardOwner, reader, unverified] = [await createUser('bo'), await createUser('reader'), await createUser('unverified', false)]
    await auth`update users set locale = 'de' where id = ${reader.id}`
    // A board created in the same transaction notifies nobody, so in two steps.
    const [{ id: b }] = await as(boardOwner.id, sql => sql`select id from app.create_board('Digest board', null)`) as any
    cardId = await as(boardOwner.id, async (sql) => {
      await sql`select app.add_board_member(${b}, ${reader.email}, 'editor')`
      const [{ id: col }] = await sql`insert into columns (board_id, title, position) values (${b}, 'Todo', 1) returning id` as any
      const [{ id: card }] = await sql`insert into cards (board_id, column_id, title, position, created_by, due_date) values (${b}, ${col}, 'Digest card', 1, ${boardOwner.id}, current_date) returning id` as any
      await sql`insert into card_assignees (card_id, user_id, board_id) values (${card}, ${reader.id}, ${b})`
      return card
    })
  })

  it('cannot be called by kanban_app', async () => {
    await rejectsWith(as(reader.id, sql => sql`select * from app.claim_user_digests()`), '42501')
  })

  it('claims only digests that are due, once, and moves them on', async () => {
    const id = await addDigest(reader)
    expect(await claim(reader)).toEqual([])
    await makeDue(id)
    const rows = await claim(reader)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ digest_id: id, user_id: reader.id, locale: 'de', time_zone: 'UTC', cards: null })
    expect(rows[0]!.items).toEqual([expect.objectContaining({ cardId, cardTitle: 'Digest card', kind: 'assigned', actorName: 'bo' })])
    expect(rows[0]!.due).toEqual([expect.objectContaining({ cardId, cardTitle: 'Digest card' })])
    expect(await claim(reader)).toEqual([])
    const [d] = await owner`select next_run_at, last_sent_at from user_digests where id = ${id}`
    expect(d!.next_run_at.getTime()).toBeGreaterThan(Date.now())
    expect(d!.last_sent_at).not.toBeNull()

    // Next time: only notifications since this send.
    await makeDue(id)
    expect((await claim(reader))[0]!.items).toEqual([])
    await as(boardOwner.id, sql => sql`insert into card_comments (card_id, board_id, author_id, body) select ${cardId}, board_id, ${boardOwner.id}, 'ping' from cards where id = ${cardId}`)
    await makeDue(id)
    expect((await claim(reader))[0]!.items.map((i: { kind: string }) => i.kind)).toEqual(['commented'])
    await owner`delete from user_digests where id = ${id}`
  })

  it('fills only the sections the digest asks for and returns its card query', async () => {
    const query = { people: 'assigned', userIds: [], columns: ['Todo'], boardIds: [], tags: [], priorities: [], due: [], showDone: false }
    const id = await addDigest(reader, { include_notifications: false, include_due: false, cards: owner.json(query) })
    await makeDue(id)
    const [row] = await claim(reader)
    expect(row).toMatchObject({ items: [], due: [], cards: query })
    await owner`delete from user_digests where id = ${id}`
  })

  it('app.my_digest_now builds the caller\'s own digest without moving its schedule', async () => {
    const id = await addDigest(reader)
    const before = (await owner`select next_run_at, last_sent_at from user_digests where id = ${id}`)[0]!
    const [row] = await as(reader.id, sql => sql`select * from app.my_digest_now(${id})`)
    expect(row).toMatchObject({ digest_id: id, user_id: reader.id, locale: 'de', cards: null })
    expect(row!.items.map((i: { cardId: string }) => i.cardId)).toContain(cardId)
    expect(row!.due).toEqual([expect.objectContaining({ cardId })])
    // Twice gives the same: nothing moved, so the scheduled run still brings them.
    expect((await as(reader.id, sql => sql`select * from app.my_digest_now(${id})`))[0]!.items).toEqual(row!.items)
    expect((await owner`select next_run_at, last_sent_at from user_digests where id = ${id}`)[0]).toEqual(before)
    await makeDue(id)
    expect((await claim(reader))[0]!.items).toEqual(row!.items)
    // Only one's own.
    await rejectsWith(as(boardOwner.id, sql => sql`select * from app.my_digest_now(${id})`), 'P0002')
    await rejectsWith(as(reader.id, sql => sql`select * from app.my_digest_now(${randomUUID()})`), 'P0002')
    await rejectsWith(as(reader.id, sql => sql`select * from app.digest_sections(${reader.id}, null, true, true, true)`), '42501')
    await owner`delete from user_digests where id = ${id}`
  })

  it('limits the notifications to the digest\'s boards when it names some', async () => {
    const boardId = (await owner`select board_id from cards where id = ${cardId}`)[0]!.board_id as string
    const id = await addDigest(reader, { notification_board_ids: [randomUUID()] })
    const items = async () => (await as(reader.id, sql => sql`select * from app.my_digest_now(${id})`))[0]!.items as { cardId: string }[]
    expect(await items()).toEqual([])
    await as(reader.id, sql => sql`update user_digests set notification_board_ids = ${[boardId]} where id = ${id}`)
    expect((await items()).map(i => i.cardId)).toContain(cardId)
    // Due soon is not limited.
    await as(reader.id, sql => sql`update user_digests set notification_board_ids = ${[randomUUID()]} where id = ${id}`)
    await makeDue(id)
    const [row] = await claim(reader)
    expect(row!.items).toEqual([])
    expect(row!.due).toEqual([expect.objectContaining({ cardId })])
    // An empty list is refused (null means every board).
    await rejectsWith(as(reader.id, sql => sql`update user_digests set notification_board_ids = '{}' where id = ${id}`), '23514')
    await owner`delete from user_digests where id = ${id}`
  })

  it('leaves completed cards and their checklist items out of due soon', async () => {
    const id = await addDigest(reader, { include_notifications: false })
    const done = await as(boardOwner.id, async (sql) => {
      const [k] = await sql`select board_id, column_id from cards where id = ${cardId}` as any
      const [{ id: card }] = await sql`insert into cards (board_id, column_id, title, position, created_by, due_date) values (${k.board_id}, ${k.column_id}, 'Done card', 2, ${boardOwner.id}, current_date) returning id` as any
      await sql`insert into card_assignees (card_id, user_id, board_id) values (${card}, ${reader.id}, ${k.board_id})`
      await sql`insert into checklist_items (card_id, board_id, text, position, assignee_id, due_date) values (${card}, ${k.board_id}, 'Step', 1, ${reader.id}, current_date)`
      return card as string
    })
    const dueIds = async () => ((await as(reader.id, sql => sql`select * from app.my_digest_now(${id})`))[0]!.due as { cardId: string }[]).map(d => d.cardId)
    expect((await dueIds()).filter(c => c === done)).toHaveLength(2)
    await as(boardOwner.id, sql => sql`update cards set completed_at = now() where id = ${done}`)
    expect(await dueIds()).toEqual([cardId])
    await makeDue(id)
    expect((await claim(reader))[0]!.due.map((d: { cardId: string }) => d.cardId)).toEqual([cardId])
    await owner`delete from cards where id = ${done}`
    await owner`delete from user_digests where id = ${id}`
  })

  it('returns the board activity settings and the previous run as since', async () => {
    const activity = { boardIds: [], kinds: ['moved'] }
    const id = await addDigest(reader, { include_notifications: false, include_due: false, activity: owner.json(activity) })
    await makeDue(id)
    const [first] = await claim(reader)
    expect(first).toMatchObject({ activity, since: null })
    await makeDue(id)
    const [second] = await claim(reader)
    expect(second!.since).toBeInstanceOf(Date)
    const [now] = await as(reader.id, sql => sql`select activity, since from app.my_digest_now(${id})`)
    expect(now).toMatchObject({ activity })
    await owner`delete from user_digests where id = ${id}`
  })

  it('app.my_board_activity lists others\' activity on readable boards, newest capped', async () => {
    const since = new Date(Date.now() - 60_000)
    const [boardId] = (await owner`select board_id from cards where id = ${cardId}`).map(r => r.board_id as string)
    // The reader's own comment is left out, the owner's change is kept.
    await as(reader.id, sql => sql`insert into card_comments (card_id, board_id, author_id, body) values (${cardId}, ${boardId}, ${reader.id}, 'mine')`)
    await as(boardOwner.id, sql => sql`update cards set priority = 'high' where id = ${cardId}`)
    const list = (userId: string, boards: string[] = [], kinds: string[] = [], max = 100) =>
      as(userId, sql => sql`select * from app.my_board_activity(${since}, ${boards}::uuid[], ${kinds}::text[], ${max})`).then(r => r[0]!)
    const all = await list(reader.id)
    expect(all.entries).toEqual(expect.arrayContaining([expect.objectContaining({ cardId, kind: 'priority', actorName: 'bo', boardName: 'Digest board' })]))
    expect(all.entries.some((e: { kind: string, actorName: string }) => e.kind === 'commented' && e.actorName === 'reader')).toBe(false)
    // Kinds and boards narrow it.
    expect((await list(reader.id, [], ['moved'])).entries).toEqual([])
    expect((await list(reader.id, [randomUUID()])).entries).toEqual([])
    expect((await list(reader.id, [boardId!], ['priority'])).entries).toHaveLength(1)
    // Capped to the newest, with the total.
    const capped = await list(reader.id, [], [], 1)
    expect(capped.entries).toHaveLength(1)
    expect(capped.total).toBe(all.total)
    // Someone without access sees nothing.
    expect((await list(unverified.id)).entries).toEqual([])
    // Archived boards are left out.
    await owner`update boards set archived_at = now() where id = ${boardId}`
    expect((await list(reader.id)).entries).toEqual([])
    await owner`update boards set archived_at = null where id = ${boardId}`
  })

  it('app.my_board_activity adds comment and description text with details', async () => {
    const since = new Date(Date.now() - 60_000)
    const [boardId] = (await owner`select board_id from cards where id = ${cardId}`).map(r => r.board_id as string)
    await as(boardOwner.id, sql => sql`insert into card_comments (card_id, board_id, author_id, body) values (${cardId}, ${boardId}, ${boardOwner.id}, ${`Hi @[reader](user:${reader.id})\n\nsee ![shot.png](attachment:${randomUUID()})`})`)
    await as(boardOwner.id, sql => sql`update cards set description = ${'x'.repeat(400)} where id = ${cardId}`)
    type Entry = { kind: string, detail?: string }
    const list = (details: boolean) => as(reader.id, sql => sql`select * from app.my_board_activity(${since}, '{}'::uuid[], '{commented,described}'::text[], 100, ${details})`).then(r => r[0]!.entries as Entry[])
    const withDetails = await list(true)
    expect(withDetails).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'commented', detail: 'Hi @reader see [shot.png]' })]))
    const described = withDetails.find(e => e.kind === 'described')!.detail!
    expect(described).toHaveLength(300)
    expect(described.endsWith('…')).toBe(true)
    expect((await list(false)).every(e => e.detail === undefined)).toBe(true)
  })

  it('app.my_board_activity lists the caller\'s own actions with with_own', async () => {
    const since = new Date(Date.now() - 60_000)
    const [boardId] = (await owner`select board_id from cards where id = ${cardId}`).map(r => r.board_id as string)
    await as(reader.id, sql => sql`insert into card_comments (card_id, board_id, author_id, body) values (${cardId}, ${boardId}, ${reader.id}, 'own')`)
    type Entry = { kind: string, actorName: string, detail?: string }
    const list = (own: boolean) => as(reader.id, sql => sql`select * from app.my_board_activity(${since}, '{}'::uuid[], '{commented}'::text[], 100, true, ${own})`).then(r => r[0]!.entries as Entry[])
    expect((await list(false)).some(e => e.actorName === 'reader')).toBe(false)
    expect(await list(true)).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'commented', actorName: 'reader', detail: 'own' })]))
  })

  it('skips digests that are off and users without a verified email', async () => {
    const off = await addDigest(reader, { active: false })
    await owner`update user_digests set next_run_at = now() - interval '1 minute' where id = ${off}`
    expect(await claim(reader)).toEqual([])
    await makeDue(await addDigest(unverified))
    expect(await claim(unverified)).toEqual([])
  })
})

describe('user_digest_runs', () => {
  let me: User, other: User
  beforeAll(async () => {
    ;[me, other] = [await createUser('runs'), await createUser('runs-other')]
  })
  const record = (digest: string, content: unknown, emailed = false) =>
    auth`select app.record_user_digest_run(${digest}, ${emailed}, ${auth.json(content as never)}) as id`.then(r => r[0]!.id as string | null)

  it('are written only by app.record_user_digest_run, as kanban_auth', async () => {
    const digest = await addDigest(me)
    await rejectsWith(as(me.id, sql => sql`select app.record_user_digest_run(${digest}, false, '{}'::jsonb)`), '42501')
    await rejectsWith(as(me.id, sql => sql`insert into user_digest_runs (digest_id, user_id, content) values (${digest}, ${me.id}, '{}')`), '42501')
    const id = await record(digest, { items: [], due: null, cards: null }, true)
    expect(id).toBeTruthy()
    expect(await record(randomUUID(), {})).toBeNull()
    const [row] = await owner`select user_id, emailed, content from user_digest_runs where id = ${id}`
    expect(row).toMatchObject({ user_id: me.id, emailed: true, content: { items: [], due: null, cards: null } })
  })

  it('are personal: read and deleted only by their user, and go with the digest', async () => {
    const digest = await addDigest(me)
    const id = await record(digest, { items: [], due: [], cards: null })
    expect(await as(me.id, sql => sql`select id from user_digest_runs where id = ${id}`)).toHaveLength(1)
    expect(await as(other.id, sql => sql`select id from user_digest_runs where id = ${id}`)).toHaveLength(0)
    expect((await as(other.id, sql => sql`delete from user_digest_runs where id = ${id}`)).count).toBe(0)
    await rejectsWith(as(me.id, sql => sql`update user_digest_runs set emailed = true where id = ${id}`), '42501')
    expect((await as(me.id, sql => sql`delete from user_digest_runs where id = ${id}`)).count).toBe(1)
    const again = await record(digest, { items: [], due: [], cards: null })
    await as(me.id, sql => sql`delete from user_digests where id = ${digest}`)
    expect(await owner`select id from user_digest_runs where id = ${again}`).toHaveLength(0)
  })

  it('keep the newest 30 per digest', async () => {
    const digest = await addDigest(me)
    const keep = await addDigest(me)
    await record(keep, { n: 0 })
    for (let n = 1; n <= 32; n++) await record(digest, { n })
    const rows = await owner`select (content->>'n')::int as n from user_digest_runs where digest_id = ${digest} order by created_at, id`
    expect(rows).toHaveLength(30)
    expect(rows.map(r => r.n)).not.toContain(1)
    expect(rows.map(r => r.n)).toContain(32)
    expect(await owner`select id from user_digest_runs where digest_id = ${keep}`).toHaveLength(1)
  })

  it('send_email can be changed by the user', async () => {
    const digest = await addDigest(me, { send_email: false })
    await as(me.id, sql => sql`update user_digests set send_email = true where id = ${digest}`)
    expect((await owner`select send_email from user_digests where id = ${digest}`)[0]!.send_email).toBe(true)
  })

  it('show_on_home can be changed by the user', async () => {
    const digest = await addDigest(me)
    expect((await owner`select show_on_home from user_digests where id = ${digest}`)[0]!.show_on_home).toBe(false)
    await as(me.id, sql => sql`update user_digests set show_on_home = true where id = ${digest}`)
    expect((await owner`select show_on_home from user_digests where id = ${digest}`)[0]!.show_on_home).toBe(true)
  })
})
