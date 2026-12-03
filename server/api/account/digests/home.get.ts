import type { HomeDigest } from '#shared/digests'

/** The caller's digests marked for the home page, each with its latest run. */
export default defineUserHandler(async (_event, tx): Promise<HomeDigest[]> => {
  const result: HomeDigest[] = []
  for (const digest of await loadDigests(tx)) {
    if (digest.showOnHome) result.push({ digest, run: await loadDigestRun(tx, digest.id) })
  }
  return result
})
