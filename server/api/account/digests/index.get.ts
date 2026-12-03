import type { Digest } from '#shared/digests'

/** The caller's email digests. */
export default defineUserHandler(async (_event, tx): Promise<Digest[]> => loadDigests(tx))
