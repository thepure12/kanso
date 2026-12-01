// Access groups (0154_board_access_groups_rls.sql): owners give several members the
// same limits through a group. A member's limits row points at the group and
// triggers copy the group's default access and entries into it; group changes
// reach every member; leaving or deleting a group keeps the limits.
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

async function createUser(name: string) {
  const [u] = await auth`insert into users (email, name, email_verified_at) values (${`${name}-${randomUUID()}@test.local`}, ${name}, now()) returning id, email`
  return u as { id: string, email: string }
}

type User = { id: string, email: string }
let boardOwner: User, alice: User, bob: User, coOwner: User
let boardId: string, groupId: string
let openCol: string, roCol: string, hiddenCol: string
let openCard: string, roCard: string, hiddenCard: string

const card = (col: string, title: string) =>
  as(boardOwner.id, async sql => (await sql`insert into cards (board_id, column_id, title, position, created_by)
    values (${boardId}, ${col}, ${title}, 1, ${boardOwner.id}) returning id`)[0]!.id as string)

const visibleCards = (userId: string) =>
  as(userId, async sql => (await sql`select id from cards where board_id = ${boardId}`).map(r => r.id as string).sort())

const limitsOf = async (userId: string) => {
  const [l] = await owner`select default_access, group_id from board_member_limits where board_id = ${boardId} and user_id = ${userId}`
  const entries = await owner`select column_id, card_id, access from board_member_access where board_id = ${boardId} and user_id = ${userId} order by access, column_id, card_id`
  return { limits: l ?? null, entries: entries.map(e => ({ ...e })) }
}

beforeAll(async () => {
  ;[boardOwner, alice, bob, coOwner] = await Promise.all(['owner', 'alice', 'bob', 'coowner'].map(createUser)) as User[]
  await as(boardOwner.id, async (sql) => {
    ;[{ id: boardId }] = await sql`select id from app.create_board('Access groups board')` as any
    ;[{ id: openCol }] = await sql`insert into columns (board_id, title, position) values (${boardId}, 'Open', 1) returning id` as any
    ;[{ id: roCol }] = await sql`insert into columns (board_id, title, position) values (${boardId}, 'Read', 2) returning id` as any
    ;[{ id: hiddenCol }] = await sql`insert into columns (board_id, title, position) values (${boardId}, 'Hidden', 3) returning id` as any
    await sql`select app.add_board_member(${boardId}, ${alice.email}, 'editor')`
    await sql`select app.add_board_member(${boardId}, ${bob.email}, 'viewer')`
    await sql`select app.add_board_member(${boardId}, ${coOwner.email}, 'owner')`
  })
  openCard = await card(openCol, 'Open card')
  roCard = await card(roCol, 'Read card')
  hiddenCard = await card(hiddenCol, 'Hidden card')
})

afterAll(async () => {
  await owner`delete from boards where id = ${boardId}`
  await owner`delete from users where id = any(${[boardOwner, alice, bob, coOwner].map(u => u.id)})`
  await Promise.all([app.end(), auth.end(), owner.end()])
})

