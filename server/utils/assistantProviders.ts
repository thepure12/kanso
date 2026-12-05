import Anthropic from '@anthropic-ai/sdk'
import type { AssistantMessage, AssistantPart, AssistantProblem, AssistantProvider, AssistantUsage } from '#shared/assistant'

/**
 * Providers of the built-in assistant behind one interface: a turn takes the
 * provider-neutral conversation and tool list, streams text through `onText`
 * and returns the assistant message (with the provider's own content in `raw`,
 * passed back unchanged next time) and why it stopped. A new provider (OpenAI,
 * Gemini, ...) is one more adapter in `adapters`.
 */

export interface AssistantToolSpec {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface AssistantTurnInput {
  secret: string
  model: string
  /** Stable instructions first (cached), then per-request context. */
  system: { stable: string, context: string }
  messages: AssistantMessage[]
  tools: AssistantToolSpec[]
  onText: (delta: string) => void
  signal?: AbortSignal
}

export interface AssistantTurnResult {
  message: AssistantMessage
  /** `tool_use`: run the message's tool calls and ask again; `refusal`: declined for safety reasons; else done. */
  stop: 'end' | 'tool_use' | 'max_tokens' | 'refusal'
  usage: AssistantUsage
}

export interface AssistantAdapter {
  turn: (input: AssistantTurnInput) => Promise<AssistantTurnResult>
  /** Checks a secret and model before they are saved; throws an AssistantProviderError. */
  check: (secret: string, model: string) => Promise<void>
}

/** A provider failure the panel and the settings explain in their own words. */
export class AssistantProviderError extends Error {
  constructor(message: string, readonly problem: AssistantProblem, readonly status?: number) {
    super(message)
  }
}

function anthropicClient(secret: string) {
  const config = useRuntimeConfig()
  return new Anthropic({
    apiKey: secret,
    baseURL: (config.anthropicApiUrl as string | undefined) || undefined,
    maxRetries: 2,
  })
}

function anthropicError(err: unknown): never {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    throw new AssistantProviderError('Anthropic refused the API key', 'badCredential', err.status)
  }
  if (err instanceof Anthropic.NotFoundError) {
    throw new AssistantProviderError('Anthropic does not know this model', 'provider', 404)
  }
  if (err instanceof Anthropic.RateLimitError) {
    throw new AssistantProviderError('Anthropic rate limit reached, try again in a moment', 'rateLimited', 429)
  }
  if (err instanceof Anthropic.APIError) {
    throw new AssistantProviderError(`Anthropic: ${err.message}`, 'provider', err.status)
  }
  throw err
}

/** Neutral messages as Anthropic message params; an assistant message from Anthropic goes back as it came. */
export function toAnthropicMessages(messages: AssistantMessage[]): Anthropic.Beta.BetaMessageParam[] {
  return messages.map((m) => {
    if (m.role === 'assistant' && m.raw?.provider === 'anthropic' && Array.isArray(m.raw.content)) {
      return { role: 'assistant', content: m.raw.content as Anthropic.Beta.BetaContentBlockParam[] }
    }
    const content: Anthropic.Beta.BetaContentBlockParam[] = m.parts.flatMap((p): Anthropic.Beta.BetaContentBlockParam[] => {
      if (p.type === 'text') return p.text ? [{ type: 'text', text: p.text }] : []
      if (p.type === 'tool_call') return m.role === 'assistant' ? [{ type: 'tool_use', id: p.id, name: p.name, input: p.input }] : []
      return m.role === 'user' ? [{ type: 'tool_result', tool_use_id: p.id, content: p.content || '(empty)', is_error: p.isError ?? false }] : []
    })
    return { role: m.role, content: content.length ? content : [{ type: 'text', text: '(empty)' }] }
  })
}

/** Anthropic's content as neutral parts (thinking stays in `raw` only). */
export function fromAnthropicContent(content: Anthropic.Beta.BetaContentBlock[]): AssistantPart[] {
  return content.flatMap((b): AssistantPart[] => {
    if (b.type === 'text') return [{ type: 'text', text: b.text }]
    if (b.type === 'tool_use') return [{ type: 'tool_call', id: b.id, name: b.name, input: (b.input ?? {}) as Record<string, unknown> }]
    return []
  })
}

const anthropic: AssistantAdapter = {
  async check(secret, model) {
    try {
      await anthropicClient(secret).models.retrieve(model)
    }
    catch (err) { anthropicError(err) }
  },

  async turn({ secret, model, system, messages, tools, onText, signal }) {
    const client = anthropicClient(secret)
    let final: Anthropic.Beta.BetaMessage
    try {
      const stream = client.beta.messages.stream({
        model,
        max_tokens: 32_000,
        // Refusals are re-run on a fallback model chosen by category.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'medium' },
        // Caches the tools and the stable instructions, then the conversation so far.
        cache_control: { type: 'ephemeral' },
        system: [
          { type: 'text', text: system.stable, cache_control: { type: 'ephemeral' } },
          { type: 'text', text: system.context },
        ],
        tools: tools.map(t => ({
          name: t.name,
          description: t.description,
          input_schema: t.inputSchema as Anthropic.Beta.BetaTool['input_schema'],
          // Inputs stream as they are written; runAssistant validates each one before running it.
          eager_input_streaming: true,
        })),
        messages: toAnthropicMessages(messages),
      }, { signal })
      stream.on('text', delta => onText(delta))
      final = await stream.finalMessage()
    }
    catch (err) { anthropicError(err) }

    const stop = final.stop_reason === 'tool_use'
      ? 'tool_use'
      : final.stop_reason === 'max_tokens' ? 'max_tokens' : final.stop_reason === 'refusal' ? 'refusal' : 'end'
    const u = final.usage
    return {
      message: { role: 'assistant', parts: fromAnthropicContent(final.content), raw: { provider: 'anthropic', model, content: final.content } },
      stop,
      usage: {
        inputTokens: u.input_tokens ?? 0,
        outputTokens: u.output_tokens ?? 0,
        cacheReadTokens: u.cache_read_input_tokens ?? 0,
        cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
      },
    }
  },
}

/** One adapter per provider. */
export const assistantAdapters: Record<AssistantProvider, AssistantAdapter> = { anthropic }
