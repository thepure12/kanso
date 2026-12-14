<script setup lang="ts">
// The built-in AI assistant in a slideover: opened from a card's dialog (it
// stacks over it) and by owners from the board header while the board has the
// assistant off (to turn it on). Boards with it on show AssistantBubble.

defineProps<{
  boardId?: string
  boardName?: string
  cardId?: string
  cardTitle?: string
  /** Whether the board has the assistant on (owners turn it on). */
  boardEnabled?: boolean
  /** The person may turn it on (owner of an unarchived board). */
  canEnable?: boolean
}>()
const emit = defineEmits<{ enable: [] }>()
const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n()
</script>

<template>
  <USlideover
    v-model:open="open"
    :title="t('assistant.title')"
    :description="cardTitle ? t('assistant.aboutCard', { title: cardTitle }) : boardName ? t('assistant.aboutBoard', { name: boardName }) : t('assistant.description')"
    :ui="{ body: 'flex flex-col p-0 sm:p-0', content: 'sm:max-w-xl' }"
  >
    <template #body>
      <AssistantChat
        :board-id="boardId"
        :card-id="cardId"
        :board-enabled="boardEnabled"
        :can-enable="canEnable"
        :active="open"
        @enable="emit('enable')"
        @navigate="open = false"
      />
    </template>
  </USlideover>
</template>
