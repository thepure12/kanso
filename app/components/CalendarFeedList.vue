<script setup lang="ts">
import type { CalendarFeed } from '#shared/types/account'
import type { BoardSummary } from '#shared/types/board'

// Calendar (iCal) feeds on /account (API tokens tab): secret URLs that serve
// the user's dated cards to calendar apps. The URL is shown once, on creation.
const showError = useApiError()
const toast = useToast()
const { t, locale } = useI18n()

const { data: feeds, refresh } = await useFetch<CalendarFeed[]>('/api/account/calendar-feeds', { default: () => [] })

const createOpen = ref(false)
const name = ref('')
const scope = ref<'my-work' | 'board'>('my-work')
const boardId = ref<string | undefined>()
const creating = ref(false)
/** The new feed's URL, shown once. */
const created = ref<string | null>(null)

const scopeItems = computed(() => [
  { label: t('calendarFeeds.myWork'), value: 'my-work', description: t('calendarFeeds.myWorkDescription') },
  { label: t('calendarFeeds.board'), value: 'board', description: t('calendarFeeds.boardDescription') },
])
/** Boards to pick from, loaded when the dialog first asks for them. */
const { data: boards, execute: loadBoards, status: boardsStatus } = useFetch<BoardSummary[]>('/api/boards', { immediate: false, server: false, default: () => [] })
const boardItems = computed(() => boards.value.filter(b => !b.archivedAt).map(b => ({ label: b.name, value: b.id })))
watch(scope, (s) => {
  if (s === 'board' && boardsStatus.value === 'idle') loadBoards()
})
const canCreate = computed(() => !!name.value.trim() && (scope.value === 'my-work' || !!boardId.value))

/** webcal:// opens the system calendar app (Apple Calendar, Outlook) with the subscription. */
const webcalUrl = computed(() => created.value?.replace(/^https?:\/\//, 'webcal://') ?? '')

function openCreate() {
  name.value = t('calendarFeeds.defaultName')
  scope.value = 'my-work'
  boardId.value = undefined
  created.value = null
  createOpen.value = true
}

async function create() {
  creating.value = true
  try {
    const res = await $fetch<CalendarFeed & { url: string }>('/api/account/calendar-feeds', {
      method: 'POST',
      body: { name: name.value.trim(), boardId: scope.value === 'board' ? boardId.value : null },
    })
    created.value = res.url
    await refresh()
  }
  catch (err) { showError(err, t('calendarFeeds.createFailed')) }
  finally { creating.value = false }
}

async function copy() {
  if (!created.value) return
  await navigator.clipboard.writeText(created.value)
  toast.add({ title: t('calendarFeeds.copied'), color: 'success' })
}

async function revoke(feed: CalendarFeed) {
  try {
    await $fetch(`/api/account/calendar-feeds/${feed.id}`, { method: 'DELETE' })
  }
  catch (err) { showError(err, t('calendarFeeds.revokeFailed')) }
  await refresh()
}
</script>

<template>
  <section id="calendar-feeds" class="space-y-2">
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-lg font-medium">
        {{ t('calendarFeeds.title') }}
      </h2>
      <UButton color="neutral" variant="outline" size="sm" icon="i-lucide-plus" :label="t('calendarFeeds.new')" @click="openCreate" />
    </div>
    <p class="text-sm text-muted">
      {{ t('calendarFeeds.help') }}
    </p>
    <ul v-if="feeds.length" class="divide-y divide-default">
      <li v-for="feed in feeds" :key="feed.id" class="flex items-center gap-3 py-3" data-testid="calendar-feed">
        <UIcon name="i-lucide-calendar-sync" class="size-5 text-muted shrink-0" />
        <div class="flex-1 min-w-0">
          <p class="text-sm font-medium">
            {{ feed.name }}
          </p>
          <p class="text-xs text-muted truncate">
            {{ feed.boardId ? (feed.boardName ? t('calendarFeeds.boardFeed', { board: feed.boardName }) : t('calendarFeeds.boardGone')) : t('calendarFeeds.myWork') }}
            · <code>{{ feed.prefix }}…</code>
            · {{ feed.lastUsedAt ? t('tokens.lastUsed', { date: formatDateTime(feed.lastUsedAt, locale) }) : t('tokens.neverUsed') }}
          </p>
        </div>
        <UButton color="neutral" variant="ghost" size="sm" :label="t('tokens.revoke')" @click="revoke(feed)" />
      </li>
    </ul>

    <UModal v-model:open="createOpen" :title="created ? t('calendarFeeds.copyTitle') : t('calendarFeeds.newTitle')">
      <template #body>
        <div v-if="created" class="space-y-3">
          <UAlert
            color="warning"
            variant="subtle"
            icon="i-lucide-triangle-alert"
            :title="t('tokens.onlyOnce')"
            :description="t('calendarFeeds.onlyOnceDescription')"
          />
          <UInput :model-value="created" readonly class="w-full font-mono" data-testid="new-feed-url" @focus="($event.target as HTMLInputElement).select()">
            <template #trailing>
              <UTooltip :text="t('calendarFeeds.copy')">
                <UButton color="neutral" variant="link" size="sm" icon="i-lucide-copy" :aria-label="t('calendarFeeds.copy')" @click="copy" />
              </UTooltip>
            </template>
          </UInput>
          <p class="text-sm text-muted">
            {{ t('calendarFeeds.howTo') }}
          </p>
          <UButton :to="webcalUrl" external color="neutral" variant="outline" size="sm" icon="i-lucide-calendar-plus" :label="t('calendarFeeds.openInApp')" />
        </div>
        <form v-else id="new-calendar-feed" class="space-y-4" @submit.prevent="create">
          <UFormField :label="t('common.name')" :description="t('calendarFeeds.nameHelp')">
            <UInput v-model="name" class="w-full" maxlength="100" required autofocus />
          </UFormField>
          <UFormField :label="t('calendarFeeds.cards')">
            <URadioGroup v-model="scope" :items="scopeItems" />
            <USelectMenu
              v-if="scope === 'board'"
              v-model="boardId"
              :items="boardItems"
              value-key="value"
              :loading="boardsStatus === 'pending'"
              :placeholder="t('calendarFeeds.pickBoard')"
              :aria-label="t('calendarFeeds.pickBoard')"
              class="w-full mt-2"
            />
          </UFormField>
        </form>
      </template>
      <template #footer>
        <div class="flex justify-end gap-2 w-full">
          <UButton v-if="created" :label="t('common.done')" @click="createOpen = false" />
          <template v-else>
            <UButton color="neutral" variant="ghost" :label="t('common.cancel')" @click="createOpen = false" />
            <UButton type="submit" form="new-calendar-feed" :label="t('calendarFeeds.create')" :loading="creating" :disabled="!canCreate" />
          </template>
        </div>
      </template>
    </UModal>
  </section>
</template>
