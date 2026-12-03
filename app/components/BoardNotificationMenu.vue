<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import { hasOverrides, type BoardNotificationLevel, type NotificationPrefs } from '#shared/notificationSettings'

// The current user's notification level for this board (personal, any role),
// and "Customize" for the per-board event × channel table.
const props = defineProps<{
  board: { id: string, notificationLevel: BoardNotificationLevel, notificationPrefs: NotificationPrefs, notifyWatching: boolean | null }
}>()

const customizeOpen = ref(false)
const customized = computed(() => hasOverrides(props.board.notificationPrefs) || props.board.notifyWatching !== null)

const { t } = useI18n()
const showError = useApiError()

const icons: Record<BoardNotificationLevel, string> = {
  all: 'i-lucide-bell',
  direct: 'i-lucide-at-sign',
  none: 'i-lucide-bell-off',
}
const labels: Record<BoardNotificationLevel, [string, string]> = {
  all: ['board.notifyAll', 'board.notifyAllDescription'],
  direct: ['board.notifyDirect', 'board.notifyDirectDescription'],
  none: ['board.notifyNone', 'board.notifyNoneDescription'],
}

async function setLevel(level: BoardNotificationLevel) {
  const board = props.board
  const old = board.notificationLevel
  if (level === old) return
  board.notificationLevel = level
  try {
    await api(`/api/boards/${board.id}/notifications`, { method: 'PUT', body: { level } })
  }
  catch (err) {
    board.notificationLevel = old
    showError(err, t('board.notifyFailed'))
  }
}

const items = computed<DropdownMenuItem[][]>(() => [
  [{ type: 'label', label: t('board.notifications') }],
  (['all', 'direct', 'none'] as const).map(level => ({
    type: 'checkbox' as const,
    label: t(labels[level][0]),
    description: t(labels[level][1]),
    icon: icons[level],
    checked: props.board.notificationLevel === level,
    onSelect: () => setLevel(level),
  })),
  [{
    label: t('board.notifySettings.customize'),
    description: customized.value ? t('board.notifySettings.customized') : undefined,
    icon: 'i-lucide-sliders-horizontal',
    onSelect: () => { customizeOpen.value = true },
  }],
])

const tooltip = computed(() => `${t('board.notifications')}: ${t(labels[props.board.notificationLevel][0])}${customized.value ? ` (${t('board.notifySettings.customized')})` : ''}`)
</script>

<template>
  <UDropdownMenu :items="items" :content="{ align: 'start' }" :ui="{ content: 'w-72', itemDescription: 'whitespace-normal' }">
    <UTooltip :text="tooltip">
      <UButton
        color="neutral"
        variant="ghost"
        :icon="icons[board.notificationLevel]"
        :class="board.notificationLevel === 'all' && !customized ? 'text-dimmed' : 'text-highlighted'"
        :aria-label="tooltip"
      />
    </UTooltip>
  </UDropdownMenu>
  <LazyBoardNotificationSettingsModal v-if="customizeOpen" v-model:open="customizeOpen" :board="board" />
</template>
