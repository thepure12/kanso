import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { AccessGroup } from '#shared/types/board'

const body = z.object({
  name: accessGroupName.optional(),
  // Replaces the default and every entry; members follow.
  access: memberAccessSchema.optional(),
  // Replaces the member set; people taken out keep their current limits.
  userIds: accessGroupUserIds.optional(),
})

export default defineUserHandler(async (event, tx): Promise<AccessGroup> => {
  const { id } = await paramsValidated(event, uuidParam)
  const input = await readValidated(event, body)
  const g = schema.boardAccessGroups
  if (input.name === undefined && !input.access && !input.userIds) throw createError({ statusCode: 400, statusMessage: 'Nothing to update' })

  const rows = await tx.update(g).set({
    name: input.name ?? sql`name`,
    defaultAccess: input.access?.defaultAccess ?? sql`default_access`,
  }).where(eq(g.id, id)).returning({ boardId: g.boardId })
  const group = rows[0] ?? notFound('Access group not found or not allowed')
  if (input.access) await setAccessGroupEntries(tx, id, group.boardId, input.access)
  if (input.userIds) await setAccessGroupMembers(tx, id, group.boardId, input.userIds)
  return (await loadAccessGroup(tx, id)) ?? notFound('Access group not found')
})
