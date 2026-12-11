import { and, eq } from 'drizzle-orm'

/** Stops watching the column. Idempotent. */
export default defineUserHandler(async (event, tx, userId) => {
  const { id } = await paramsValidated(event, uuidParam)
  const { columnWatchers: cw } = schema
  await tx.delete(cw).where(and(eq(cw.columnId, id), eq(cw.userId, userId)))
  return { watching: false }
})
