import { z } from 'zod'
import type { AccessGroup } from '#shared/types/board'

const body = z.object({
  name: accessGroupName,
  access: memberAccessSchema,
  userIds: accessGroupUserIds.default([]),
})

/** Adds an access group (owners only, RLS); members must be non-owners on the board (else 403). */
export default defineUserHandler(async (event, tx): Promise<AccessGroup> => {
  const { id } = await paramsValidated(event, uuidParam)
  const input = await readValidated(event, body)
  const g = schema.boardAccessGroups
  const [row] = await tx.insert(g).values({ boardId: id, name: input.name, defaultAccess: input.access.defaultAccess }).returning({ id: g.id })
  await setAccessGroupEntries(tx, row!.id, id, input.access)
  await setAccessGroupMembers(tx, row!.id, id, input.userIds)
  return (await loadAccessGroup(tx, row!.id))!
})
