<script setup lang="ts">
import type { MyWorkOptions } from '#shared/types/myWork'
import { emptyMyWorkPanelConfig, type MyWorkPanelConfig } from '#shared/myWork'
import { DIGEST_ACTIVITY_MAX, DIGEST_NAME_MAX, digestActivityLookBackOptions, digestActivityMaxOptions, digestWeekdays, newDigest, type Digest, type DigestInput } from '#shared/digests'
import { webhookEvents } from '#shared/webhooks'
import type { ActivityKind } from '#shared/types/board'

// Add or edit an email digest (opened through useOverlay from DigestList).
// Closes with the digest to save, or null when cancelled.
const props = defineProps<{ digest?: Digest, options: MyWorkOptions }>()
const emit = defineEmits<{ close: [DigestInput | null] }>()
const { t, locale } = useI18n()

const start = props.digest ?? newDigest(browserTimeZone())
const name = ref(start.name)
const sendTime = ref(start.sendTime)
const timeZone = ref(start.timeZone)
const weekdays = ref<number[]>([...start.weekdays])
const includeNotifications = ref(start.includeNotifications)
const includeDue = ref(start.includeDue)
const dueBoards = ref<string[]>([...(start.dueBoardIds ?? [])])
const notificationBoards = ref<string[]>([...(start.notificationBoardIds ?? [])])
const withCards = ref(!!start.cards)
const cards = ref<MyWorkPanelConfig>(structuredClone(toRaw(start.cards) ?? emptyMyWorkPanelConfig()))
const withActivity = ref(!!start.activity)
const activityBoards = ref<string[]>([...(start.activity?.boardIds ?? [])])
const activityKinds = ref<ActivityKind[]>([...(start.activity?.kinds ?? [])])
const activityDetails = ref(!!start.activity?.details)
// 0 = since the previous run.
const activityLookBack = ref<number>(start.activity?.lookBackDays ?? 0)
const activityOwn = ref(!!start.activity?.includeOwn)
const activityMax = ref<number>(start.activity?.maxEntries ?? DIGEST_ACTIVITY_MAX)
const lookBackItems = computed(() => [
  { label: t('account.digests.activitySincePrevious'), value: 0 },
  ...digestActivityLookBackOptions.map(d => ({ label: t('account.digests.activityLastDays', { count: d }, d), value: d })),
  // A value set elsewhere (API) stays pickable.
  ...(activityLookBack.value && !(digestActivityLookBackOptions as readonly number[]).includes(activityLookBack.value)
    ? [{ label: t('account.digests.activityLastDays', { count: activityLookBack.value }, activityLookBack.value), value: activityLookBack.value }]
    : []),
])
const maxItems = computed(() => [...new Set([...digestActivityMaxOptions, activityMax.value])].sort((a, b) => a - b)
  .map(n => ({ label: t('account.digests.activityMaxEntries', { count: n }, n), value: n })))
const boardItems = computed(() => props.options.boards.map(b => ({ label: b.name, value: b.id })))
const kindItems = computed(() => webhookEvents.map(k => ({ label: t(`webhooks.eventLabels.${k}`), value: k })))
const active = ref(start.active)
const sendEmail = ref(start.sendEmail)
const showOnHome = ref(start.showOnHome)

const nameError = ref<string>()
const zoneItems = computed(() => timeZoneOptions(timeZone.value))
const noSection = computed(() => !includeNotifications.value && !includeDue.value && !withCards.value && !withActivity.value)

function toggleDay(day: number) {
  weekdays.value = weekdays.value.includes(day) ? weekdays.value.filter(d => d !== day) : [...weekdays.value, day].sort()
}

const knownBoards = (ids: string[]) => ids.filter(id => props.options.boards.some(b => b.id === id))

function submit() {
  nameError.value = name.value.trim() ? undefined : t('account.digests.nameRequired')
  if (nameError.value || noSection.value || !weekdays.value.length || !/^\d\d:\d\d$/.test(sendTime.value)) return
  if (withCards.value && !myWorkConfigComplete(cards.value)) return
  emit('close', {
    name: name.value.trim(),
    sendTime: sendTime.value,
    timeZone: timeZone.value,
    weekdays: [...weekdays.value],
    includeNotifications: includeNotifications.value,
    includeDue: includeDue.value,
    dueBoardIds: dueBoards.value.filter(id => props.options.boards.some(b => b.id === id)),
    // Boards no longer offered (left, deleted) drop out; none left = every board.
    notificationBoardIds: knownBoards(notificationBoards.value).length ? knownBoards(notificationBoards.value) : null,
    cards: withCards.value ? cleanMyWorkConfig(cards.value) : null,
    // Boards no longer offered (left, deleted) drop out.
    activity: withActivity.value
      ? { boardIds: knownBoards(activityBoards.value), kinds: [...activityKinds.value],
          details: activityDetails.value,
          ...(activityLookBack.value ? { lookBackDays: activityLookBack.value } : {}),
          ...(activityOwn.value ? { includeOwn: true } : {}),
          ...(activityMax.value !== DIGEST_ACTIVITY_MAX ? { maxEntries: activityMax.value } : {}) }
      : null,
    active: active.value,
    sendEmail: sendEmail.value,
    showOnHome: showOnHome.value,
  })
}
</script>

