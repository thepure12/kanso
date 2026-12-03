import { z } from 'zod'
import type { DigestRun } from '#shared/digests'

/** One run of the caller's digest with what it held; `latest` = the newest. */
export default defineUserHandler(async (event, tx): Promise<DigestRun> => {
  const { id, runId } = await paramsValidated(event, z.object({ id: z.uuid(), runId: z.union([z.literal('latest'), z.uuid()]) }))
  const run = await loadDigestRun(tx, id, runId === 'latest' ? undefined : runId)
  if (!run) notFound('Digest run not found')
  return run
})
