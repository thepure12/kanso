import { eq } from 'drizzle-orm'
import type { DigestRunSummary } from '#shared/digests'

/** The kept runs of one of the caller's digests, newest first. */
export default defineUserHandler(async (event, tx): Promise<DigestRunSummary[]> => {
  const { id } = await paramsValidated(event, uuidParam)
  const d = schema.userDigests
  const [digest] = await tx.select({ id: d.id }).from(d).where(eq(d.id, id))
  if (!digest) notFound('Digest not found')
  return loadDigestRuns(tx, id)
})
