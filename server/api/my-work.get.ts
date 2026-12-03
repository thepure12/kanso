import type { MyWork } from '#shared/types/myWork'

// My work: see loadMyWork (server/utils/myWork.ts).
export default defineUserHandler(async (event, tx, userId): Promise<MyWork> => {
  const q = await getValidatedQuery(event, v => myWorkQuerySchema.parse(v))
  return loadMyWork(tx, userId, q)
})
