import type { BoardAccess, BoardRole, MemberAccess } from '#shared/types/board'

/** Roles that never edit cards (commenters still comment and log time). */
export function readOnlyRole(role: BoardRole | null | undefined): boolean {
  return role === 'viewer' || role === 'commenter'
}

const rank: Record<BoardAccess, number> = { none: 0, read: 1, edit: 2 }

/** Caps an access level by the role: viewers and commenters at most read. Mirrors app.user_access. */
function capped(access: BoardAccess, role: BoardRole | null | undefined): BoardAccess {
  if (!role) return 'none'
  const max: BoardAccess = readOnlyRole(role) ? 'read' : 'edit'
  return rank[access] <= rank[max] ? access : max
}

/** Column tags (column groups) with their member columns, as on BoardDetail.columnGroups. */
export type AccessColumnGroups = readonly { id: string, columnIds: readonly string[] }[] | null | undefined

/** The most generous entry among the given ids, or undefined when none has one. */
function mostGenerous(entries: Record<string, BoardAccess> | undefined, ids: Iterable<string>): BoardAccess | undefined {
  let best: BoardAccess | undefined
  for (const id of ids) {
    const a = entries?.[id]
    if (a && (!best || rank[a] > rank[best])) best = a
  }
  return best
}

/** Uncapped column access: own entry, else the most generous of its column tags, else the default. */
function columnLevel(limits: MemberAccess, columnId: string, groups: AccessColumnGroups): BoardAccess {
  return limits.columns[columnId]
    ?? mostGenerous(limits.columnGroups, (groups ?? []).filter(g => g.columnIds.includes(columnId)).map(g => g.id))
    ?? limits.defaultAccess
}

/** A column's access (cards without their own or a card tag entry follow it). Null limits = role only. Mirrors app.user_access. */
export function columnAccess(limits: MemberAccess | null | undefined, role: BoardRole | null | undefined, columnId: string, groups?: AccessColumnGroups): BoardAccess {
  if (!limits || role === 'owner') return capped('edit', role)
  return capped(columnLevel(limits, columnId, groups), role)
}

/**
 * A card's access: its own entry, else the most generous of its card tags, else
 * its column's entry, else the most generous of its column tags, else the
 * default. Mirrors app.user_access.
 */
export function cardAccess(limits: MemberAccess | null | undefined, role: BoardRole | null | undefined, card: { id: string, columnId: string, tagIds?: readonly string[] }, groups?: AccessColumnGroups): BoardAccess {
  if (!limits || role === 'owner') return capped('edit', role)
  return capped(limits.cards[card.id] ?? mostGenerous(limits.tags, card.tagIds ?? []) ?? columnLevel(limits, card.columnId, groups), role)
}
