// Repeating cards (0195_card_repeat.sql): a normal card with a due date and a
// card_recurrences row makes its next card when it is marked complete, and the
// schedule moves to that copy. Same setup as card-templates.test.ts.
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

async function createUser(name: string) {
  const [u] = await auth`insert into users (email, name) values (${`${name}-${randomUUID()}@test.local`}, ${name}) returning id, email`
  return u as { id: string, email: string }
}

type User = { id: string, email: string }
let boardOwner: User, editor: User, viewer: User
let boardId: string
let todoId: string
let doneId: string
let tagA: string
let tagB: string
let fieldId: string

/** Today plus `days` as YYYY-MM-DD, by the database's clock. */
async function day(days: number) {
  const [r] = await owner`select (current_date + ${days}::int)::text as d`
  return r!.d as string
}

/** A card due in `dueIn` days (start two days before) with tags, an assignee, checklists, a field value and a comment. */
async function richCard(dueIn = 3, columnId = todoId) {
  return as(editor.id, async (sql) => {
    const [c] = await sql`insert into cards (board_id, column_id, title, description, position, priority, estimate, start_date, due_date, created_by)
      values (${boardId}, ${columnId}, 'Pay rent', 'Body', 1, 'high', 2, current_date + ${dueIn - 2}::int, current_date + ${dueIn}::int, ${editor.id}) returning id`
    const id = c!.id as string
    await sql`insert into card_tags (card_id, tag_id, board_id) values (${id}, ${tagA}, ${boardId}), (${id}, ${tagB}, ${boardId})`
    await sql`insert into card_assignees (card_id, user_id, board_id) values (${id}, ${editor.id}, ${boardId})`
    await sql`insert into checklist_items (card_id, board_id, text, done, position) values (${id}, ${boardId}, 'One', true, 1)`
    await sql`insert into card_field_values (card_id, board_id, field_id, value) values (${id}, ${boardId}, ${fieldId}, '"x"')`
    await sql`insert into card_comments (card_id, board_id, author_id, body) values (${id}, ${boardId}, ${editor.id}, 'Hi')`
    return id
  })
}

const repeat = (userId: string, cardId: string, fields: { rule?: string, interval?: number, weekdays?: number[] | null, columnId?: string, active?: boolean } = {}) =>
  as(userId, async sql => (await sql`
    insert into card_recurrences (board_id, template_card_id, column_id, rule, interval, weekdays, due_in_days, active, created_by, next_run_at)
    values (${boardId}, ${cardId}, ${fields.columnId ?? todoId}, ${fields.rule ?? 'daily'}, ${fields.interval ?? 1}, ${fields.weekdays ?? null}::smallint[],
            5, ${fields.active ?? true}, ${userId}, now())
    returning id, next_run_at::date::text as next, due_in_days`)[0]!)

const complete = (userId: string, cardId: string) =>
  as(userId, sql => sql`update cards set completed_at = now() where id = ${cardId}`)

const cardState = async (id: string) => (await owner`
  select c.title, c.description, c.priority, c.estimate::float8 as estimate, c.start_date::text as start, c.due_date::text as due,
    c.column_id, c.completed_at is not null as completed, c.created_by,
    array(select tag_id::text from card_tags where card_id = c.id order by tag_id) as tags,
    array(select user_id::text from card_assignees where card_id = c.id) as assignees,
    array(select i.text || ':' || i.done from checklist_items i where i.card_id = c.id order by i.position) as checklist,
    array(select value #>> '{}' from card_field_values where card_id = c.id) as fields,
    (select count(*)::int from card_comments where card_id = c.id) as comments,
    (select r.id from card_recurrences r where r.template_card_id = c.id) as recurrence
  from cards c where id = ${id}`)[0]!

beforeAll(async () => {
  ;[boardOwner, editor, viewer] = await Promise.all(['owner', 'editor', 'viewer'].map(createUser)) as User[]
  await as(boardOwner.id, async (sql) => {
    ;[{ id: boardId }] = await sql`select id from app.create_board('Repeat board')` as any
    ;[{ id: todoId }] = await sql`insert into columns (board_id, title, position) values (${boardId}, 'Todo', 1) returning id` as any
    ;[{ id: doneId }] = await sql`insert into columns (board_id, title, position) values (${boardId}, 'Done', 2) returning id` as any
    ;[{ id: tagA }] = await sql`insert into tags (board_id, name, color) values (${boardId}, 'a', '#ff0000') returning id` as any
    ;[{ id: tagB }] = await sql`insert into tags (board_id, name, color) values (${boardId}, 'b', '#00ff00') returning id` as any
    ;[{ id: fieldId }] = await sql`insert into board_fields (board_id, name, kind, position) values (${boardId}, 'Note', 'text', 1) returning id` as any
    await sql`select app.add_board_member(${boardId}, ${editor.email}, 'editor')`
    await sql`select app.add_board_member(${boardId}, ${viewer.email}, 'viewer')`
  })
})

afterAll(async () => {
  await owner`delete from boards where id = ${boardId}`
  await owner`delete from users where id = any(${[boardOwner, editor, viewer].map(u => u.id)})`
  await Promise.all([app.end(), auth.end(), owner.end()])
})

