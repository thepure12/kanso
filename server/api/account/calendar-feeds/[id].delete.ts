import { eq } from 'drizzle-orm'

/** Revokes one of the user's calendar feeds: deletes it, so its URL stops working (calendar_feeds_delete: own rows only). */
export default defineUserHandler(async (event, tx) => {
  const { id } = await paramsValidated(event, uuidParam)
  const f = schema.calendarFeeds
  const [row] = await tx.delete(f).where(eq(f.id, id)).returning({ id: f.id })
  if (!row) notFound('Calendar feed not found')
  return { ok: true }
})
