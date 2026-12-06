import { eq } from 'drizzle-orm'
import { z } from 'zod'

const body = z.object({ enabled: z.boolean() })

/** Turns the built-in assistant on or off for the board (owners). */
export default defineUserHandler(async (event, tx): Promise<{ assistantEnabled: boolean }> => {
  const { id } = await paramsValidated(event, uuidParam)
  const { enabled } = await readValidated(event, body)
  // RLS: only owners of unarchived boards match the UPDATE.
  const [row] = await tx.update(schema.boards).set({ assistantEnabled: enabled }).where(eq(schema.boards.id, id))
    .returning({ assistantEnabled: schema.boards.assistantEnabled })
  return row ?? notFound('Board not found or you are not an owner')
})
