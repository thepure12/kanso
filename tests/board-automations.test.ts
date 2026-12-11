// Time-based board automations (board_automations, app.run_board_automations).
// Same setup as card-templates.test.ts; the owner role backdates cards and
// their activity to make them old enough.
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
  const [u] = await auth`insert into users (email, name, email_verified_at) values (${`${name}-${randomUUID()}@test.local`}, ${name}, now()) returning id, email`
  return u as { id: string, email: string }
}

type User = { id: string, email: string }
let boardOwner: User, editor: User, viewer: User, outsider: User
let boardId: string
let todoId: string
let doneId: string
let tagId: string
const boards: string[] = []

const newCard = (columnId = todoId, title = 'Card') =>
  as(editor.id, async sql => (await sql`insert into cards (board_id, column_id, title, position, created_by) values (${boardId}, ${columnId}, ${title}, 1, ${editor.id}) returning id`)[0]!.id as string)

/** Moves the card's creation and all its activity `days` days into the past. */
const age = (cardId: string, days: number) => owner.begin(sql => [
  sql`update cards set created_at = created_at - make_interval(days => ${days}) where id = ${cardId}`,
  sql`update card_activity set created_at = created_at - make_interval(days => ${days}) where card_id = ${cardId}`,
])

type Extra = { tagId?: string, priority?: string, columnId?: string, targetColumnId?: string, cardId?: string, reopen?: boolean }
const automate = (userId: string, kind: string, days: number, extra: Extra = {}) =>
  as(userId, async sql => (await sql`insert into board_automations (board_id, kind, days, tag_id, priority, column_id, target_column_id, card_id, reopen)
    values (${boardId}, ${kind}, ${days}, ${extra.tagId ?? null}, ${extra.priority ?? null}, ${extra.columnId ?? null}, ${extra.targetColumnId ?? null}, ${extra.cardId ?? null}, ${extra.reopen ?? false})
    returning id`)[0]!.id as string)

/** A column between Todo and Done (Done stays last), so a test has its own cards. */
const newColumn = (title: string) =>
  as(boardOwner.id, async sql => (await sql`insert into columns (board_id, title, position) values (${boardId}, ${title}, 1.5) returning id`)[0]!.id as string)

/** Runs the test board's automations (never the rest of the database); returns the card ids changed by `automationId`. */
const run = async (automationId: string) => (await auth`select * from app.run_board_automations(${boardId})`)
  .filter(r => r.automation_id === automationId).map(r => r.card_id as string)

const remove = (id: string) => owner`delete from board_automations where id = ${id}`

const lastActivity = async (cardId: string) => (await owner`select kind, actor_id, data from card_activity where card_id = ${cardId} order by created_at desc limit 1`)[0]!

beforeAll(async () => {
  ;[boardOwner, editor, viewer, outsider] = await Promise.all(['owner', 'editor', 'viewer', 'outsider'].map(createUser)) as User[]
  await as(boardOwner.id, async (sql) => {
    ;[{ id: boardId }] = await sql`select id from app.create_board('Automation board')` as any
    ;[{ id: todoId }] = await sql`insert into columns (board_id, title, position) values (${boardId}, 'Todo', 1) returning id` as any
    ;[{ id: doneId }] = await sql`insert into columns (board_id, title, position) values (${boardId}, 'Done', 2) returning id` as any
    ;[{ id: tagId }] = await sql`insert into tags (board_id, name, color) values (${boardId}, 'stale', '#ff0000') returning id` as any
    await sql`select app.add_board_member(${boardId}, ${editor.email}, 'editor')`
    await sql`select app.add_board_member(${boardId}, ${viewer.email}, 'viewer')`
  })
  boards.push(boardId)
})

afterAll(async () => {
  for (const b of boards) await owner`delete from boards where id = ${b}`
  await owner`delete from users where id = any(${[boardOwner, editor, viewer, outsider].map(u => u.id)})`
  await Promise.all([app.end(), auth.end(), owner.end()])
})

