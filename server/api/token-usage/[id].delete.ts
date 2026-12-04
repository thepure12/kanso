import { eq } from 'drizzle-orm'

export default defineUserHandler(async (event, tx) => {
  const { id } = await paramsValidated(event, uuidParam)
  const { cardTokenUsage: tu } = schema
  // RLS: the bot that logged it or a board owner.
  const rows = await tx.delete(tu).where(eq(tu.id, id)).returning({ id: tu.id })
  if (!rows.length) notFound('Token usage not found or not allowed')
  return { ok: true }
})
