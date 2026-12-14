<script setup lang="ts">
import { assistantProviderMeta, type AssistantPart, type AssistantProvider, type AssistantSettings } from '#shared/assistant'

// The chat of the built-in AI assistant (POST /api/assistant) about the
// current board (and card, when opened from one) with the person's own
// credential. Shown by AssistantSlideover and the board's AssistantBubble; the
// chat lives in this tab only (useAssistant), so both show the same one.
// Changes it makes reach the board through the normal live updates.

const props = defineProps<{
  boardId?: string
  cardId?: string
  /** Whether the board has the assistant on (owners turn it on). */
  boardEnabled?: boolean
  /** The person may turn it on (owner of an unarchived board). */
  canEnable?: boolean
  /** Shown at the moment: the settings are loaded (again) whenever it turns true. */
  active?: boolean
}>()
const emit = defineEmits<{
  enable: []
  /** A link leaves the chat (account settings); the container closes. */
  navigate: []
}>()

const { t, n } = useI18n()
const { messages, usage, pending, draft, busy, failure, toolStatus, send, answer, stop, reset } = useAssistant()

const { data: settings, refresh, status } = useFetch<AssistantSettings>('/api/account/assistant', { immediate: false, server: false })
watch(() => props.active, (v) => { if (v) refresh() }, { immediate: true })

const providerItems = computed(() => (settings.value?.credentials ?? []).map(c => ({ label: assistantProviderMeta[c.provider].label, value: c.provider })))
const provider = ref<AssistantProvider>()
watch(settings, (s) => {
  if (!s?.credentials.some(c => c.provider === provider.value)) provider.value = s?.credentials[0]?.provider
})
const ready = computed(() => !!settings.value?.enabled && !!settings.value.credentials.length)
const boardOff = computed(() => !!props.boardId && props.boardEnabled === false)

const context = computed(() => ({ boardId: props.boardId, cardId: props.cardId }))
const input = ref('')
const list = ref<HTMLElement>()
const textarea = useTemplateRef<{ textareaRef?: HTMLTextAreaElement | null }>('textarea')

/** Puts the cursor into the message box, or into the box once the settings have loaded. */
let focusWhenReady = false
function focus() {
  focusWhenReady = !textarea.value?.textareaRef
  textarea.value?.textareaRef?.focus()
}
watch(() => textarea.value?.textareaRef, (el) => {
  if (!el || !focusWhenReady) return
  focusWhenReady = false
  el.focus()
}, { flush: 'post' })
defineExpose({ focus })

async function submit(text = input.value) {
  if (!text.trim() || busy.value) return
  input.value = ''
  await send(text, context.value, provider.value)
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    submit()
  }
}

const starters = computed(() => [
  ...(props.cardId ? [t('assistant.starters.card')] : []),
  t('assistant.starters.board'),
  t('assistant.starters.notes'),
  t('assistant.starters.tags'),
])

function startWith(text: string) {
  if (text === t('assistant.starters.notes')) {
    input.value = `${text}\n\n`
    return
  }
  submit(text)
}

/** Results by tool call id, to mark calls done or failed after a reload of the tab state. */
const results = computed(() => {
  const map = new Map<string, Extract<AssistantPart, { type: 'tool_result' }>>()
  for (const m of messages.value) for (const p of m.parts) if (p.type === 'tool_result') map.set(p.id, p)
  return map
})

function callState(id: string): 'running' | 'done' | 'error' | 'waiting' {
  const result = results.value.get(id)
  if (result) return result.isError ? 'error' : 'done'
  if (pending.value.some(c => c.id === id)) return 'waiting'
  return toolStatus.value[id] ?? 'error'
}

const stateIcon = { running: 'i-lucide-loader-circle', done: 'i-lucide-check', error: 'i-lucide-x', waiting: 'i-lucide-hand' } as const

/** Messages as shown: user text, and assistant text plus its tool calls; tool results only mark their calls. */
const shown = computed(() => messages.value
  .map((m, i) => ({ key: i, role: m.role, parts: m.parts.filter(p => p.type !== 'tool_result') }))
  .filter(m => m.parts.length))

const toolLabel = (name: string) => name.replaceAll('_', ' ')
const usageText = computed(() => t('assistant.usage', {
  input: n(usage.value.inputTokens + usage.value.cacheReadTokens + usage.value.cacheWriteTokens),
  output: n(usage.value.outputTokens),
}))
const hasUsage = computed(() => usage.value.inputTokens + usage.value.outputTokens > 0)

const failureText = computed(() => {
  const f = failure.value
  if (!f) return ''
  return f.problem ? t(`assistant.problems.${f.problem}`) : f.message
})

// Keep the newest message in view while it streams in.
watch(() => [messages.value.length, draft.value.length, pending.value.length], () => {
  nextTick(() => list.value?.scrollTo({ top: list.value.scrollHeight }))
})
</script>