describe('board automations', () => {
  it('editors manage them, viewers read, outsiders see nothing', async () => {
    await rejectsWith(automate(viewer.id, 'archive_done', 7), '42501')
    const id = await automate(editor.id, 'archive_done', 7)
    try {
      expect((await as(viewer.id, sql => sql`select id from board_automations where id = ${id}`)).length).toBe(1)
      expect((await as(outsider.id, sql => sql`select id from board_automations where id = ${id}`)).length).toBe(0)
      expect((await as(viewer.id, sql => sql`update board_automations set days = 2 where id = ${id}`)).count).toBe(0)
      expect((await as(editor.id, sql => sql`update board_automations set days = 2, active = false where id = ${id}`)).count).toBe(1)
      // Kind is fixed (column grant).
      await rejectsWith(as(editor.id, sql => sql`update board_automations set kind = 'notify_stale' where id = ${id}`), '42501')
      // The same automation twice.
      await rejectsWith(automate(editor.id, 'archive_done', 3), '23505')
    }
    finally {
      await remove(id)
    }
  })

  it('checks the fields of each kind', async () => {
    await rejectsWith(automate(editor.id, 'tag_stale', 7), '23514')
    await rejectsWith(automate(editor.id, 'raise_priority', 7), '23514')
    await rejectsWith(automate(editor.id, 'archive_done', 0), '23514')
    await rejectsWith(automate(editor.id, 'notify_stale', 7, { priority: 'high' }), '23514')
  })

  it('kanban_app cannot run automations', async () => {
    await rejectsWith(as(editor.id, sql => sql`select * from app.run_board_automations()`), '42501')
  })

  it('archive_done archives cards that sat in the last column long enough', async () => {
    const old = await newCard(doneId)
    const fresh = await newCard(doneId)
    const open = await newCard(todoId)
    await age(old, 8)
    await age(open, 8)
    // Moved into the last column today: not yet.
    const movedToday = await newCard(todoId)
    await age(movedToday, 8)
    await as(editor.id, sql => sql`update cards set column_id = ${doneId} where id = ${movedToday}`)
    const id = await automate(editor.id, 'archive_done', 7)
    try {
      expect(await run(id)).toEqual([old])
      const [row] = await owner`select archived_at is not null as archived from cards where id = ${old}`
      expect(row!.archived).toBe(true)
      expect(await lastActivity(old)).toMatchObject({ kind: 'archived', actor_id: null, data: { automation: true } })
      // Nothing left to do.
      expect(await run(id)).toEqual([])
      expect((await owner`select last_run_at is not null as ran from board_automations where id = ${id}`)[0]!.ran).toBe(true)
      void fresh
    }
    finally {
      await remove(id)
    }
  })

  it('tag_stale tags open cards without recent activity', async () => {
    const stale = await newCard(todoId)
    const active = await newCard(todoId)
    const done = await newCard(doneId)
    await age(stale, 10)
    await age(done, 10)
    const id = await automate(editor.id, 'tag_stale', 5, { tagId })
    try {
      const tagged = await run(id)
      expect(tagged).toContain(stale)
      expect(tagged).not.toContain(active)
      expect(tagged).not.toContain(done)
      expect(await lastActivity(stale)).toMatchObject({ kind: 'tagged', actor_id: null, data: { tag: 'stale', automation: true } })
      expect(await run(id)).toEqual([])
    }
    finally {
      await remove(id)
    }
  })

  it('notify_stale logs stale and notifies assignees once per period', async () => {
    const stale = await newCard(todoId)
    await as(editor.id, sql => sql`insert into card_assignees (card_id, user_id, board_id) values (${stale}, ${editor.id}, ${boardId})`)
    await age(stale, 4)
    const id = await automate(editor.id, 'notify_stale', 3)
    try {
      expect(await run(id)).toContain(stale)
      const act = await lastActivity(stale)
      expect(act).toMatchObject({ kind: 'stale', actor_id: null, data: { days: 3, automation: true } })
      const notes = await owner`select n.user_id from notifications n join card_activity a on a.id = n.activity_id
        where n.card_id = ${stale} and a.kind = 'stale'`
      expect(notes.map(n => n.user_id)).toEqual([editor.id])
      // At most once per 3 days.
      expect(await run(id)).not.toContain(stale)
      // Until someone touches the card again, it is reported every 3 days.
      await age(stale, 3)
      expect(await run(id)).toContain(stale)
    }
    finally {
      await remove(id)
    }
  })

  it('tagging by one automation does not hide a card from notify_stale', async () => {
    const stale = await newCard(todoId)
    await age(stale, 10)
    const tag = await automate(editor.id, 'tag_stale', 5, { tagId })
    const notify = await automate(editor.id, 'notify_stale', 5)
    try {
      const rows = (await auth`select * from app.run_board_automations(${boardId})`).filter(r => r.card_id === stale)
      expect(rows.map(r => r.automation_id)).toEqual([tag, notify])
      // A person's activity resets it.
      await as(editor.id, sql => sql`update cards set title = 'Touched' where id = ${stale}`)
      await age(stale, 6)
      await as(editor.id, sql => sql`update cards set title = 'Touched again' where id = ${stale}`)
      expect(await run(notify)).not.toContain(stale)
    }
    finally {
      await remove(tag)
      await remove(notify)
    }
  })

  it('raise_priority raises cards due soon, never lowers', async () => {
    const soon = await newCard(todoId)
    const later = await newCard(todoId)
    const urgent = await newCard(todoId)
    const done = await newCard(doneId)
    // Marked complete: it has met its due date.
    const completed = await newCard(todoId)
    await as(editor.id, sql => sql`update cards set due_date = current_date - 1, completed_at = now() where id = ${completed}`)
    await as(editor.id, sql => sql`update cards set due_date = current_date + 1, priority = 'low' where id = ${soon}`)
    await as(editor.id, sql => sql`update cards set due_date = current_date + 10 where id = ${later}`)
    await as(editor.id, sql => sql`update cards set due_date = current_date, priority = 'urgent' where id = ${urgent}`)
    await as(editor.id, sql => sql`update cards set due_date = current_date where id = ${done}`)
    const id = await automate(editor.id, 'raise_priority', 2, { priority: 'high' })
    try {
      expect(await run(id)).toEqual([soon])
      expect((await owner`select priority from cards where id = ${soon}`)[0]!.priority).toBe('high')
      expect(await lastActivity(soon)).toMatchObject({ kind: 'priority', actor_id: null, data: { automation: true } })
      expect(await run(id)).toEqual([])
    }
    finally {
      await remove(id)
    }
  })

  it('skips inactive automations and archived boards', async () => {
    const card = await newCard(doneId)
    await age(card, 10)
    const id = await automate(editor.id, 'archive_done', 1)
    try {
      await as(editor.id, sql => sql`update board_automations set active = false where id = ${id}`)
      expect(await run(id)).toEqual([])
      await as(editor.id, sql => sql`update board_automations set active = true where id = ${id}`)
      await as(boardOwner.id, sql => sql`select app.set_board_archived(${boardId}, true)`)
      expect(await run(id)).toEqual([])
    }
    finally {
      await as(boardOwner.id, sql => sql`select app.set_board_archived(${boardId}, false)`)
      await remove(id)
    }
  })

  it('deleting the tag deletes its automation', async () => {
    const [{ id: tmp }] = await as(editor.id, sql => sql`insert into tags (board_id, name, color) values (${boardId}, 'tmp', '#00ff00') returning id`) as any
    const id = await automate(editor.id, 'tag_stale', 5, { tagId: tmp })
    await as(editor.id, sql => sql`delete from tags where id = ${tmp}`)
    expect((await owner`select id from board_automations where id = ${id}`).length).toBe(0)
  })

  it('a column limits an automation to the cards in it, last column included', async () => {
    const review = await newColumn('Review')
    const inReview = await newCard(review)
    const elsewhere = await newCard(todoId)
    const done = await newCard(doneId)
    for (const c of [inReview, elsewhere, done]) await age(c, 10)
    const tagReview = await automate(editor.id, 'tag_stale', 5, { tagId, columnId: review })
    const notifyDone = await automate(editor.id, 'notify_stale', 5, { columnId: doneId })
    try {
      // One run does both.
      const rows = await auth`select * from app.run_board_automations(${boardId})`
      const changed = (a: string) => rows.filter(r => r.automation_id === a).map(r => r.card_id)
      expect(changed(tagReview)).toEqual([inReview])
      // Without a column the last column is never stale; with it, it is.
      expect(changed(notifyDone)).toContain(done)
      expect(changed(notifyDone)).not.toContain(elsewhere)
      // The same kind once per column, and once without one.
      await rejectsWith(automate(editor.id, 'tag_stale', 3, { tagId, columnId: review }), '23505')
      const anyColumn = await automate(editor.id, 'tag_stale', 3, { tagId })
      await remove(anyColumn)
      // The column is fixed (column grant).
      await rejectsWith(as(editor.id, sql => sql`update board_automations set column_id = ${todoId} where id = ${tagReview}`), '42501')
    }
    finally {
      await remove(tagReview)
      await remove(notifyDone)
    }
  })

  it('archive_done with a column counts the days in that column', async () => {
    const parked = await newColumn('Parked')
    const old = await newCard(parked)
    const movedToday = await newCard(todoId)
    for (const c of [old, movedToday]) await age(c, 8)
    await as(editor.id, sql => sql`update cards set column_id = ${parked} where id = ${movedToday}`)
    const id = await automate(editor.id, 'archive_done', 7, { columnId: parked })
    try {
      expect(await run(id)).toEqual([old])
    }
    finally {
      await remove(id)
    }
  })

  it('move_card moves cards after `days` in the column, oldest first, running column rules', async () => {
    const waiting = await newColumn('Waiting')
    const target = await newColumn('Escalated')
    const [{ id: escalatedTag }] = await as(editor.id, sql => sql`insert into tags (board_id, name, color) values (${boardId}, 'escalated', '#0000ff') returning id`) as any
    await as(editor.id, sql => sql`insert into column_rules (column_id, board_id, kind, tag_id) values (${target}, ${boardId}, 'apply_tag', ${escalatedTag})`)
    await as(editor.id, sql => sql`insert into column_rules (column_id, board_id, kind) values (${target}, ${boardId}, 'assign_mover')`)
    const older = await newCard(waiting, 'older')
    const newer = await newCard(waiting, 'newer')
    const fresh = await newCard(waiting, 'fresh')
    const already = await newCard(target, 'already there')
    await age(older, 5)
    await age(newer, 4)
    const id = await automate(editor.id, 'move_card', 3, { columnId: waiting, targetColumnId: target })
    try {
      expect(await run(id)).toEqual([older, newer])
      const rows = await owner`select id from cards where column_id = ${target} order by position`
      expect(rows.map(r => r.id)).toEqual([already, older, newer])
      expect((await owner`select column_id from cards where id = ${fresh}`)[0]!.column_id).toBe(waiting)
      const moved = await owner`select data from card_activity where card_id = ${older} and kind = 'moved'`
      expect(moved[0]!.data).toMatchObject({ from: 'Waiting', to: 'Escalated', automation: true })
      // Column rules ran: the tag is applied, assign_mover assigns nobody.
      expect((await owner`select tag_id from card_tags where card_id = ${older}`).map(r => r.tag_id)).toContain(escalatedTag)
      expect((await owner`select user_id from card_assignees where card_id = ${older}`).length).toBe(0)
      // Just arrived in the target: a move back would wait again.
      expect(await run(id)).toEqual([])
    }
    finally {
      await remove(id)
    }
  })

  it('move_card needs two different columns; deleting either deletes it', async () => {
    const a = await newColumn('A')
    const b = await newColumn('B')
    await rejectsWith(automate(editor.id, 'move_card', 3, { columnId: a }), '23514')
    await rejectsWith(automate(editor.id, 'move_card', 3, { targetColumnId: b }), '23514')
    await rejectsWith(automate(editor.id, 'move_card', 3, { columnId: a, targetColumnId: a }), '23514')
    await rejectsWith(automate(editor.id, 'tag_stale', 3, { tagId, targetColumnId: b }), '23514')
    const id = await automate(editor.id, 'move_card', 3, { columnId: a, targetColumnId: b })
    // One move per column.
    await rejectsWith(automate(editor.id, 'move_card', 5, { columnId: a, targetColumnId: todoId }), '23505')
    await as(boardOwner.id, sql => sql`delete from columns where id = ${b}`)
    expect((await owner`select id from board_automations where id = ${id}`).length).toBe(0)
  })

  it('a column of another board is refused', async () => {
    const [{ id: other }] = await as(boardOwner.id, sql => sql`select id from app.create_board('Other')`) as any
    boards.push(other)
    const [{ id: otherCol }] = await as(boardOwner.id, sql => sql`insert into columns (board_id, title, position) values (${other}, 'X', 1) returning id`) as any
    await rejectsWith(automate(editor.id, 'archive_done', 3, { columnId: otherCol }), '23503')
  })

  it('a card limits an automation to that card, even when it skips automations', async () => {
    const col = await newColumn('Card scope')
    const mine = await newCard(col)
    const other = await newCard(col)
    await age(mine, 5)
    await age(other, 5)
    await as(editor.id, sql => sql`update cards set skip_automations = true where id = ${mine}`)
    const id = await automate(editor.id, 'tag_stale', 3, { tagId, cardId: mine })
    try {
      expect(await run(id)).toEqual([mine])
    }
    finally {
      await remove(id)
    }
  })

  it('board and column automations skip cards with skip_automations', async () => {
    const col = await newColumn('Skip')
    const skipped = await newCard(col)
    const normal = await newCard(col)
    await age(skipped, 5)
    await age(normal, 5)
    await as(editor.id, sql => sql`update cards set skip_automations = true where id = ${skipped}`)
    const board = await automate(editor.id, 'notify_stale', 3)
    const column = await automate(editor.id, 'tag_stale', 3, { tagId, columnId: col })
    try {
      const changed = await auth`select * from app.run_board_automations(${boardId})`
      const cards = changed.map(r => r.card_id)
      expect(cards).toContain(normal)
      expect(cards).not.toContain(skipped)
    }
    finally {
      await remove(board)
      await remove(column)
    }
  })

  it('a card\'s move_card counts the days in its current column and stops in the target', async () => {
    const col = await newColumn('Card move')
    const card = await newCard(col)
    await age(card, 3)
    const id = await automate(editor.id, 'move_card', 2, { cardId: card, targetColumnId: doneId })
    try {
      expect(await run(id)).toEqual([card])
      expect((await owner`select column_id from cards where id = ${card}`)[0]!.column_id).toBe(doneId)
      await age(card, 3)
      expect(await run(id)).toEqual([])
    }
    finally {
      await remove(id)
    }
    // move_card needs a column or a card.
    await rejectsWith(automate(editor.id, 'move_card', 2, { targetColumnId: doneId }), '23514')
  })

  it('a card with a column too: only while the card is in that column', async () => {
    const col = await newColumn('Card and column')
    const mine = await newCard(col)
    const other = await newCard(col)
    const elsewhere = await newCard(todoId)
    await age(mine, 5)
    await age(other, 5)
    await age(elsewhere, 5)
    const here = await automate(editor.id, 'tag_stale', 3, { tagId, cardId: mine, columnId: col })
    const there = await automate(editor.id, 'notify_stale', 3, { cardId: elsewhere, columnId: col })
    try {
      expect(await run(here)).toEqual([mine])
      expect(await run(there)).toEqual([])
    }
    finally {
      await remove(here)
      await remove(there)
    }
  })

  it('a card\'s move_card with a column cycles: back from Done each time, reopened', async () => {
    const cycle = await newColumn('Cycle')
    const card = await newCard(cycle)
    // Waits in its own column: the automation only counts days in Done.
    await age(card, 10)
    const id = await automate(editor.id, 'move_card', 5, { cardId: card, columnId: doneId, targetColumnId: cycle, reopen: true })
    try {
      expect(await run(id)).toEqual([])
      for (let round = 0; round < 2; round++) {
        await as(editor.id, sql => sql`update cards set column_id = ${doneId}, completed_at = now() where id = ${card}`)
        await age(card, 3)
        expect(await run(id)).toEqual([])
        await age(card, 3)
        expect(await run(id)).toEqual([card])
        const [row] = await owner`select column_id, completed_at from cards where id = ${card}`
        expect(row).toMatchObject({ column_id: cycle, completed_at: null })
        const kinds = (await owner`select kind, actor_id, data from card_activity where card_id = ${card} order by created_at desc limit 2`)
        expect(kinds.map(k => k.kind).sort()).toEqual(['moved', 'reopened'])
        expect(kinds.every(k => k.actor_id === null && k.data.automation === true)).toBe(true)
      }
    }
    finally {
      await remove(id)
    }
  })

  it('a move_card without reopen leaves a completed card complete; reopen is move_card only', async () => {
    const col = await newColumn('Keep complete')
    const card = await newCard(col)
    await as(editor.id, sql => sql`update cards set completed_at = now() where id = ${card}`)
    await age(card, 3)
    const id = await automate(editor.id, 'move_card', 2, { cardId: card, columnId: col, targetColumnId: todoId })
    try {
      expect(await run(id)).toEqual([card])
      expect((await owner`select completed_at from cards where id = ${card}`)[0]!.completed_at).not.toBeNull()
    }
    finally {
      await remove(id)
    }
    await rejectsWith(automate(editor.id, 'archive_done', 2, { cardId: card, reopen: true }), '23514')
  })

  it('deleting the card deletes its automations', async () => {
    const card = await newCard(todoId)
    const id = await automate(editor.id, 'notify_stale', 3, { cardId: card })
    await owner`delete from cards where id = ${card}`
    expect((await owner`select id from board_automations where id = ${id}`).length).toBe(0)
  })
})

