// Per-member access by column tag (0159_member_column_group_access_rls.sql):
// a column without its own entry follows the most generous entry among its
// column groups ("column tags"), else the default. Card entries and card tags
// still win over the column.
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
let boardOwner: User, editor: User, viewer: User
let boardId: string
// Columns: work (groups Dev+Ops), review (Ops), done (Done), own (Dev, own entry read), lone (no group)
let work: string, review: string, done: string, own: string, lone: string
// Groups: dev edit, ops read, hidden none
let dev: string, ops: string, hidden: string
let secretTag: string

const card = (col: string, title: string, tags: string[] = []) =>
  as(boardOwner.id, async (sql) => {
    const [{ id }] = await sql`insert into cards (board_id, column_id, title, position, created_by)
      values (${boardId}, ${col}, ${title}, 1, ${boardOwner.id}) returning id` as any
    for (const t of tags) await sql`insert into card_tags (card_id, tag_id, board_id) values (${id}, ${t}, ${boardId})`
    return id as string
  })

const access = (userId: string, cardId: string) =>
  owner`select app.user_card_access(${userId}, ${cardId}) as a`.then(r => r[0]!.a as string)

beforeAll(async () => {
  ;[boardOwner, editor, viewer] = await Promise.all(['owner', 'editor', 'viewer'].map(createUser)) as User[]
  await as(boardOwner.id, async (sql) => {
    ;[{ id: boardId }] = await sql`select id from app.create_board('Column tag access board')` as any
    const col = async (title: string, position: number) =>
      (await sql`insert into columns (board_id, title, position) values (${boardId}, ${title}, ${position}) returning id`)[0]!.id as string
    work = await col('Work', 1)
    review = await col('Review', 2)
    done = await col('Done', 3)
    own = await col('Own', 4)
    lone = await col('Lone', 5)
    const group = async (name: string, columns: string[], position: number) => {
      const id = (await sql`insert into column_groups (board_id, name, position) values (${boardId}, ${name}, ${position}) returning id`)[0]!.id as string
      for (const c of columns) await sql`insert into column_group_members (group_id, column_id, board_id) values (${id}, ${c}, ${boardId})`
      return id
    }
    dev = await group('Dev', [work, own], 1)
    ops = await group('Ops', [work, review], 2)
    hidden = await group('Hidden', [done], 3)
    secretTag = (await sql`insert into tags (board_id, name, color) values (${boardId}, 'Secret', '#888888') returning id`)[0]!.id as string
    await sql`select app.add_board_member(${boardId}, ${editor.email}, 'editor')`
    await sql`select app.add_board_member(${boardId}, ${viewer.email}, 'viewer')`
    for (const u of [editor, viewer]) {
      await sql`insert into board_member_limits (board_id, user_id, default_access) values (${boardId}, ${u.id}, 'read')`
      await sql`insert into board_member_access (board_id, user_id, column_group_id, access) values
        (${boardId}, ${u.id}, ${dev}, 'edit'), (${boardId}, ${u.id}, ${ops}, 'read'), (${boardId}, ${u.id}, ${hidden}, 'none')`
      await sql`insert into board_member_access (board_id, user_id, column_id, access) values (${boardId}, ${u.id}, ${own}, 'read')`
      await sql`insert into board_member_access (board_id, user_id, tag_id, access) values (${boardId}, ${u.id}, ${secretTag}, 'none')`
    }
  })
})

afterAll(async () => {
  await owner`delete from boards where id = ${boardId}`
  await owner`delete from users where id = any(${[boardOwner, editor, viewer].map(u => u.id)})`
  await Promise.all([app.end(), auth.end(), owner.end()])
})

describe('member access by column tag', () => {
  it('puts column tags between the column entry and the default, the most generous winning', async () => {
    const inWork = await card(work, 'work')
    const inReview = await card(review, 'review')
    const inDone = await card(done, 'done')
    const inOwn = await card(own, 'own')
    const inLone = await card(lone, 'lone')
    const secretWork = await card(work, 'secret work', [secretTag])

    expect(await access(editor.id, inWork)).toBe('edit')
    expect(await access(editor.id, inReview)).toBe('read')
    expect(await access(editor.id, inDone)).toBe('none')
    expect(await access(editor.id, inOwn)).toBe('read')
    expect(await access(editor.id, inLone)).toBe('read')
    expect(await access(editor.id, secretWork)).toBe('none')
    expect(await access(viewer.id, inWork)).toBe('read')

    const visible = await as(editor.id, sql => sql`select id from cards where board_id = ${boardId}`)
    expect(visible.map(r => r.id).sort()).toEqual([inWork, inReview, inOwn, inLone].sort())
    const cols = await as(editor.id, sql => sql`select id from columns where board_id = ${boardId}`)
    expect(cols.map(r => r.id).sort()).toEqual([work, review, own, lone].sort())

    expect((await as(editor.id, sql => sql`update cards set title = 'x' where id = ${inWork}`)).count).toBe(1)
    expect((await as(editor.id, sql => sql`update cards set title = 'x' where id = ${inReview}`)).count).toBe(0)
  })

  it('lets new cards and moves follow the column tag', async () => {
    await as(editor.id, sql => sql`insert into cards (board_id, column_id, title, position, created_by)
      values (${boardId}, ${work}, 'New', 9, ${editor.id})`)
    await rejectsWith(as(editor.id, sql => sql`insert into cards (board_id, column_id, title, position, created_by)
      values (${boardId}, ${review}, 'New', 9, ${editor.id})`), '42501')
    const c = await card(work, 'move me')
    await rejectsWith(as(editor.id, sql => sql`update cards set column_id = ${review} where id = ${c}`), '42501')
  })

  it('follows column tag membership changes', async () => {
    const c = await card(lone, 'joins dev')
    expect(await access(editor.id, c)).toBe('read')
    await owner`insert into column_group_members (group_id, column_id, board_id) values (${dev}, ${lone}, ${boardId})`
    expect(await access(editor.id, c)).toBe('edit')
    await owner`delete from column_group_members where group_id = ${dev} and column_id = ${lone}`
  })

  it('deletes the entries with the column tag', async () => {
    const [{ id: gone }] = await owner`insert into column_groups (board_id, name, position) values (${boardId}, 'Gone', 9) returning id` as any
    await owner`insert into board_member_access (board_id, user_id, column_group_id, access) values (${boardId}, ${editor.id}, ${gone}, 'edit')`
    await owner`delete from column_groups where id = ${gone}`
    expect(await owner`select 1 from board_member_access where column_group_id = ${gone}`).toHaveLength(0)
  })
})
