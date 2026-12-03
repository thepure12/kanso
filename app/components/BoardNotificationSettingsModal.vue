<script setup lang="ts">
import type { Account } from '#shared/types/account'
import type { BoardNotificationSettings } from '#shared/types/board'
import {
  channelOn, hasOverrides, mergeNotificationPrefs, notificationChannels, notificationEvents, withOverride,
  type BoardNotificationLevel, type NotificationChannel, type NotificationEvent, type NotificationPrefs,
} from '#shared/notificationSettings'

// The current user's notification table for one board: each event × channel
// cell follows the account setting (/account) or overrides it here, plus the
// "cards I only watch" switch. Saved on each change, straight into `board`.
const props = defineProps<{
  board: { id: string, notificationLevel: BoardNotificationLevel, notificationPrefs: NotificationPrefs, notifyWatching: boolean | null }
}>()
const open = defineModel<boolean>('open', { required: true })

const { t } = useI18n()
const showError = useApiError()

const account = ref<Account | null>(null)
const loadFailed = ref(false)
watch(open, async (isOpen) => {
  if (!isOpen) return
  loadFailed.value = false
  try {
    account.value = await $fetch<Account>('/api/account')
  }
  catch (err) {
    loadFailed.value = true
    showError(err, t('board.notifySettings.loadFailed'))
  }
}, { immediate: true })

const accountPrefs = computed<NotificationPrefs>(() => account.value?.notificationPrefs ?? {})
const merged = computed(() => mergeNotificationPrefs(accountPrefs.value, props.board.notificationPrefs))

const channelLabel: Record<NotificationChannel, string> = {
  inbox: 'account.notifications.channelInbox',
  push: 'account.notifications.channelPush',
  email: 'account.notifications.channelEmail',
}

function overridden(event: NotificationEvent, channel: NotificationChannel) {
  return props.board.notificationPrefs[event]?.[channel] !== undefined
}

function disabled(event: NotificationEvent, channel: NotificationChannel) {
  if (channel === 'email' && !account.value?.digestEnabled) return true
  return channel !== 'inbox' && !channelOn(merged.value, event, 'inbox')
}

async function save(body: Partial<Omit<BoardNotificationSettings, 'level'>>) {
  const board = props.board
  const old = { prefs: board.notificationPrefs, notifyWatching: board.notifyWatching }
  if (body.prefs) board.notificationPrefs = body.prefs
  if (body.notifyWatching !== undefined) board.notifyWatching = body.notifyWatching
  try {
    await api(`/api/boards/${board.id}/notifications`, { method: 'PUT', body })
  }
  catch (err) {
    board.notificationPrefs = old.prefs
    board.notifyWatching = old.notifyWatching
    showError(err, t('board.notifyFailed'))
  }
}

function toggle(event: NotificationEvent, channel: NotificationChannel, on: boolean) {
  save({ prefs: withOverride(props.board.notificationPrefs, accountPrefs.value, event, channel, on) })
}

function resetCell(event: NotificationEvent, channel: NotificationChannel) {
  save({ prefs: withOverride(props.board.notificationPrefs, accountPrefs.value, event, channel, null) })
}

const watchingValue = computed(() => props.board.notifyWatching === null ? 'account' : props.board.notifyWatching ? 'on' : 'off')
const watchingItems = computed(() => [
  {
    value: 'account',
    label: t(account.value?.notifyWatching === false ? 'board.notifySettings.watchingAccountOff' : 'board.notifySettings.watchingAccountOn'),
  },
  { value: 'on', label: t('board.notifySettings.watchingOn') },
  { value: 'off', label: t('board.notifySettings.watchingOff') },
])
function setWatching(v: string) {
  save({ notifyWatching: v === 'account' ? null : v === 'on' })
}

const customized = computed(() => hasOverrides(props.board.notificationPrefs) || props.board.notifyWatching !== null)
function resetAll() {
  save({ prefs: {}, notifyWatching: null })
}
</script>

<template>
  <UModal v-model:open="open" :title="t('board.notifySettings.title')" :description="t('board.notifySettings.description')" :ui="{ content: 'max-w-xl' }">
    <template #body>
      <div class="space-y-4">
        <UAlert
          v-if="board.notificationLevel !== 'all'"
          color="warning"
          variant="subtle"
          icon="i-lucide-info"
          :description="t(board.notificationLevel === 'none' ? 'board.notifySettings.levelNone' : 'board.notifySettings.levelDirect')"
        />
        <p v-if="loadFailed" class="text-sm text-error">
          {{ t('board.notifySettings.loadFailed') }}
        </p>
        <template v-else-if="account">
          <table class="w-full text-sm">
            <thead>
              <tr class="border-b border-default text-muted">
                <th class="py-2 pe-2 text-start font-medium">
                  {{ t('account.notifications.event') }}
                </th>
                <th v-for="c in notificationChannels" :key="c" class="w-16 px-1 py-2 text-center font-medium sm:w-24">
                  {{ t(channelLabel[c]) }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="e in notificationEvents" :key="e" class="border-b border-default last:border-0">
                <td class="py-2 pe-2">
                  {{ t(`account.notifications.events.${e}`) }}
                </td>
                <td v-for="c in notificationChannels" :key="c" class="px-1 py-2">
                  <div class="flex items-center justify-center gap-1">
                    <UCheckbox
                      :model-value="channelOn(merged, e, c)"
                      :disabled="disabled(e, c)"
                      :aria-label="`${t(`account.notifications.events.${e}`)}: ${t(channelLabel[c])}`"
                      :data-overridden="overridden(e, c) ? '' : undefined"
                      :ui="overridden(e, c) ? { base: 'ring-2 ring-primary ring-offset-1 ring-offset-default' } : undefined"
                      @update:model-value="v => toggle(e, c, v === true)"
                    />
                    <UTooltip v-if="overridden(e, c)" :text="t('board.notifySettings.resetCell')">
                      <UButton
                        size="xs"
                        color="neutral"
                        variant="link"
                        icon="i-lucide-undo-2"
                        class="p-0"
                        :aria-label="`${t('board.notifySettings.resetCell')}: ${t(`account.notifications.events.${e}`)}, ${t(channelLabel[c])}`"
                        @click="resetCell(e, c)"
                      />
                    </UTooltip>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
          <p class="text-xs text-muted">
            {{ t('board.notifySettings.legend') }}
            <template v-if="!account.digestEnabled">
              {{ t('account.notifications.emailNeedsDigest') }}
            </template>
          </p>
          <UFormField :label="t('account.notifications.watching')" :description="t('account.notifications.watchingDescription')">
            <USelect
              :model-value="watchingValue"
              :items="watchingItems"
              class="w-full sm:w-72"
              @update:model-value="v => setWatching(String(v))"
            />
          </UFormField>
        </template>
        <div v-else class="flex justify-center py-6">
          <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-muted" />
        </div>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full items-center justify-between gap-2">
        <UButton color="neutral" variant="ghost" to="/account?tab=notifications" @click="open = false">
          {{ t('board.notifySettings.accountLink') }}
        </UButton>
        <UButton color="neutral" variant="outline" :disabled="!customized" @click="resetAll">
          {{ t('board.notifySettings.resetAll') }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