describe('repeating cards', () => {
  it('need a due date and an editor; next_run_at is the next due date, due_in_days is dropped', async () => {
    const plain = await as(editor.id, async sql => (await sql`insert into cards (board_id, column_id, title, position, created_by) values (${boardId}, ${todoId}, 'No date', 1, ${editor.id}) returning id`)[0]!.id as string)
    await rejectsWith(repeat(editor.id, plain), 'KB012')
    const card = await richCard(3)
    await rejectsWith(repeat(viewer.id, card), '42501')
    const rec = await repeat(editor.id, card, { interval: 2 })
    expect(rec).toMatchObject({ next: await day(5), due_in_days: null })
    expect((await as(viewer.id, sql => sql`select id from card_recurrences where id = ${rec.id}`)).length).toBe(1)
  })

  it('completing makes the next card with the next due date and moves the schedule to it', async () => {
    const card = await richCard(3)
    const rec = await repeat(editor.id, card, { interval: 7, columnId: doneId })
    const before = await cardState(card)
    await complete(boardOwner.id, card)

    const [made] = await owner`select template_card_id as id from card_recurrences where id = ${rec.id}`
    expect(made!.id).not.toBe(card)
    const next = await cardState(made!.id)
    expect(next).toMatchObject({
      title: 'Pay rent', description: 'Body', priority: 'high', estimate: 2, start: await day(8), due: await day(10),
      column_id: doneId, completed: false, created_by: boardOwner.id,
      tags: before.tags, assignees: [editor.id], checklist: ['One:false'], fields: ['x'], comments: 0, recurrence: rec.id,
    })
    // The completed card keeps everything but the schedule.
    expect(await cardState(card)).toMatchObject({ ...before, completed: true, recurrence: null })
    const [row] = await owner`select next_run_at::date::text as next, last_run_at is not null as ran from card_recurrences where id = ${rec.id}`
    expect(row).toEqual({ next: await day(17), ran: true })

    // Reopening and completing the old card again makes nothing.
    const count = async () => (await owner`select count(*)::int as n from cards where board_id = ${boardId}`)[0]!.n as number
    const n = await count()
    await as(editor.id, sql => sql`update cards set completed_at = null where id = ${card}`)
    await complete(editor.id, card)
    expect(await count()).toBe(n)
  })

  it('a late finish skips to the first date from today on; weekly rules keep their weekdays', async () => {
    const card = await richCard(-10)
    await repeat(editor.id, card, { interval: 7 })
    await complete(editor.id, card)
    const [made] = await owner`select due_date::text as due, start_date::text as start from cards c
      where c.id = (select template_card_id from card_recurrences where board_id = ${boardId} and last_run_at is not null order by last_run_at desc limit 1)`
    expect(made).toEqual({ due: await day(4), start: await day(2) })

    const weekly = await richCard(0)
    const [dow] = await owner`select extract(isodow from current_date)::int as d`
    const rec = await repeat(editor.id, weekly, { rule: 'weekly', weekdays: [dow!.d] })
    await complete(editor.id, weekly)
    const [w] = await owner`select c.due_date::text as due from card_recurrences r join cards c on c.id = r.template_card_id where r.id = ${rec.id}`
    expect(w!.due).toBe(await day(7))
  })

  it('a mark_completed column rule repeats the card too; the copy skips tags its column removes', async () => {
    await as(boardOwner.id, sql => sql`insert into column_rules (board_id, column_id, kind) values (${boardId}, ${doneId}, 'mark_completed')`)
    await as(boardOwner.id, sql => sql`insert into column_rules (board_id, column_id, kind, tag_id) values (${boardId}, ${todoId}, 'remove_tag', ${tagB})`)
    try {
      const card = await richCard(1)
      const rec = await repeat(editor.id, card)
      await as(editor.id, sql => sql`update cards set column_id = ${doneId} where id = ${card}`)
      const [r] = await owner`select template_card_id from card_recurrences where id = ${rec.id}`
      expect(r!.template_card_id).not.toBe(card)
      expect(await cardState(r!.template_card_id)).toMatchObject({ column_id: todoId, due: await day(2), tags: [tagA], completed: false })
    }
    finally {
      await owner`delete from column_rules where board_id = ${boardId}`
    }
  })

  it('paused schedules do nothing; the timer never runs card schedules', async () => {
    const card = await richCard(2)
    const rec = await repeat(editor.id, card, { active: false })
    await complete(editor.id, card)
    expect((await owner`select template_card_id from card_recurrences where id = ${rec.id}`)[0]!.template_card_id).toBe(card)

    const other = await richCard(2)
    const rec2 = await repeat(editor.id, other)
    await owner`update card_recurrences set next_run_at = now() - interval '1 day' where id = ${rec2.id}`
    const ran = (await auth`select * from app.run_due_recurrences()`).filter(r => r.recurrence_id === rec2.id)
    expect(ran).toEqual([])
  })

  it('a new due date moves the next date; clearing it deletes the schedule', async () => {
    const card = await richCard(2)
    const rec = await repeat(editor.id, card)
    await as(editor.id, sql => sql`update cards set due_date = current_date + 5 where id = ${card}`)
    expect((await owner`select next_run_at::date::text as next from card_recurrences where id = ${rec.id}`)[0]!.next).toBe(await day(6))
    await as(editor.id, sql => sql`update cards set start_date = null, due_date = null where id = ${card}`)
    expect((await owner`select id from card_recurrences where id = ${rec.id}`).length).toBe(0)
  })
})
