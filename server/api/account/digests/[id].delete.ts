import { eq } from 'drizzle-orm'

/** Deletes an email digest. */
export default defineUserHandler(async (event, tx) => {
  const { id } = await paramsValidated(event, uuidParam)
  const { userDigests: d } = schema
  const rows = await tx.delete(d).where(eq(d.id, id)).returning({ id: d.id })
  if (!rows.length) notFound('Digest not found')
  return { ok: true }
})
