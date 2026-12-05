import { desc, eq, sql } from 'drizzle-orm'
import type { AssistantCredential, AssistantCredentialKind, AssistantProvider, AssistantSettings } from '#shared/assistant'

const t = schema.userAssistantCredentials

/** The caller's credentials (never the secret) and the instance switch. */
export async function loadAssistantSettings(tx: Tx, userId: string): Promise<AssistantSettings> {
  const [enabled] = await tx.execute<{ on: boolean }>(sql`select app.assistant_enabled() as on`)
  const rows = await tx.select({ provider: t.provider, kind: t.kind, hint: t.secretHint, model: t.model, updatedAt: t.updatedAt })
    .from(t).where(eq(t.userId, userId)).orderBy(desc(t.updatedAt))
  return {
    enabled: enabled?.on ?? true,
    credentials: rows.map((r): AssistantCredential => ({
      provider: r.provider as AssistantProvider,
      kind: r.kind as AssistantCredentialKind,
      hint: r.hint,
      model: r.model,
      updatedAt: r.updatedAt.toISOString(),
    })),
  }
}

/** The caller's sealed secret for a provider, opened; null when there is none or it cannot be opened. */
export async function loadAssistantSecret(tx: Tx, provider: AssistantProvider): Promise<string | null> {
  const [row] = await tx.execute<{ sealed: string | null }>(sql`select app.my_assistant_secret(${provider}) as sealed`)
  return row?.sealed ? openAssistantSecret(row.sealed) : null
}
