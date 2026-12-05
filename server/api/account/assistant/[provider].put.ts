import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { assistantProviderMeta, assistantProviders } from '#shared/assistant'

const params = z.object({ provider: z.enum(assistantProviders) })
const body = z.object({
  /** A new key; left out keeps the stored one (to change only the model). */
  apiKey: z.string().trim().min(10).max(500).optional(),
  model: z.string().min(1).max(100),
})

/**
 * Saves the caller's credential for a provider after the provider accepted
 * the key and model (400 with `data.problem` otherwise). The key is sealed;
 * only its last characters are kept readable.
 */
export default defineUserHandler(async (event, tx, userId) => {
  const { provider } = await paramsValidated(event, params)
  const { apiKey, model } = await readValidated(event, body)
  if (!assistantProviderMeta[provider].models.some(m => m.id === model)) {
    throw createError({ statusCode: 400, statusMessage: 'Unknown model' })
  }
  const secret = apiKey ?? await loadAssistantSecret(tx, provider)
  if (!secret) throw createError({ statusCode: 400, statusMessage: 'An API key is needed', data: { problem: 'noCredential' } })
  await rateLimit(`assistant-key:${userId}`, 20)
  try {
    await assistantAdapters[provider].check(secret, model)
  }
  catch (err) {
    if (err instanceof AssistantProviderError) throw createError({ statusCode: 400, statusMessage: err.message, data: { problem: err.problem } })
    throw err
  }
  const sealed = sealAssistantSecret(secret)
  const hint = secretHint(secret)
  // Update, else insert (an upsert would need SELECT on the sealed column through `excluded`).
  const updated = await tx.execute(sql`
    update user_assistant_credentials
    set kind = 'api_key', secret_enc = ${sealed}, secret_hint = ${hint}, model = ${model}, updated_at = now()
    where user_id = ${userId} and provider = ${provider}
    returning provider`)
  if (!updated.length) {
    await tx.execute(sql`
      insert into user_assistant_credentials (user_id, provider, kind, secret_enc, secret_hint, model)
      values (${userId}, ${provider}, 'api_key', ${sealed}, ${hint}, ${model})`)
  }
  return loadAssistantSettings(tx, userId)
})
