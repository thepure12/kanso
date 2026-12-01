import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { AccessGroup, BoardAccess, MemberAccess } from '#shared/types/board'

export const accessGroupName = z.string().trim().min(1).max(50)
export const accessGroupUserIds = z.array(z.uuid()).max(200).transform(ids => [...new Set(ids)])

/**
 * A board's access groups by name (RLS: owners only), each with its access and
 * the members whose limits point at it (0154_board_access_groups_rls.sql).
 */
export async function loadAccessGroups(tx: Tx, boardId: string): Promise<AccessGroup[]> {
  const { boardAccessGroups: g, boardAccessGroupEntries: e, boardMemberLimits: l } = schema
  const [groups, entries, members] = await Promise.all([
    tx.select({ id: g.id, name: g.name, defaultAccess: g.defaultAccess }).from(g)
      .where(eq(g.boardId, boardId)).orderBy(sql`lower(${g.name})`, asc(g.id)),
    tx.select({ groupId: e.groupId, columnId: e.columnId, cardId: e.cardId, tagId: e.tagId, columnGroupId: e.columnGroupId, access: e.access }).from(e).where(eq(e.boardId, boardId)),
    tx.select({ groupId: l.groupId, userId: l.userId }).from(l)
      .where(and(eq(l.boardId, boardId), sql`${l.groupId} is not null`)).orderBy(asc(l.createdAt), asc(l.userId)),
  ])
  const out = groups.map(r => ({
    id: r.id, name: r.name, userIds: [] as string[],
    access: { defaultAccess: r.defaultAccess, columns: {}, cards: {}, tags: {}, columnGroups: {} } as MemberAccess,
  }))
  const byId = new Map(out.map(x => [x.id, x]))
  for (const r of entries) {
    const a = byId.get(r.groupId)?.access
    if (!a) continue
    if (r.columnId) a.columns[r.columnId] = r.access as BoardAccess
    else if (r.cardId) a.cards[r.cardId] = r.access as BoardAccess
    else if (r.tagId) a.tags[r.tagId] = r.access as BoardAccess
    else if (r.columnGroupId) a.columnGroups[r.columnGroupId] = r.access as BoardAccess
  }
  for (const m of members) byId.get(m.groupId!)?.userIds.push(m.userId)
  return out
}

/** One group, or null when it is gone or not visible. */
export async function loadAccessGroup(tx: Tx, id: string): Promise<AccessGroup | null> {
  const [row] = await tx.select({ boardId: schema.boardAccessGroups.boardId }).from(schema.boardAccessGroups).where(eq(schema.boardAccessGroups.id, id))
  if (!row) return null
  return (await loadAccessGroups(tx, row.boardId)).find(g => g.id === id) ?? null
}

/** Replaces the group's column, card, card tag and column tag entries; triggers pass them on to its members. */
export async function setAccessGroupEntries(tx: Tx, groupId: string, boardId: string, access: MemberAccess) {
  const e = schema.boardAccessGroupEntries
  await tx.delete(e).where(eq(e.groupId, groupId))
  const rows = [
    ...Object.entries(access.columns).map(([columnId, v]) => ({ groupId, boardId, columnId, access: v })),
    ...Object.entries(access.cards).map(([cardId, v]) => ({ groupId, boardId, cardId, access: v })),
    ...Object.entries(access.tags).map(([tagId, v]) => ({ groupId, boardId, tagId, access: v })),
    ...Object.entries(access.columnGroups).map(([columnGroupId, v]) => ({ groupId, boardId, columnGroupId, access: v })),
  ]
  if (rows.length) await tx.insert(e).values(rows)
}

/**
 * Makes userIds the group's members. Joining replaces a member's limits with the
 * group's (RLS: non-owners only, else 42501); people taken out keep their current
 * limits as their own.
 */
export async function setAccessGroupMembers(tx: Tx, groupId: string, boardId: string, userIds: string[]) {
  const l = schema.boardMemberLimits
  const current = await tx.select({ userId: l.userId }).from(l).where(and(eq(l.boardId, boardId), eq(l.groupId, groupId)))
  const have = new Set(current.map(r => r.userId))
  const want = new Set(userIds)
  const removed = [...have].filter(id => !want.has(id))
  const added = userIds.filter(id => !have.has(id))
  if (removed.length) await tx.update(l).set({ groupId: null }).where(and(eq(l.boardId, boardId), inArray(l.userId, removed)))
  if (added.length) {
    await tx.insert(l).values(added.map(userId => ({ boardId, userId, groupId })))
      .onConflictDoUpdate({ target: [l.boardId, l.userId], set: { groupId } })
  }
}
