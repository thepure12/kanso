// Per-member access by card tag (0157_member_tag_access_rls.sql): a card's
// access is its card entry, else the most generous of its card tags' entries,
// else its column's, else the default. Limited people cannot remove the card
// tag that gives them edit access, nor add tags whose entry for them is not edit.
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
let boardId: string, colA: string, colB: string
// client, partner: edit, peek: read, secret: none, free: no entry
let client: string, partner: string, peek: string, secret: string, free: string

const card = (col: string, title: string, tags: string[] = []) =>
  as(boardOwner.id, async (sql) => {
    const [{ id }] = await sql`insert into cards (board_id, column_id, title, position, created_by)
      values (${boardId}, ${col}, ${title}, 1, ${boardOwner.id}) returning id` as any
    for (const t of tags) await sql`insert into card_tags (card_id, tag_id, board_id) values (${id}, ${t}, ${boardId})`
    return id as string
  })

const visible = (userId: string) =>
  as(userId, async sql => (await sql`select id from cards where board_id = ${boardId}`).map(r => r.id as string))

const access = (userId: string, cardId: string) =>
  owner`select app.user_card_access(${userId}, ${cardId}) as a`.then(r => r[0]!.a as string)

beforeAll(async () => {
  ;[boardOwner, editor, viewer] = await Promise.all(['owner', 'editor', 'viewer'].map(createUser)) as User[]
  await as(boardOwner.id, async (sql) => {
    ;[{ id: boardId }] = await sql`select id from app.create_board('Tag access board')` as any
    ;[{ id: colA }] = await sql`insert into columns (board_id, title, position) values (${boardId}, 'A', 1) returning id` as any
    ;[{ id: colB }] = await sql`insert into columns (board_id, title, position) values (${boardId}, 'B', 2) returning id` as any
    const tag = async (name: string) =>
      (await sql`insert into tags (board_id, name, color) values (${boardId}, ${name}, '#888888') returning id`)[0]!.id as string
    client = await tag('Client')
    partner = await tag('Partner')
    peek = await tag('Peek')
    secret = await tag('Secret')
    free = await tag('Free')
    await sql`select app.add_board_member(${boardId}, ${editor.email}, 'editor')`
    await sql`select app.add_board_member(${boardId}, ${viewer.email}, 'viewer')`
    for (const u of [editor, viewer]) {
      await sql`insert into board_member_limits (board_id, user_id) values (${boardId}, ${u.id})`
      await sql`insert into board_member_access (board_id, user_id, column_id, access) values (${boardId}, ${u.id}, ${colA}, 'read')`
      await sql`insert into board_member_access (board_id, user_id, tag_id, access) values
        (${boardId}, ${u.id}, ${client}, 'edit'), (${boardId}, ${u.id}, ${partner}, 'edit'), (${boardId}, ${u.id}, ${peek}, 'read'), (${boardId}, ${u.id}, ${secret}, 'none')`
    }
  })
})

afterAll(async () => {
  await owner`delete from boards where id = ${boardId}`
  await owner`delete from users where id = any(${[boardOwner, editor, viewer].map(u => u.id)})`
  await Promise.all([app.end(), auth.end(), owner.end()])
})

