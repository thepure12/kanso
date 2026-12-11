<script setup lang="ts">
import type { NotificationChannel } from '#shared/notificationSettings'

// Column heading of a notification event × channel table. Email gets an info
// tooltip: it never sends single mails, only feeds the email digests.
const props = defineProps<{ channel: NotificationChannel }>()

const { t } = useI18n()

const labels: Record<NotificationChannel, string> = {
  inbox: 'account.notifications.channelInbox',
  push: 'account.notifications.channelPush',
  email: 'account.notifications.channelEmail',
}
const label = computed(() => t(labels[props.channel]))
</script>

<template>
  <span class="inline-flex items-center justify-center gap-0.5">
    {{ label }}
    <InfoTip v-if="channel === 'email'" :text="t('account.notifications.emailHelp')" />
  </span>
</template>
