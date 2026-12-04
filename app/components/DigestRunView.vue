<script setup lang="ts">
import { groupDigestActivity, newestDigestActivity, type DigestRunContent } from '#shared/digests'

// What one digest run held (/digests): its card list, unread notifications and
// cards due soon, worded in the reader's language. Sections the digest did not
// ask for are null and left out.
// A plain click on a card opens it here in a dialog (its board loads in
// ViewCardDialog; the row catches the click before the link does).
// Ctrl/Cmd/Shift/middle clicks follow the link, and each row's arrow button
// goes to the card on its board.
const props = defineProps<{ content: DigestRunContent, today: string }>()
const { t, locale } = useI18n()
const i18n = useI18nContext()
const { user } = useUserSession()
const toast = useToast()

const cardLink = (boardId: string, cardId: string) => `/boards/${boardId}?card=${cardId}`

const openCard = ref<{ boardId: string, cardId: string } | null>(null)
function openHere(event: MouseEvent, boardId: string, cardId: string) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  if ((event.target as Element | null)?.closest('[data-open-board]')) return
  event.preventDefault()
  openCard.value = { boardId, cardId }
}
function cardMissing() {
  toast.add({ title: t('digests.cardMissing'), description: t('digests.cardMissingDescription'), color: 'warning' })
}
const empty = computed(() => !props.content.items?.length && !props.content.due?.length && !props.content.cards?.length && !props.content.activity?.entries.length)
const activityBoards = computed(() => groupDigestActivity(props.content.activity?.entries ?? []))
// Board activity grouped by card, or as one list newest first (personal, useDigestActivityOrder).
const activityOrder = useDigestActivityOrder()
onMounted(loadDigestActivityOrder)
const activityNewest = computed(() => activityOrder.value === 'newest' ? newestDigestActivity(props.content.activity?.entries ?? []) : [])
const activityOrderItems = computed(() => [
  { value: 'card' as const, label: t('digests.activityByCard'), icon: 'i-lucide-layers' },
  { value: 'newest' as const, label: t('digests.activityNewest'), icon: 'i-lucide-arrow-down-wide-narrow' },
])
</script>

