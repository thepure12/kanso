import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { assistantProviders } from '#shared/assistant'

const params = z.object({ provider: z.enum(assistantProviders) })

/** Forgets the caller's credential for a provider. */
export default defineUserHandler(async (event, tx, userId) => {
  const { provider } = await paramsValidated(event, params)
  const t = schema.userAssistantCredentials
  await tx.delete(t).where(and(eq(t.userId, userId), eq(t.provider, provider)))
  return loadAssistantSettings(tx, userId)
})
