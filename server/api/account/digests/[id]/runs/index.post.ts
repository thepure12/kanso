import { eq, sql } from 'drizzle-orm'
import type { DigestRun } from '#shared/digests'

/**
 * Updates one of the caller's digests now ("Update now" on /digests): builds
 * it as the scheduled run would (app.my_digest_now) and records it as a run,
 * but never mails it and leaves its schedule alone, so the next scheduled run
 * still brings the same notifications.
 */
export default defineUserHandler(async (event, tx): Promise<DigestRun> => {
  const { id } = await paramsValidated(event, uuidParam)
  const d = schema.userDigests
  const [digest] = await tx.select({ id: d.id, userId: d.userId }).from(d).where(eq(d.id, id))
  if (!digest) notFound('Digest not found')
  await rateLimit(`digest-refresh:${digest.userId}`, 30)
  const [row] = await tx.execute<DigestRow>(sql`select * from app.my_digest_now(${id})`)
  if (!row) notFound('Digest not found')
  const content = await digestRunContent(row)
  const [recorded] = await useAuthDb().execute<{ id: string | null }>(sql`select app.record_user_digest_run(${id}, false, ${JSON.stringify(content)}::jsonb) as id`)
  const run = recorded?.id ? await loadDigestRun(tx, id, recorded.id) : null
  if (!run) notFound('Digest not found')
  return run
})
