<script setup lang="ts">
import { groupDigestActivity, type DigestRunContent } from '#shared/digests'

// What one digest run held (/digests): its card list, unread notifications and
// cards due soon, worded in the reader's language. Sections the digest did not
// ask for are null and left out.
const props = defineProps<{ content: DigestRunContent, today: string }>()
const { t, locale } = useI18n()
const i18n = useI18nContext()
const { user } = useUserSession()

const cardLink = (boardId: string, cardId: string) => `/boards/${boardId}?card=${cardId}`
const empty = computed(() => !props.content.items?.length && !props.content.due?.length && !props.content.cards?.length && !props.content.activity?.entries.length)
const activityBoards = computed(() => groupDigestActivity(props.content.activity?.entries ?? []))
</script>

<template>
  <div class="space-y-6">
    <UEmpty v-if="empty" icon="i-lucide-check-check" :title="t('digests.nothing')" :description="t('digests.nothingDescription')" />

    <section v-if="content.cards?.length" class="space-y-2" data-section="cards">
      <h2 class="text-sm font-semibold text-muted">
        {{ t('account.digests.cards') }}
      </h2>
      <ul class="divide-y divide-default rounded-md border border-default">
        <li v-for="c in content.cards" :key="c.cardId">
          <NuxtLink :to="cardLink(c.boardId, c.cardId)" class="flex items-center gap-2 px-3 py-2 text-sm hover:bg-elevated/50">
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
        </li>
      </ul>
    </section>

    <section v-if="content.items?.length" class="space-y-2" data-section="items">
      <h2 class="text-sm font-semibold text-muted">
        {{ t('account.digests.notifications') }}
      </h2>
      <ul class="divide-y divide-default rounded-md border border-default">
        <li v-for="(n, i) in content.items" :key="i">
          <NuxtLink :to="cardLink(n.boardId, n.cardId)" class="block px-3 py-2 text-sm hover:bg-elevated/50">
            <span class="block font-medium truncate">{{ n.cardTitle }}</span>
            <span class="block">{{ actorLabel(n.actorName, n, i18n) }} {{ describeNotification(n, i18n, user?.id) }}</span>
            <span class="block text-xs text-muted">{{ n.boardName }} · {{ formatDateTime(n.createdAt, locale) }}</span>
          </NuxtLink>
        </li>
      </ul>
    </section>

    <section v-if="content.due?.length" class="space-y-2" data-section="due">
      <h2 class="text-sm font-semibold text-muted">
        {{ t('account.digests.due') }}
      </h2>
      <ul class="divide-y divide-default rounded-md border border-default">
        <li v-for="(d, i) in content.due" :key="i">
          <NuxtLink :to="cardLink(d.boardId, d.cardId)" class="flex items-center gap-2 px-3 py-2 text-sm hover:bg-elevated/50">
            <UIcon name="i-lucide-calendar-clock" :class="d.dueDate < today ? 'text-error' : 'text-warning'" class="size-4 shrink-0" />
            <span class="truncate flex-1">{{ d.cardTitle }}</span>
            <span class="text-xs text-muted truncate max-w-40">{{ d.boardName }}</span>
            <span class="text-xs shrink-0" :class="d.dueDate < today ? 'text-error' : 'text-muted'">{{ formatDate(d.dueDate, locale) }}</span>
          </NuxtLink>
        </li>
      </ul>
    </section>

    <section v-if="content.activity?.entries.length" class="space-y-2" data-section="activity">
      <h2 class="text-sm font-semibold text-muted">
        {{ t('account.digests.activity') }}
      </h2>
      <div v-for="b in activityBoards" :key="b.boardId" class="space-y-1">
        <NuxtLink :to="`/boards/${b.boardId}`" class="text-xs font-medium text-muted hover:underline">
          {{ b.boardName }}
        </NuxtLink>
        <ul class="divide-y divide-default rounded-md border border-default">
          <li v-for="c in b.cards" :key="c.cardId">
            <NuxtLink :to="cardLink(b.boardId, c.cardId)" class="block px-3 py-2 text-sm hover:bg-elevated/50">
              <span class="block font-medium truncate">{{ c.cardTitle }}</span>
              <span v-for="(e, i) in c.entries" :key="i" class="flex gap-2">
                <span class="min-w-0 flex-1">{{ actorLabel(e.actorName, e, i18n) }} {{ describeActivity(e, i18n) }}</span>
                <span class="text-xs text-muted shrink-0">{{ formatDateTime(e.createdAt, locale) }}</span>
              </span>
            </NuxtLink>
          </li>
        </ul>
      </div>
      <p v-if="content.activity.more" class="text-xs text-muted">
        {{ t('digests.activityMore', { count: content.activity.more }, content.activity.more) }}
      </p>
    </section>
  </div>
</template>