describe('member access by card tag', () => {
  it('puts tags between the card entry and the column, the most generous tag winning', async () => {
    const plainA = await card(colA, 'plain A')
    const plainB = await card(colB, 'plain B')
    const clientB = await card(colB, 'client B', [client])
    const secretA = await card(colA, 'secret A', [secret])
    const both = await card(colA, 'peek and client', [peek, client])
    const peekB = await card(colB, 'peek B', [peek])
    const freeB = await card(colB, 'free B', [free])

    expect(await access(editor.id, plainA)).toBe('read')
    expect(await access(editor.id, plainB)).toBe('none')
    expect(await access(editor.id, clientB)).toBe('edit')
    expect(await access(editor.id, secretA)).toBe('none')
    expect(await access(editor.id, both)).toBe('edit')
    expect(await access(editor.id, peekB)).toBe('read')
    expect(await access(editor.id, freeB)).toBe('none')
    // Viewers stay capped at read.
    expect(await access(viewer.id, clientB)).toBe('read')

    expect((await visible(editor.id)).sort()).toEqual([plainA, clientB, both, peekB].sort())
    // The column of a visible card shows.
    const cols = await as(editor.id, sql => sql`select id from columns where board_id = ${boardId}`)
    expect(cols.map(r => r.id).sort()).toEqual([colA, colB].sort())

    expect((await as(editor.id, sql => sql`update cards set title = 'x' where id = ${clientB}`)).count).toBe(1)
    expect((await as(editor.id, sql => sql`update cards set title = 'x' where id = ${peekB}`)).count).toBe(0)
    expect((await as(editor.id, sql => sql`update cards set title = 'x' where id = ${plainA}`)).count).toBe(0)

    // A card entry still wins over its tags.
    await owner`insert into board_member_access (board_id, user_id, card_id, access) values (${boardId}, ${editor.id}, ${secretA}, 'read')`
    expect(await access(editor.id, secretA)).toBe('read')
  })

  it('hides the children of cards hidden by a tag', async () => {
    const hidden = await card(colA, 'hidden by tag', [secret])
    await as(boardOwner.id, sql => sql`insert into card_comments (card_id, board_id, author_id, body) values (${hidden}, ${boardId}, ${boardOwner.id}, 'psst')`)
    expect(await as(editor.id, sql => sql`select id from card_comments where card_id = ${hidden}`)).toHaveLength(0)
    expect(await as(editor.id, sql => sql`select tag_id from card_tags where card_id = ${hidden}`)).toHaveLength(0)
  })

  it('refuses removing the tag that gives edit access, unless another one does', async () => {
    const c = await card(colB, 'only via client', [client])
    await rejectsWith(as(editor.id, sql => sql`delete from card_tags where card_id = ${c} and tag_id = ${client}`), '42501')
    // A tag without an entry gives nothing; another edit tag does (a swap).
    await as(editor.id, async (sql) => {
      await sql`insert into card_tags (card_id, tag_id, board_id) values (${c}, ${free}, ${boardId})`
      await rejectsWith(sql.savepoint(s => s`delete from card_tags where card_id = ${c} and tag_id = ${client}`), '42501')
      await sql`insert into card_tags (card_id, tag_id, board_id) values (${c}, ${partner}, ${boardId})`
      expect((await sql`delete from card_tags where card_id = ${c} and tag_id = ${client}`).count).toBe(1)
    })
    // Edit through a card entry: removing the tag is fine.
    const e = await card(colB, 'card entry', [client])
    await owner`insert into board_member_access (board_id, user_id, card_id, access) values (${boardId}, ${editor.id}, ${e}, 'edit')`
    expect((await as(editor.id, sql => sql`delete from card_tags where card_id = ${e} and tag_id = ${client}`)).count).toBe(1)
    // Owners and unlimited people are never checked.
    const d = await card(colB, 'owner removes', [client])
    expect((await as(boardOwner.id, sql => sql`delete from card_tags where card_id = ${d} and tag_id = ${client}`)).count).toBe(1)
  })

  it('adds only tags without an entry or with edit', async () => {
    const c = await card(colB, 'adding tags', [client])
    const add = (tag: string) => as(editor.id, sql => sql`insert into card_tags (card_id, tag_id, board_id) values (${c}, ${tag}, ${boardId})`)
    await add(free)
    await rejectsWith(add(peek), '42501')
    await rejectsWith(add(secret), '42501')
    // Re-adding a tag the card already has (on conflict do nothing) is fine.
    await as(boardOwner.id, sql => sql`insert into card_tags (card_id, tag_id, board_id) values (${c}, ${peek}, ${boardId})`)
    await as(editor.id, sql => sql`insert into card_tags (card_id, tag_id, board_id) values (${c}, ${peek}, ${boardId}) on conflict do nothing`)
    // Owners may add any tag.
    const d = await card(colB, 'owner adds')
    await as(boardOwner.id, sql => sql`insert into card_tags (card_id, tag_id, board_id) values (${d}, ${secret}, ${boardId})`)
  })

  it('keeps new cards and moves to the column rules', async () => {
    // Column B has no entry (default none): no new cards there, even with an edit tag later.
    await rejectsWith(as(editor.id, sql => sql`insert into cards (board_id, column_id, title, position, created_by)
      values (${boardId}, ${colB}, 'New', 9, ${editor.id})`), '42501')
    const c = await card(colB, 'move me', [client])
    await rejectsWith(as(editor.id, sql => sql`update cards set column_id = ${colA} where id = ${c}`), '42501')
  })

  it('deletes the entries with the tag', async () => {
    const [{ id: gone }] = await owner`insert into tags (board_id, name, color) values (${boardId}, 'Gone', '#000000') returning id` as any
    await owner`insert into board_member_access (board_id, user_id, tag_id, access) values (${boardId}, ${editor.id}, ${gone}, 'edit')`
    await owner`delete from tags where id = ${gone}`
    expect(await owner`select 1 from board_member_access where tag_id = ${gone}`).toHaveLength(0)
  })
})
