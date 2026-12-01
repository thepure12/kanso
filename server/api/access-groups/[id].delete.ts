import { eq } from 'drizzle-orm'

/** Deletes an access group; its members keep their current limits as their own. */
export default defineUserHandler(async (event, tx) => {
  const { id } = await paramsValidated(event, uuidParam)
  const g = schema.boardAccessGroups
  const rows = await tx.delete(g).where(eq(g.id, id)).returning({ id: g.id })
  if (!rows.length) notFound('Access group not found or not allowed')
  return { ok: true }
})