<template>
  <div class="flex flex-1 min-h-0 flex-col">
    <div v-if="status === 'pending' && !settings" class="p-4 space-y-2">
      <USkeleton class="h-6 w-2/3" />
      <USkeleton class="h-6 w-1/2" />
    </div>
    <div v-else-if="settings && !settings.enabled" class="p-4">
      <UAlert color="neutral" variant="subtle" icon="i-lucide-power-off" :title="t('assistant.disabled')" />
    </div>
    <div v-else-if="boardOff" class="p-4 space-y-3" data-testid="assistant-board-off">
      <UAlert
        color="neutral"
        variant="subtle"
        icon="i-lucide-power-off"
        :title="t('assistant.boardOff.title')"
        :description="canEnable ? t('assistant.boardOff.ownerHelp') : t('assistant.boardOff.memberHelp')"
      />
      <UButton v-if="canEnable" icon="i-lucide-power" :label="t('assistant.boardOff.turnOn')" @click="emit('enable')" />
    </div>
    <div v-else-if="settings && !ready" class="p-4 space-y-3">
      <UAlert color="info" variant="subtle" icon="i-lucide-key-round" :title="t('assistant.setupTitle')" :description="t('assistant.setupHelp')" />
      <UButton to="/account?tab=assistant" icon="i-lucide-settings" :label="t('assistant.openSettings')" @click="emit('navigate')" />
      <AssistantClaudeCodeHint @navigate="emit('navigate')" />
    </div>
    <div v-else-if="ready" class="flex flex-1 min-h-0 flex-col">
      <div ref="list" class="flex-1 min-h-0 overflow-y-auto p-4 space-y-4" aria-live="polite">
        <div v-if="!shown.length && !draft" class="space-y-3">
          <p class="text-sm text-muted">
            {{ t('assistant.intro') }}
          </p>
          <div class="flex flex-wrap gap-2">
            <UButton
              v-for="s in starters"
              :key="s"
              :label="s"
              color="neutral"
              variant="outline"
              size="sm"
              icon="i-lucide-sparkles"
              @click="startWith(s)"
            />
          </div>
        </div>

        <div v-for="m in shown" :key="m.key" :class="m.role === 'user' ? 'flex justify-end' : ''">
          <div v-if="m.role === 'user'" class="max-w-[85%] rounded-lg bg-elevated px-3 py-2 text-sm whitespace-pre-wrap">
            {{ m.parts.map(p => p.type === 'text' ? p.text : '').join('\n') }}
          </div>
          <div v-else class="space-y-2">
            <template v-for="(p, i) in m.parts" :key="i">
              <MarkdownText v-if="p.type === 'text' && p.text.trim()" :text="p.text" />
              <div v-else-if="p.type === 'tool_call'" class="flex items-center gap-1.5 text-xs text-muted">
                <UIcon
                  :name="stateIcon[callState(p.id)]"
                  class="size-3.5 shrink-0"
                  :class="{ 'animate-spin': callState(p.id) === 'running', 'text-error': callState(p.id) === 'error', 'text-success': callState(p.id) === 'done' }"
                />
                <span class="font-mono">{{ toolLabel(p.name) }}</span>
              </div>
            </template>
          </div>
        </div>

        <MarkdownText v-if="draft" :text="draft" />
        <div v-else-if="busy && !pending.length" class="flex items-center gap-2 text-sm text-muted">
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
          {{ t('assistant.thinking') }}
        </div>

        <div v-if="pending.length && !busy" class="rounded-lg border border-default p-3 space-y-3">
          <p class="text-sm font-medium">
            {{ t('assistant.confirmTitle', { n: pending.length }, pending.length) }}
          </p>
          <ul class="space-y-1">
            <li v-for="c in pending" :key="c.id" class="text-sm">
              <details>
                <summary class="cursor-pointer font-mono text-xs">
                  {{ toolLabel(c.name) }}
                </summary>
                <pre class="mt-1 max-h-48 overflow-auto rounded bg-elevated p-2 text-xs">{{ JSON.stringify(c.input, null, 2) }}</pre>
              </details>
            </li>
          </ul>
          <div class="flex gap-2">
            <UButton icon="i-lucide-check" :label="t('assistant.confirmRun')" @click="answer(true, context, provider)" />
            <UButton color="neutral" variant="outline" :label="t('assistant.confirmSkip')" @click="answer(false, context, provider)" />
          </div>
        </div>

        <UAlert v-if="failure" color="error" variant="subtle" icon="i-lucide-circle-alert" :title="failureText">
          <template v-if="failure.problem === 'badCredential' || failure.problem === 'noCredential'" #actions>
            <UButton to="/account?tab=assistant" size="xs" color="neutral" variant="outline" :label="t('assistant.openSettings')" @click="emit('navigate')" />
          </template>
        </UAlert>
      </div>

      <form class="border-t border-default p-3 space-y-2" @submit.prevent="submit()">
        <UTextarea
          ref="textarea"
          v-model="input"
          :placeholder="t('assistant.placeholder')"
          :rows="2"
          :maxrows="10"
          autoresize
          class="w-full"
          :aria-label="t('assistant.placeholder')"
          @keydown="onKeydown"
        />
        <div class="flex flex-wrap items-center gap-2">
          <UButton v-if="busy" icon="i-lucide-square" color="neutral" :label="t('assistant.stop')" @click="stop()" />
          <UButton v-else type="submit" icon="i-lucide-send-horizontal" :label="t('assistant.send')" :disabled="!input.trim()" />
          <UButton
            icon="i-lucide-message-square-plus"
            color="neutral"
            variant="ghost"
            :label="t('assistant.newChat')"
            :disabled="busy || (!messages.length && !failure)"
            @click="reset()"
          />
          <USelect v-if="providerItems.length > 1" v-model="provider" :items="providerItems" size="sm" class="w-44" />
          <span v-if="hasUsage" class="ms-auto text-xs text-dimmed">{{ usageText }}</span>
        </div>
      </form>
    </div>
  </div>
</template>