<template>
  <div class="space-y-6">
    <UEmpty v-if="empty" icon="i-lucide-check-check" :title="t('digests.nothing')" :description="t('digests.nothingDescription')" />

    <section v-if="content.cards?.length" class="space-y-2" data-section="cards">
      <h2 class="text-sm font-semibold text-muted">
        {{ t('account.digests.cards') }}
      </h2>
      <ul class="divide-y divide-default rounded-md border border-default">
        <li v-for="c in content.cards" :key="c.cardId" class="group flex items-center" @click.capture="openHere($event, c.boardId, c.cardId)">
          <NuxtLink :to="cardLink(c.boardId, c.cardId)" class="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-sm hover:bg-elevated/50">
            <span class="min-w-0 flex-1">
              <span class="block truncate font-medium">{{ c.cardTitle }}</span>
              <span class="block truncate text-xs text-muted">{{ c.boardName }} · {{ c.columnTitle }}</span>
            </span>
            <UBadge
              v-if="c.priority" :color="priorityMeta[c.priority].color" variant="subtle" size="sm"
              :icon="priorityMeta[c.priority].icon" :label="t(`priority.${c.priority}`)" class="shrink-0"
            />
            <span v-if="c.dueDate" class="text-xs shrink-0" :class="c.dueDate < today ? 'text-error' : 'text-muted'">{{ formatDate(c.dueDate, locale) }}</span>
          </NuxtLink>
          <DigestBoardLink :to="cardLink(c.boardId, c.cardId)" />
        </li>
      </ul>
    </section>

    <section v-if="content.items?.length" class="space-y-2" data-section="items">
      <h2 class="text-sm font-semibold text-muted">
        {{ t('account.digests.notifications') }}
      </h2>
      <ul class="divide-y divide-default rounded-md border border-default">
        <li v-for="(n, i) in content.items" :key="i" class="group flex items-center" @click.capture="openHere($event, n.boardId, n.cardId)">
          <NuxtLink :to="cardLink(n.boardId, n.cardId)" class="block min-w-0 flex-1 px-3 py-2 text-sm hover:bg-elevated/50">
            <span class="block font-medium truncate">{{ n.cardTitle }}</span>
            <span class="block">{{ actorLabel(n.actorName, n, i18n) }} {{ describeNotification(n, i18n, user?.id) }}</span>
            <span class="block text-xs text-muted">{{ n.boardName }} · {{ formatDateTime(n.createdAt, locale) }}</span>
          </NuxtLink>
          <DigestBoardLink :to="cardLink(n.boardId, n.cardId)" />
        </li>
      </ul>
    </section>

    <section v-if="content.due?.length" class="space-y-2" data-section="due">
      <h2 class="text-sm font-semibold text-muted">
        {{ t('account.digests.due') }}
      </h2>
      <ul class="divide-y divide-default rounded-md border border-default">
        <li v-for="(d, i) in content.due" :key="i" class="group flex items-center" @click.capture="openHere($event, d.boardId, d.cardId)">
          <NuxtLink :to="cardLink(d.boardId, d.cardId)" class="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-sm hover:bg-elevated/50">
            <UIcon name="i-lucide-calendar-clock" :class="d.dueDate < today ? 'text-error' : 'text-warning'" class="size-4 shrink-0" />
            <span class="truncate flex-1">{{ d.cardTitle }}</span>
            <span class="text-xs text-muted truncate max-w-40">{{ d.boardName }}</span>
            <span class="text-xs shrink-0" :class="d.dueDate < today ? 'text-error' : 'text-muted'">{{ formatDate(d.dueDate, locale) }}</span>
          </NuxtLink>
          <DigestBoardLink :to="cardLink(d.boardId, d.cardId)" />
        </li>
      </ul>
    </section>

    <section v-if="content.activity?.entries.length" class="space-y-2" data-section="activity">
      <div class="flex items-center justify-between gap-2">
        <h2 class="text-sm font-semibold text-muted">
          {{ t('account.digests.activity') }}
        </h2>
        <UFieldGroup size="xs" role="radiogroup" :aria-label="t('digests.activityOrder')">
          <UButton
            v-for="o in activityOrderItems" :key="o.value"
            role="radio" :aria-checked="activityOrder === o.value" :data-order="o.value"
            :color="activityOrder === o.value ? 'primary' : 'neutral'" :variant="activityOrder === o.value ? 'soft' : 'ghost'"
            :icon="o.icon" :aria-label="o.label"
            @click="setDigestActivityOrder(o.value)"
          >
            <span class="hidden sm:inline">{{ o.label }}</span>
          </UButton>
        </UFieldGroup>
      </div>
      <ul v-if="activityOrder === 'newest'" class="divide-y divide-default rounded-md border border-default" data-order-list="newest">
        <li v-for="(e, i) in activityNewest" :key="i" class="group flex items-center" @click.capture="openHere($event, e.boardId, e.cardId)">
          <NuxtLink :to="cardLink(e.boardId, e.cardId)" class="block min-w-0 flex-1 px-3 py-2 text-sm hover:bg-elevated/50">
            <span class="flex gap-2">
              <span class="min-w-0 flex-1 truncate font-medium">{{ e.cardTitle }}</span>
              <span class="text-xs text-muted shrink-0">{{ formatDateTime(e.createdAt, locale) }}</span>
            </span>
            <span class="block">{{ actorLabel(e.actorName, e, i18n) }} {{ describeActivity(e, i18n) }}</span>
            <span v-if="e.detail" class="my-1 block border-l-2 border-default pl-2 text-muted whitespace-pre-line break-words" data-detail>{{ e.detail }}</span>
            <span class="block truncate text-xs text-muted">{{ e.boardName }}</span>
          </NuxtLink>
          <DigestBoardLink :to="cardLink(e.boardId, e.cardId)" />
        </li>
      </ul>
      <div v-for="b in activityOrder === 'card' ? activityBoards : []" :key="b.boardId" class="space-y-1">
        <NuxtLink :to="`/boards/${b.boardId}`" class="text-xs font-medium text-muted hover:underline">
          {{ b.boardName }}
        </NuxtLink>
        <ul class="divide-y divide-default rounded-md border border-default">
          <li v-for="c in b.cards" :key="c.cardId" class="group flex items-center" @click.capture="openHere($event, b.boardId, c.cardId)">
            <NuxtLink :to="cardLink(b.boardId, c.cardId)" class="block min-w-0 flex-1 px-3 py-2 text-sm hover:bg-elevated/50">
              <span class="block font-medium truncate">{{ c.cardTitle }}</span>
              <template v-for="(e, i) in c.entries" :key="i">
                <span class="flex gap-2">
                  <span class="min-w-0 flex-1">{{ actorLabel(e.actorName, e, i18n) }} {{ describeActivity(e, i18n) }}</span>
                  <span class="text-xs text-muted shrink-0">{{ formatDateTime(e.createdAt, locale) }}</span>
                </span>
                <span v-if="e.detail" class="my-1 block border-l-2 border-default pl-2 text-muted whitespace-pre-line break-words" data-detail>{{ e.detail }}</span>
              </template>
            </NuxtLink>
            <DigestBoardLink :to="cardLink(b.boardId, c.cardId)" />
          </li>
        </ul>
      </div>
      <p v-if="content.activity.more" class="text-xs text-muted">
        {{ t('digests.activityMore', { count: content.activity.more }, content.activity.more) }}
      </p>
    </section>

    <Suspense v-if="openCard">
      <LazyViewCardDialog
        :key="`${openCard.boardId}:${openCard.cardId}`" :board-id="openCard.boardId" :card-id="openCard.cardId"
        @missing="cardMissing" @close="openCard = null"
      />
    </Suspense>
  </div>
</template>
