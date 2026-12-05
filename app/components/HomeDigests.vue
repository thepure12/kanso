<script setup lang="ts">
import type { HomeDigest } from '#shared/digests'

// The digests marked "Show on the home page", each with what its latest run
// held (as on /digests). Nothing is shown when none is marked.
const { t, locale } = useI18n()
const showError = useApiError()

const { data, refresh } = await useFetch<HomeDigest[]>('/api/account/digests/home', { key: 'home-digests', default: () => [] })
const digests = computed(() => data.value ?? [])
const today = ref(isoDate())
const sections = useHomeSections()

async function hide(id: string) {
  try {
    await $fetch(`/api/account/digests/${id}`, { method: 'PATCH', body: { showOnHome: false } })
    await refresh()
  }
  catch (e) {
    showError(e, t('account.settingFailed'))
  }
}
</script>

<template>
  <section v-if="digests.length" data-testid="home-digests">
    <h2 class="text-lg font-semibold mb-4 flex items-center gap-2">
      <HomeSectionToggle :collapsed="sections.isCollapsed('digests')" :label="t('digests.homeTitle')" controls="home-digests" @toggle="sections.toggle('digests')" />
      <UIcon name="i-lucide-newspaper" class="size-5 text-muted" />
      <ULink to="/digests" class="text-highlighted hover:underline">
        {{ t('digests.homeTitle') }}
      </ULink>
    </h2>
    <div v-if="!sections.isCollapsed('digests')" id="home-digests" class="grid gap-4" :class="digests.length > 1 ? 'lg:grid-cols-2' : ''">
      <article v-for="{ digest, run } in digests" :key="digest.id" class="rounded-lg border border-default bg-default" :data-digest-id="digest.id">
        <header class="flex items-center gap-2 border-b border-default px-4 py-2">
          <div class="min-w-0 flex-1">
            <ULink :to="`/digests?digest=${digest.id}`" class="block truncate font-medium text-highlighted hover:underline">
              {{ digest.name }}
            </ULink>
            <p class="text-xs text-muted truncate">
              <template v-if="run">
                {{ t('digests.asOf', { when: formatDateTime(run.createdAt, locale) }) }}
              </template>
              <template v-else>
                {{ t('digests.noRunYet') }}
              </template>
              <template v-if="digest.active && digest.nextRunAt">
                · {{ t('digests.nextUpdate', { when: formatDateTime(digest.nextRunAt, locale) }) }}
              </template>
              <template v-else-if="!digest.active">
                · {{ t('digests.paused') }}
              </template>
            </p>
          </div>
          <UTooltip :text="t('digests.hideFromHome')">
            <UButton icon="i-lucide-eye-off" color="neutral" variant="ghost" size="sm" :aria-label="t('digests.hideFromHome')" @click="hide(digest.id)" />
          </UTooltip>
          <UButton :to="`/digests?digest=${digest.id}`" icon="i-lucide-arrow-right" color="neutral" variant="ghost" size="sm" :aria-label="t('digests.open')" />
        </header>
        <div class="max-h-96 overflow-y-auto p-4">
          <DigestRunView v-if="run" :content="run.content" :today="today" />
          <p v-else class="text-sm text-muted">
            {{ digest.active && digest.nextRunAt ? t('digests.firstUpdate', { when: formatDateTime(digest.nextRunAt, locale) }) : t('digests.pausedDescription') }}
          </p>
        </div>
      </article>
    </div>
  </section>
</template>