<template>
  <UModal
    :title="props.digest ? t('account.digests.editTitle') : t('account.digests.addTitle')"
    :description="t('account.digests.hint')"
    :close="false"
    @update:open="(open: boolean) => { if (!open) emit('close', null) }"
  >
    <template #body>
      <form id="digest-form" class="space-y-4" @submit.prevent="submit">
        <UFormField :label="t('account.digests.name')" :error="nameError" required>
          <UInput v-model="name" class="w-full" autofocus :maxlength="DIGEST_NAME_MAX" :placeholder="t('account.digests.namePlaceholder')" @update:model-value="nameError = undefined" />
        </UFormField>

        <div class="grid gap-4 sm:grid-cols-[8rem_1fr]">
          <UFormField :label="t('account.digests.time')" required>
            <UInput v-model="sendTime" type="time" class="w-full" required />
          </UFormField>
          <UFormField :label="t('account.digests.timeZone')">
            <USelectMenu v-model="timeZone" :items="zoneItems" icon="i-lucide-globe" class="w-full" />
          </UFormField>
        </div>

        <UFormField :label="t('account.digests.days')" :error="weekdays.length ? undefined : t('account.digests.pickDays')">
          <div class="flex flex-wrap gap-1" role="group">
            <UButton
              v-for="day in digestWeekdays"
              :key="day"
              size="sm"
              :variant="weekdays.includes(day) ? 'solid' : 'outline'"
              :color="weekdays.includes(day) ? 'primary' : 'neutral'"
              :label="weekdayName(day, locale)"
              :aria-label="weekdayName(day, locale, 'long')"
              :aria-pressed="weekdays.includes(day)"
              @click="toggleDay(day)"
            />
          </div>
        </UFormField>

        <UFormField :label="t('account.digests.content')" :error="noSection ? t('account.digests.pickSection') : undefined">
          <div class="space-y-3 pt-1">
            <USwitch v-model="includeNotifications" :label="t('account.digests.notifications')" :description="t('account.digests.notificationsDescription')" />
            <USwitch v-model="includeDue" :label="t('account.digests.due')" :description="t('account.digests.dueDescription')" />
            <USwitch v-model="withCards" :label="t('account.digests.cards')" :description="t('account.digests.cardsDescription')" />
            <USwitch v-model="withActivity" :label="t('account.digests.activity')" :description="t('account.digests.activityDescription')" data-testid="digest-activity" />
          </div>
        </UFormField>

        <div v-if="includeNotifications" class="rounded-md border border-default p-3">
          <UFormField :label="t('account.digests.notificationBoards')" :help="t('account.digests.notificationBoardsHelp')">
            <USelectMenu
              v-model="notificationBoards" :items="boardItems" value-key="value" multiple class="w-full"
              :placeholder="t('account.digests.activityAllBoards')" icon="i-lucide-square-kanban" data-testid="digest-notification-boards"
            />
          </UFormField>
        </div>

        <div v-if="includeDue" class="rounded-md border border-default p-3">
          <UFormField :label="t('account.digests.dueBoards')" :help="t('account.digests.dueBoardsHelp')">
            <USelectMenu
              v-model="dueBoards" :items="boardItems" value-key="value" multiple class="w-full"
              :placeholder="t('account.digests.activityAllBoards')" icon="i-lucide-square-kanban" data-testid="digest-due-boards"
            />
          </UFormField>
        </div>

        <div v-if="withCards" class="rounded-md border border-default p-3">
          <MyWorkFilterFields v-model="cards" :options="props.options" />
        </div>

        <div v-if="withActivity" class="space-y-3 rounded-md border border-default p-3">
          <UFormField :label="t('account.digests.activityBoards')" :help="t('account.digests.activityBoardsHelp')">
            <USelectMenu
              v-model="activityBoards" :items="boardItems" value-key="value" multiple class="w-full"
              :placeholder="t('account.digests.activityAllBoards')" icon="i-lucide-square-kanban"
            />
          </UFormField>
          <UFormField :label="t('account.digests.activityKinds')" :help="t('account.digests.activityKindsHelp')">
            <USelectMenu
              v-model="activityKinds" :items="kindItems" value-key="value" multiple class="w-full"
              :placeholder="t('account.digests.activityAllKinds')" icon="i-lucide-activity"
            />
          </UFormField>
          <div class="grid gap-4 sm:grid-cols-2">
            <UFormField :label="t('account.digests.activityPeriod')" :help="t('account.digests.activityPeriodHelp')">
              <USelect v-model="activityLookBack" :items="lookBackItems" class="w-full" icon="i-lucide-history" data-testid="digest-activity-period" />
            </UFormField>
            <UFormField :label="t('account.digests.activityMax')">
              <USelect v-model="activityMax" :items="maxItems" class="w-full" icon="i-lucide-list" data-testid="digest-activity-max" />
            </UFormField>
          </div>
          <USwitch v-model="activityOwn" :label="t('account.digests.activityOwn')" :description="t('account.digests.activityOwnDescription')" data-testid="digest-activity-own" />
          <USwitch v-model="activityDetails" :label="t('account.digests.activityDetails')" :description="t('account.digests.activityDetailsDescription')" data-testid="digest-activity-details" />
        </div>

        <div class="space-y-3">
          <USwitch v-model="active" :label="t('account.digests.active')" :description="t('account.digests.activeDescription')" />
          <USwitch v-model="sendEmail" :label="t('account.digests.sendEmail')" :description="t('account.digests.sendEmailDescription')" />
          <USwitch v-model="showOnHome" :label="t('account.digests.showOnHome')" :description="t('account.digests.showOnHomeDescription')" />
        </div>
      </form>
    </template>
    <template #footer>
      <div class="flex justify-end gap-2 w-full">
        <UButton color="neutral" variant="ghost" :label="t('common.cancel')" @click="emit('close', null)" />
        <UButton type="submit" form="digest-form" :label="t('common.save')" />
      </div>
    </template>
  </UModal>
</template>