describe('board access groups', () => {
  it('gives members the group limits', async () => {
    await as(boardOwner.id, async (sql) => {
      ;[{ id: groupId }] = await sql`insert into board_access_groups (board_id, name, default_access) values (${boardId}, 'Clients', 'none') returning id` as any
      await sql`insert into board_access_group_entries (group_id, board_id, column_id, access) values
        (${groupId}, ${boardId}, ${openCol}, 'edit'), (${groupId}, ${boardId}, ${roCol}, 'read')`
      await sql`insert into board_member_limits (board_id, user_id, group_id) values (${boardId}, ${alice.id}, ${groupId}), (${boardId}, ${bob.id}, ${groupId})`
    })
    expect(await visibleCards(alice.id)).toEqual([openCard, roCard].sort())
    expect(await visibleCards(bob.id)).toEqual([openCard, roCard].sort())
    expect((await limitsOf(alice.id)).entries).toHaveLength(2)
    // Editors in the group edit the open column only; viewers stay read-only.
    const edited = await as(alice.id, sql => sql`update cards set title = 'x' where id in ${app([openCard, roCard])} returning id`)
    expect(edited.map(r => r.id)).toEqual([openCard])
    const viewerEdit = await as(bob.id, sql => sql`update cards set title = 'y' where id = ${openCard} returning id`)
    expect(viewerEdit).toHaveLength(0)
  })

  it('passes group changes on to its members', async () => {
    await as(boardOwner.id, async (sql) => {
      await sql`update board_access_groups set default_access = 'read' where id = ${groupId}`
    })
    expect(await visibleCards(alice.id)).toEqual([openCard, roCard, hiddenCard].sort())
    await as(boardOwner.id, async (sql) => {
      await sql`update board_access_groups set default_access = 'none' where id = ${groupId}`
      await sql`delete from board_access_group_entries where group_id = ${groupId} and column_id = ${roCol}`
      await sql`insert into board_access_group_entries (group_id, board_id, card_id, access) values (${groupId}, ${boardId}, ${hiddenCard}, 'read')`
    })
    expect(await visibleCards(alice.id)).toEqual([openCard, hiddenCard].sort())
    expect(await visibleCards(bob.id)).toEqual([openCard, hiddenCard].sort())
    expect((await limitsOf(bob.id)).limits).toMatchObject({ default_access: 'none', group_id: groupId })
  })

  it('refuses direct changes to a grouped member\'s entries', async () => {
    await expect(as(boardOwner.id, sql => sql`insert into board_member_access (board_id, user_id, column_id, access)
      values (${boardId}, ${alice.id}, ${roCol}, 'edit')`)).rejects.toMatchObject({ code: '42501' })
    await expect(as(boardOwner.id, sql => sql`delete from board_member_access where board_id = ${boardId} and user_id = ${alice.id}`))
      .rejects.toMatchObject({ code: '42501' })
    // The default follows the group whatever is written.
    await as(boardOwner.id, sql => sql`update board_member_limits set default_access = 'edit' where board_id = ${boardId} and user_id = ${alice.id}`)
    expect((await limitsOf(alice.id)).limits).toMatchObject({ default_access: 'none' })
  })

  it('lets only owners manage groups, never on owners', async () => {
    expect(await as(alice.id, sql => sql`select id from board_access_groups where board_id = ${boardId}`)).toHaveLength(0)
    expect(await as(alice.id, sql => sql`select id from board_access_group_entries where board_id = ${boardId}`)).toHaveLength(0)
    await expect(as(alice.id, sql => sql`insert into board_access_groups (board_id, name) values (${boardId}, 'Mine')`))
      .rejects.toMatchObject({ code: '42501' })
    const changed = await as(alice.id, sql => sql`update board_access_groups set default_access = 'edit' where id = ${groupId} returning id`)
    expect(changed).toHaveLength(0)
    await expect(as(boardOwner.id, sql => sql`insert into board_member_limits (board_id, user_id, group_id) values (${boardId}, ${coOwner.id}, ${groupId})`))
      .rejects.toMatchObject({ code: '42501' })
    // A group of another board does not fit (composite FK).
    const other = await as(boardOwner.id, async sql => (await sql`select id from app.create_board('Other')`)[0]!.id as string)
    try {
      const [{ id: otherGroup }] = await as(boardOwner.id, sql => sql`insert into board_access_groups (board_id, name) values (${other}, 'Elsewhere') returning id`) as any
      await expect(as(boardOwner.id, sql => sql`update board_member_limits set group_id = ${otherGroup} where board_id = ${boardId} and user_id = ${alice.id}`))
        .rejects.toMatchObject({ code: '23503' })
    }
    finally { await owner`delete from boards where id = ${other}` }
  })

  it('setting own limits takes a member out of the group', async () => {
    await as(boardOwner.id, async (sql) => {
      await sql`update board_member_limits set group_id = null, default_access = 'read' where board_id = ${boardId} and user_id = ${bob.id}`
      await sql`delete from board_member_access where board_id = ${boardId} and user_id = ${bob.id}`
    })
    expect(await visibleCards(bob.id)).toEqual([openCard, roCard, hiddenCard].sort())
    // Group changes no longer reach Bob.
    await as(boardOwner.id, sql => sql`update board_access_groups set default_access = 'read' where id = ${groupId}`)
    await as(boardOwner.id, sql => sql`update board_access_groups set default_access = 'none' where id = ${groupId}`)
    expect((await limitsOf(bob.id)).limits).toMatchObject({ default_access: 'read', group_id: null })
    // Joining again replaces his entries with the group's.
    await as(boardOwner.id, sql => sql`update board_member_limits set group_id = ${groupId} where board_id = ${boardId} and user_id = ${bob.id}`)
    expect(await visibleCards(bob.id)).toEqual([openCard, hiddenCard].sort())
  })

  it('keeps the limits when a column goes or the group is deleted', async () => {
    const col = await as(boardOwner.id, async sql => (await sql`insert into columns (board_id, title, position) values (${boardId}, 'Temp', 4) returning id`)[0]!.id as string)
    await as(boardOwner.id, sql => sql`insert into board_access_group_entries (group_id, board_id, column_id, access) values (${groupId}, ${boardId}, ${col}, 'edit')`)
    expect((await limitsOf(alice.id)).entries).toHaveLength(3)
    await as(boardOwner.id, sql => sql`delete from columns where id = ${col}`)
    expect((await limitsOf(alice.id)).entries).toHaveLength(2)

    const before = await limitsOf(alice.id)
    await as(boardOwner.id, sql => sql`delete from board_access_groups where id = ${groupId}`)
    const after = await limitsOf(alice.id)
    expect(after.limits).toMatchObject({ default_access: 'none', group_id: null })
    expect(after.entries).toEqual(before.entries)
    expect(await visibleCards(alice.id)).toEqual([openCard, hiddenCard].sort())
  })

  it('passes card tag and column tag entries on to its members', async () => {
    const [tagId, columnGroupId, g] = await as(boardOwner.id, async (sql) => {
      const [{ id: tag }] = await sql`insert into tags (board_id, name, color) values (${boardId}, 'Client', '#3b82f6') returning id` as any
      await sql`insert into card_tags (card_id, tag_id, board_id) values (${hiddenCard}, ${tag}, ${boardId})`
      const [{ id: cg }] = await sql`insert into column_groups (board_id, name, position) values (${boardId}, 'Read side', 1) returning id` as any
      await sql`insert into column_group_members (group_id, column_id, board_id) values (${cg}, ${roCol}, ${boardId})`
      const [{ id: grp }] = await sql`insert into board_access_groups (board_id, name, default_access) values (${boardId}, 'Tagged', 'none') returning id` as any
      await sql`insert into board_access_group_entries (group_id, board_id, tag_id, access) values (${grp}, ${boardId}, ${tag}, 'edit')`
      await sql`insert into board_access_group_entries (group_id, board_id, column_group_id, access) values (${grp}, ${boardId}, ${cg}, 'read')`
      await sql`update board_member_limits set group_id = ${grp} where board_id = ${boardId} and user_id = ${alice.id}`
      return [tag, cg, grp] as string[]
    })
    const entries = await owner`select tag_id, column_group_id, access from board_member_access where board_id = ${boardId} and user_id = ${alice.id} order by access`
    expect(entries.map(e => ({ ...e }))).toEqual([
      { tag_id: null, column_group_id: columnGroupId, access: 'read' },
      { tag_id: tagId, column_group_id: null, access: 'edit' },
    ])
    expect(await visibleCards(alice.id)).toEqual([roCard, hiddenCard].sort())
    const edited = await as(alice.id, sql => sql`update cards set title = 'z' where id in ${app([roCard, hiddenCard])} returning id`)
    expect(edited.map(r => r.id)).toEqual([hiddenCard])
    // Group syncs keep them; deleting the tag drops both entries.
    await as(boardOwner.id, sql => sql`insert into board_access_group_entries (group_id, board_id, column_id, access) values (${g}, ${boardId}, ${openCol}, 'read')`)
    expect((await limitsOf(alice.id)).entries).toHaveLength(3)
    await as(boardOwner.id, sql => sql`delete from tags where id = ${tagId}`)
    expect(await owner`select 1 from board_access_group_entries where group_id = ${g} and tag_id is not null`).toHaveLength(0)
    expect(await visibleCards(alice.id)).toEqual([openCard, roCard].sort())
    await as(boardOwner.id, sql => sql`delete from board_access_groups where id = ${g}`)
  })

  it('lifting the limits of a grouped member works', async () => {
    const [{ id: g }] = await as(boardOwner.id, sql => sql`insert into board_access_groups (board_id, name) values (${boardId}, 'Again') returning id`) as any
    await as(boardOwner.id, sql => sql`update board_member_limits set group_id = ${g} where board_id = ${boardId} and user_id = ${alice.id}`)
    await as(boardOwner.id, sql => sql`delete from board_member_limits where board_id = ${boardId} and user_id = ${alice.id}`)
    expect((await limitsOf(alice.id)).entries).toHaveLength(0)
    expect(await visibleCards(alice.id)).toHaveLength(3)
  })
})