describe('scheduled card actions', () => {
  type Action = { kind: string, runOn?: string, targetColumnId?: string, priority?: string, note?: string }
  const schedule = (userId: string, cardId: string, a: Action) =>
    as(userId, async sql => (await sql`insert into card_scheduled_actions (board_id, card_id, kind, run_on, target_column_id, priority, note, created_by)
      values (${boardId}, ${cardId}, ${a.kind}, ${a.runOn ?? sql`current_date`}, ${a.targetColumnId ?? null}, ${a.priority ?? null}, ${a.note ?? null}, ${userId})
      returning id`)[0]!.id as string)
  const runScheduled = async () => (await auth`select * from app.run_scheduled_card_actions(${boardId})`) as unknown as { action_id: string, card_id: string, kind: string }[]
  const exists = async (id: string) => (await owner`select 1 from card_scheduled_actions where id = ${id}`).length === 1

  it('editors schedule them, viewers read, outsiders see nothing', async () => {
    const card = await newCard(todoId)
    await rejectsWith(schedule(viewer.id, card, { kind: 'archive' }), '42501')
    const id = await schedule(editor.id, card, { kind: 'archive', runOn: '2099-01-01' })
    expect((await as(viewer.id, sql => sql`select id from card_scheduled_actions where id = ${id}`)).length).toBe(1)
    expect((await as(outsider.id, sql => sql`select id from card_scheduled_actions where id = ${id}`)).length).toBe(0)
    expect((await as(viewer.id, sql => sql`delete from card_scheduled_actions where id = ${id}`)).count).toBe(0)
    // Another creator, wrong fields, templates.
    await rejectsWith(as(editor.id, sql => sql`insert into card_scheduled_actions (board_id, card_id, kind, run_on, created_by)
      values (${boardId}, ${card}, 'archive', current_date, ${boardOwner.id})`), '42501')
    await rejectsWith(schedule(editor.id, card, { kind: 'move' }), '23514')
    await rejectsWith(schedule(editor.id, card, { kind: 'archive', priority: 'high' }), '23514')
    const template = await as(editor.id, async sql => (await sql`insert into cards (board_id, column_id, title, position, is_template, created_by)
      values (${boardId}, ${todoId}, 'T', 1, true, ${editor.id}) returning id`)[0]!.id as string)
    await rejectsWith(schedule(editor.id, template, { kind: 'archive' }), '42501')
    expect((await as(editor.id, sql => sql`delete from card_scheduled_actions where id = ${id}`)).count).toBe(1)
    await rejectsWith(as(editor.id, sql => sql`select * from app.run_scheduled_card_actions()`), '42501')
  })

  it('runs due actions once, as Automation, and leaves later ones', async () => {
    const col = await newColumn('Scheduled')
    const card = await newCard(col)
    await as(editor.id, sql => sql`update cards set skip_automations = true where id = ${card}`)
    const move = await schedule(editor.id, card, { kind: 'move', runOn: '2020-01-01', targetColumnId: doneId })
    const priority = await schedule(editor.id, card, { kind: 'priority', priority: 'urgent' })
    const later = await schedule(editor.id, card, { kind: 'archive', runOn: '2099-01-01' })
    const ran = await runScheduled()
    expect(ran.filter(r => r.card_id === card).map(r => r.action_id)).toEqual([move, priority])
    const [row] = await owner`select column_id, priority, archived_at from cards where id = ${card}`
    expect(row).toMatchObject({ column_id: doneId, priority: 'urgent', archived_at: null })
    expect(await lastActivity(card)).toMatchObject({ kind: 'priority', actor_id: null, data: { automation: true } })
    expect(await exists(move)).toBe(false)
    expect(await exists(later)).toBe(true)
    expect((await runScheduled()).filter(r => r.card_id === card)).toEqual([])
  })

  it('remind logs a reminder that notifies assignees', async () => {
    const card = await newCard(todoId)
    await as(editor.id, sql => sql`insert into card_assignees (card_id, user_id, board_id) values (${card}, ${boardOwner.id}, ${boardId})`)
    await schedule(editor.id, card, { kind: 'remind', note: 'Call back' })
    await runScheduled()
    expect(await lastActivity(card)).toMatchObject({ kind: 'reminder', actor_id: null, data: { note: 'Call back', automation: true } })
    const notes = await owner`select n.user_id from notifications n join card_activity a on a.id = n.activity_id
      where n.card_id = ${card} and a.kind = 'reminder'`
    expect(notes.map(n => n.user_id)).toContain(boardOwner.id)
  })

  it('trashed cards keep their actions until purged', async () => {
    const card = await newCard(todoId)
    const id = await schedule(editor.id, card, { kind: 'priority', priority: 'low' })
    await as(editor.id, sql => sql`select app.trash_card(${card})`)
    await runScheduled()
    expect(await exists(id)).toBe(true)
    await owner`delete from cards where id = ${card}`
    expect(await exists(id)).toBe(false)
  })
})

