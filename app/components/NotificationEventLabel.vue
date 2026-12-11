<script setup lang="ts">
import type { NotificationEvent } from '#shared/notificationSettings'

// Row label of a notification event × channel table. The watched-columns row
// explains where it comes from and that the "Cards I watch" switch skips it.
defineProps<{ event: NotificationEvent }>()

const { t } = useI18n()
</script>

<template>
  <span class="inline-flex items-center gap-0.5">
    <span>{{ t(`account.notifications.events.${event}`) }}</span>
    <InfoTip v-if="event === 'column'" :text="t('account.notifications.columnHelp')" />
  </span>
</template>
