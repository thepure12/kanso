<script setup lang="ts">
// The built-in AI assistant as a chat bubble in the bottom right corner of a
// board that has it on: the round button opens a small chat window above it.
// The window is no dialog, so the board stays usable while it is open; dialogs
// (like a card's) still cover it, since the app root is its own stacking
// context. The chat itself is AssistantChat, shared with AssistantSlideover
// (the same conversation, kept in this tab by useAssistant).

defineProps<{
  boardId: string
  boardName: string
  /** Lift it above the bulk actions bar, which spans the bottom on phones. */
  lifted?: boolean
}>()
const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n()
const { busy, pending } = useAssistant()

const panelId = useId()
const button = useTemplateRef<{ $el: HTMLElement }>('button')
const chat = useTemplateRef<{ focus: () => void }>('chat')

/** A reply finished (or waits for a go-ahead) while the window was closed. */
const unseen = ref(false)
watch(busy, (v, was) => { if (was && !v && !open.value) unseen.value = true })

// Mounted on first open and kept, so the chat keeps its scroll position.
const opened = ref(false)
watch(open, (v) => {
  if (!v) return
  opened.value = true
  unseen.value = false
  nextTick(() => chat.value?.focus())
}, { immediate: true })

function close() {
  open.value = false
  nextTick(() => button.value?.$el.focus())
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && !e.defaultPrevented) {
    e.preventDefault()
    close()
  }
}
</script>

<template>
  <div
    class="fixed z-40 end-[max(1rem,env(safe-area-inset-right))] bottom-[max(1rem,env(safe-area-inset-bottom))] flex flex-col items-end gap-3 pointer-events-none"
    :class="lifted && 'max-sm:bottom-[calc(max(0.5rem,env(safe-area-inset-bottom))+4rem)]'"
    data-testid="assistant-bubble"
  >
    <section
      v-if="opened"
      v-show="open"
      :id="panelId"
      role="region"
      :aria-label="t('assistant.title')"
      class="pointer-events-auto flex flex-col w-[min(26rem,calc(100vw-2rem))] h-[min(40rem,calc(100dvh-var(--ui-header-height)-6rem))] rounded-xl bg-default ring ring-default shadow-xl overflow-hidden"
      data-testid="assistant-panel"
      @keydown="onKeydown"
    >
      <header class="flex items-start gap-2 border-b border-default px-4 py-3">
        <UIcon name="i-lucide-sparkles" class="size-5 shrink-0 mt-0.5 text-primary" />
        <div class="min-w-0 flex-1">
          <h2 class="font-semibold text-highlighted">
            {{ t('assistant.title') }}
          </h2>
          <p class="text-sm text-muted truncate">
            {{ t('assistant.aboutBoard', { name: boardName }) }}
          </p>
        </div>
        <UButton
          icon="i-lucide-minus"
          color="neutral"
          variant="ghost"
          size="sm"
          :aria-label="t('assistant.minimize')"
          @click="close()"
        />
      </header>
      <AssistantChat
        ref="chat"
        :board-id="boardId"
        board-enabled
        :active="open"
        @navigate="open = false"
      />
    </section>

    <UButton
      ref="button"
      :icon="open ? 'i-lucide-chevron-down' : 'i-lucide-sparkles'"
      size="xl"
      class="pointer-events-auto relative rounded-full p-3.5 shadow-lg"
      :aria-label="open ? t('assistant.minimize') : t('assistant.open')"
      :aria-expanded="open"
      :aria-controls="opened ? panelId : undefined"
      data-testid="assistant-bubble-button"
      @click="open = !open"
    >
      <template v-if="!open && (busy || unseen || pending.length)" #trailing>
        <span class="absolute -top-0.5 -end-0.5 flex size-4 items-center justify-center rounded-full bg-default ring ring-default">
          <UIcon v-if="busy" name="i-lucide-loader-circle" class="size-3 animate-spin text-primary" />
          <span v-else class="size-2 rounded-full bg-primary" />
        </span>
      </template>
    </UButton>
  </div>
</template>
