import { z } from 'zod'

/**
 * The built-in AI assistant. Each person brings their own credentials per
 * provider; the server talks to the provider through an adapter
 * (server/utils/assistantProviders.ts) and keeps the conversation in a
 * provider-neutral shape, so more providers (OpenAI, Gemini, ...) only need an
 * adapter, an entry here and the database check
 * user_assistant_credentials_provider_known.
 */

export const assistantProviders = ['anthropic'] as const
export type AssistantProvider = typeof assistantProviders[number]

/** How a person signs in to a provider. Only API keys so far. */
export const assistantCredentialKinds = ['api_key'] as const
export type AssistantCredentialKind = typeof assistantCredentialKinds[number]

export interface AssistantModel {
  id: string
  label: string
}

export interface AssistantProviderMeta {
  label: string
  models: AssistantModel[]
  defaultModel: string
  /** Where people get a key. */
  keyUrl: string
  /** Placeholder of the key input. */
  keyPlaceholder: string
}

export const assistantProviderMeta: Record<AssistantProvider, AssistantProviderMeta> = {
  anthropic: {
    label: 'Anthropic (Claude)',
    models: [
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
      { id: 'claude-fable-5-2', label: 'Claude Fable 5.2' },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
    ],
    defaultModel: 'claude-sonnet-5-5',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    keyPlaceholder: 'sk-ant-...',
  },
}

/** A person's stored credential, without the secret. */
export interface AssistantCredential {
  provider: AssistantProvider
  kind: AssistantCredentialKind
  /** Last characters of the key. */
  hint: string
  model: string
  updatedAt: string
}

/** GET /api/account/assistant */
export interface AssistantSettings {
  /** The instance switch (admins). */
  enabled: boolean
  credentials: AssistantCredential[]
}

// Conversation, provider-neutral. The browser keeps it (nothing is stored on
// the server) and sends it back with each request.

export type AssistantPart =
  | { type: 'text', text: string }
  | { type: 'tool_call', id: string, name: string, input: Record<string, unknown> }
  | { type: 'tool_result', id: string, name: string, content: string, isError?: boolean }

export interface AssistantMessage {
  role: 'user' | 'assistant'
  parts: AssistantPart[]
  /**
   * The provider's own content of an assistant message (e.g. thinking blocks
   * that must go back unchanged), opaque to the browser.
   */
  raw?: { provider: AssistantProvider, model: string, content: unknown }
}

export interface AssistantUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export const emptyUsage = (): AssistantUsage => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })

export function addUsage(a: AssistantUsage, b: AssistantUsage): AssistantUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  }
}

/** A tool call waiting for the person's go-ahead. */
export interface AssistantPendingCall {
  id: string
  name: string
  input: Record<string, unknown>
}

/** Lines of the POST /api/assistant response (newline-delimited JSON). */
export type AssistantEvent =
  | { type: 'text', text: string }
  | { type: 'message', message: AssistantMessage }
  | { type: 'tool', id: string, name: string, status: 'running' | 'done' | 'error' }
  | { type: 'confirm', calls: AssistantPendingCall[] }
  | { type: 'usage', usage: AssistantUsage }
  | { type: 'error', message: string, problem?: AssistantProblem }
  | { type: 'done' }

/** Failures the panel explains in its own words. */
export type AssistantProblem = 'disabled' | 'boardDisabled' | 'noCredential' | 'badCredential' | 'rateLimited' | 'refused' | 'provider' | 'tooManySteps'

/**
 * x-client-id of the assistant's tool calls: such requests reach only boards
 * whose owners turned the assistant on (app.limit_to_assistant_boards).
 */
export const ASSISTANT_CLIENT_ID = 'assistant'

export const ASSISTANT_MESSAGES_MAX = 200
export const ASSISTANT_TEXT_MAX = 20_000
/** Tool rounds per request before the assistant stops and says so. */
export const ASSISTANT_STEPS_MAX = 20

const partSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().max(200_000) }),
  z.object({ type: z.literal('tool_call'), id: z.string().min(1).max(200), name: z.string().min(1).max(100), input: z.record(z.string(), z.unknown()) }),
  z.object({ type: z.literal('tool_result'), id: z.string().min(1).max(200), name: z.string().max(100), content: z.string().max(500_000), isError: z.boolean().optional() }),
])

export const assistantMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  parts: z.array(partSchema).max(200),
  raw: z.object({ provider: z.enum(assistantProviders), model: z.string().max(100), content: z.unknown() }).optional(),
})

export const assistantRequestSchema = z.object({
  provider: z.enum(assistantProviders).optional(),
  messages: z.array(assistantMessageSchema).min(1).max(ASSISTANT_MESSAGES_MAX),
  /** Answer to a `confirm` event: run the pending calls of the last message, or not. */
  confirm: z.boolean().optional(),
  context: z.object({
    boardId: z.uuid().optional(),
    cardId: z.uuid().optional(),
  }).optional(),
  /** The person's time zone and locale, for dates and the reply language. */
  timeZone: z.string().max(100).optional(),
  locale: z.string().max(20).optional(),
})
export type AssistantRequest = z.infer<typeof assistantRequestSchema>

/** Tool calls of an assistant message that have no result in `next` yet. */
export function pendingCalls(message: AssistantMessage | undefined, next?: AssistantMessage): AssistantPendingCall[] {
  if (!message || message.role !== 'assistant') return []
  const answered = new Set((next?.parts ?? []).flatMap(p => p.type === 'tool_result' ? [p.id] : []))
  return message.parts.flatMap(p => p.type === 'tool_call' && !answered.has(p.id) ? [{ id: p.id, name: p.name, input: p.input }] : [])
}
