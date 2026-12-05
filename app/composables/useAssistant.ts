import {
  addUsage, emptyUsage, type AssistantEvent, type AssistantMessage, type AssistantPendingCall, type AssistantProblem, type AssistantProvider, type AssistantUsage,
} from '#shared/assistant'

export interface AssistantContext {
  boardId?: string
  cardId?: string
}

export interface AssistantFailure {
  message: string
  problem?: AssistantProblem
}

/**
 * The assistant chat of this browser tab (kept in memory only, never on the
 * server). Each request posts the whole conversation to POST /api/assistant
 * and reads the newline-delimited JSON reply as it streams in.
 */
export function useAssistant() {
  const messages = useState<AssistantMessage[]>('assistant:messages', () => [])
  const usage = useState<AssistantUsage>('assistant:usage', emptyUsage)
  const pending = useState<AssistantPendingCall[]>('assistant:pending', () => [])
  const draft = useState('assistant:draft', () => '')
  const busy = useState('assistant:busy', () => false)
  const failure = useState<AssistantFailure | null>('assistant:failure', () => null)
  /** Tool call id → its state while this tab watched it run. */
  const toolStatus = useState<Record<string, 'running' | 'done' | 'error'>>('assistant:tools', () => ({}))
  const { locale } = useI18n()
  let controller: AbortController | null = null

  function handle(e: AssistantEvent) {
    switch (e.type) {
      case 'text': draft.value += e.text; break
      case 'message':
        messages.value = [...messages.value, e.message]
        if (e.message.role === 'assistant') draft.value = ''
        break
      case 'tool': toolStatus.value = { ...toolStatus.value, [e.id]: e.status }; break
      case 'confirm': pending.value = e.calls; break
      case 'usage': usage.value = addUsage(usage.value, e.usage); break
      case 'error': failure.value = { message: e.message, problem: e.problem }; break
      case 'done': break
    }
  }

  async function post(body: { confirm?: boolean }, context: AssistantContext, provider?: AssistantProvider) {
    busy.value = true
    failure.value = null
    draft.value = ''
    controller = new AbortController()
    try {
      const res = await fetch(appUrl('/api/assistant'), {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(clientId ? { 'x-client-id': clientId } : {}) },
        body: JSON.stringify({
          messages: messages.value,
          provider,
          context,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          locale: locale.value,
          ...body,
        }),
        signal: controller.signal,
      })
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => null) as { statusMessage?: string, message?: string, data?: { problem?: AssistantProblem } } | null
        failure.value = { message: data?.statusMessage ?? data?.message ?? res.statusText, problem: data?.data?.problem ?? (res.status === 429 ? 'rateLimited' : undefined) }
        return
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += value
        let nl = buffer.indexOf('\n')
        while (nl >= 0) {
          const line = buffer.slice(0, nl).trim()
          buffer = buffer.slice(nl + 1)
          if (line) handle(JSON.parse(line) as AssistantEvent)
          nl = buffer.indexOf('\n')
        }
      }
    }
    catch (err) {
      if ((err as Error).name !== 'AbortError') failure.value = { message: (err as Error).message }
    }
    finally {
      busy.value = false
      controller = null
      // Text of a reply cut off by stop() or a failure stays visible as it was.
      if (draft.value) {
        messages.value = [...messages.value, { role: 'assistant', parts: [{ type: 'text', text: draft.value }] }]
        draft.value = ''
      }
    }
  }

  /** Sends a message; calls still waiting for an answer count as declined. */
  async function send(text: string, context: AssistantContext, provider?: AssistantProvider) {
    const trimmed = text.trim()
    if (!trimmed || busy.value) return
    pending.value = []
    messages.value = [...messages.value, { role: 'user', parts: [{ type: 'text', text: trimmed }] }]
    await post({}, context, provider)
  }

  /** Runs (or skips) the changes waiting for the person's go-ahead. */
  async function answer(confirm: boolean, context: AssistantContext, provider?: AssistantProvider) {
    if (!pending.value.length || busy.value) return
    pending.value = []
    await post({ confirm }, context, provider)
  }

  function stop() {
    controller?.abort()
  }

  function reset() {
    stop()
    messages.value = []
    usage.value = emptyUsage()
    pending.value = []
    draft.value = ''
    failure.value = null
    toolStatus.value = {}
  }

  return { messages, usage, pending, draft, busy, failure, toolStatus, send, answer, stop, reset }
}
