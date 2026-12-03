import { eq } from 'drizzle-orm'
import { type Digest, updateDigestSchema } from '#shared/digests'

/** Changes an email digest; a new time, zone, weekdays or switching it on reschedules it from now. */
export default defineUserHandler(async (event, tx): Promise<Digest> => {
  const { id } = await paramsValidated(event, uuidParam)
  const input = await readValidated(event, updateDigestSchema)
  if (Object.values(input).every(v => v === undefined)) throw createError({ statusCode: 400, statusMessage: 'Nothing to update' })
  const { userDigests: d } = schema
  const rows = await tx.update(d).set(input).where(eq(d.id, id)).returning({ id: d.id })
  if (!rows.length) notFound('Digest not found')
  return (await loadDigests(tx, id))[0]!
})
