import { count, sql } from 'drizzle-orm'
import { createDigestSchema, type Digest, DIGESTS_MAX } from '#shared/digests'

/** Adds an email digest; its first send time comes from the schedule trigger. */
export default defineUserHandler(async (event, tx): Promise<Digest> => {
  const input = await readValidated(event, createDigestSchema)
  const { userDigests: d } = schema
  const [stats] = await tx.select({ n: count() }).from(d)
  if ((stats?.n ?? 0) >= DIGESTS_MAX) throw createError({ statusCode: 409, statusMessage: `You can have at most ${DIGESTS_MAX} digests` })
  const [row] = await tx.insert(d).values({ ...input, userId: sql`app.current_user_id()` }).returning({ id: d.id })
  return (await loadDigests(tx, row!.id))[0]!
})
