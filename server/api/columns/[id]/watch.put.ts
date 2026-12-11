import { eq } from 'drizzle-orm'

/**
 * Watches the column as the current user: they are notified when a card is
 * created in it or moved into it. Idempotent.
 */
export default defineUserHandler(async (event, tx, userId) => {
  const { id } = await paramsValidated(event, uuidParam)
  const [column] = await tx.select({ boardId: schema.columns.boardId }).from(schema.columns).where(eq(schema.columns.id, id))
  if (!column) notFound('Column not found')
  // RLS: anyone who can see the column, for themselves only.
  await tx.insert(schema.columnWatchers).values({ columnId: id, boardId: column.boardId, userId }).onConflictDoNothing()
  return { watching: true }
})
