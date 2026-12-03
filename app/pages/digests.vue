<script setup lang="ts">
import type { Digest, DigestRun, DigestRunSummary } from '#shared/digests'

// The user's digests in the app: what each held at its latest run (at the
// digest's times, or by hand with "Update now"), plus the earlier kept runs.
// ?digest=<id> picks the digest, ?run=<id> an earlier run.
const { t, locale } = useI18n()
const i18n = useI18nContext()
const route = useRoute()
const router = useRouter()
useHead({ title: () => t('digests.title') })

const { data: digestData, error: digestsError, refresh: refreshDigests } = await useFetch<Digest[]>('/api/account/digests', { key: 'account-digests', default: () => [] })
const digests = computed(() => digestData.value ?? [])

const digestId = computed({
  get: () => {
    const q = route.query.digest
    return digests.value.find(d => d.id === q)?.id ?? digests.value[0]?.id
  },
  set: (id: string | undefined) => { router.replace({ query: { ...route.query, digest: id, run: undefined } }) },
})
const digest = computed(() => digests.value.find(d => d.id === digestId.value) ?? null)
const runId = computed({
  get: () => typeof route.query.run === 'string' ? route.query.run : 'latest',
  set: (id: string) => { router.replace({ query: { ...route.query, run: id === 'latest' ? undefined : id } }) },
})

const { data: runs, refresh: refreshRuns } = await useFetch<DigestRunSummary[]>(() => `/api/account/digests/${digestId.value}/runs`, {
  immediate: !!digestId.value, watch: [digestId], default: () => [],
})
const { data: run, status: runStatus, error: runError, refresh: refreshRun } = await useFetch<DigestRun>(() => `/api/account/digests/${digestId.value}/runs/${runId.value}`, {
  immediate: !!digestId.value, watch: [digestId, runId],
})
const noRunYet = computed(() => runError.value?.statusCode === 404 && runId.value === 'latest')

// "Update now": a run built at once (POST .../runs), shown in the app only;
// the schedule and the next mail stay as they were.
const showError = useApiError()
const toast = useToast()
const updating = ref(false)
async function updateNow() {
  const id = digestId.value
  if (!id || updating.value) return
  updating.value = true
  try {
    await $fetch<DigestRun>(`/api/account/digests/${id}/runs`, { method: 'POST' })
    if (digestId.value !== id) return
    // Changing the run refetches it through the watch; else refetch by hand.
    if (runId.value === 'latest') await Promise.all([refreshRun(), refreshRuns()])
    else {
      runId.value = 'latest'
      await refreshRuns()
    }
    toast.add({ title: t('digests.updated'), color: 'success', icon: 'i-lucide-check' })
  }
  catch (err) {
    showError(err, t('digests.updateFailed'))
  }
  finally {
    updating.value = false
  }
}

// Whether the digest's latest run is also shown on the home page.
const savingHome = ref(false)
async function setShowOnHome(value: boolean) {
  if (!digest.value) return
  savingHome.value = true
  try {
    await $fetch(`/api/account/digests/${digest.value.id}`, { method: 'PATCH', body: { showOnHome: value } })
    await refreshDigests()
  }
  catch (e) {
    showError(e, t('account.settingFailed'))
  }
  finally {
    savingHome.value = false
  }
}

// "Manage digests": the list from /account in a slideover, so digests are
// added, edited, paused and deleted here. It shares the `account-digests`
// fetch with this page, so its changes show at once. Picking a digest there
// (eye button) closes it.
const managing = ref(false)
const startAdding = ref(false)
function manage(add = false) {
  startAdding.value = add
  managing.value = true
}
watch(() => route.query.digest, () => { managing.value = false })

const localZone = ref<string>()
const today = ref(isoDate())
onMounted(() => { localZone.value = browserTimeZone() })

const digestItems = computed(() => digests.value.map(d => ({ label: d.name, value: d.id })))
const runItems = computed(() => (runs.value ?? []).map((r, i) => ({
  label: i === 0 ? t('digests.latestRun', { when: formatDateTime(r.createdAt, locale.value) }) : formatDateTime(r.createdAt, locale.value),
  value: i === 0 ? 'latest' : r.id,
  icon: r.emailed ? 'i-lucide-mail' : undefined,
})))
</script>

<template>
  <UContainer class="py-8 space-y-6 max-w-4xl">
    <div class="flex flex-wrap items-center gap-3">
      <UIcon name="i-lucide-newspaper" class="size-6 text-muted" />
      <div class="me-auto">
        <h1 class="text-2xl font-semibold">
          {{ t('digests.title') }}
        </h1>
        <p class="text-sm text-muted">
          {{ t('digests.description') }}
        </p>
      </div>
    </div>

    <UAlert v-if="digestsError" color="error" variant="subtle" icon="i-lucide-circle-alert" :title="t('digests.loadFailed')" />
    <UEmpty
      v-else-if="!digests.length" icon="i-lucide-newspaper" :title="t('digests.empty')" :description="t('digests.emptyDescription')"
      :actions="[{ label: t('account.digests.add'), icon: 'i-lucide-plus', onClick: () => manage(true) }]"
    />

    <template v-else-if="digest">
      <div class="flex flex-wrap items-center gap-2">
        <USelect v-model="digestId" :items="digestItems" size="sm" class="w-56" :aria-label="t('digests.digest')" />
        <USelect v-if="runItems.length > 1" v-model="runId" :items="runItems" size="sm" class="w-64" :aria-label="t('digests.run')" />
        <USwitch :model-value="digest.showOnHome" :loading="savingHome" :label="t('digests.showOnHome')" size="sm" class="ms-auto" @update:model-value="(v: boolean) => setShowOnHome(v)" />
        <UButton
          icon="i-lucide-refresh-cw" color="neutral" variant="outline" size="sm"
          :label="t('digests.updateNow')" :loading="updating" @click="updateNow"
        />
        <UButton icon="i-lucide-settings" color="neutral" variant="outline" size="sm" :label="t('digests.manage')" @click="manage()" />
      </div>

      <div class="space-y-1 text-sm text-muted">
        <p>
          {{ describeDigestSchedule(digest, i18n, localZone) }}
          · <UBadge :label="digest.sendEmail ? t('digests.byEmail') : t('account.digests.appOnly')" :icon="digest.sendEmail ? 'i-lucide-mail' : 'i-lucide-monitor'" color="neutral" variant="subtle" size="sm" />
          <UBadge v-if="!digest.active" :label="t('digests.paused')" color="warning" variant="subtle" size="sm" class="ms-1" />
        </p>
        <p v-if="run">
          {{ t('digests.asOf', { when: formatDateTime(run.createdAt, locale) }) }}
          <template v-if="digest.active && digest.nextRunAt && runId === 'latest'">
            · {{ t('digests.nextUpdate', { when: formatDateTime(digest.nextRunAt, locale) }) }}
          </template>
        </p>
      </div>

      <UEmpty
        v-if="noRunYet" icon="i-lucide-clock"
        :title="t('digests.noRunYet')"
        :description="digest.active && digest.nextRunAt ? t('digests.firstUpdate', { when: formatDateTime(digest.nextRunAt, locale) }) : t('digests.pausedDescription')"
      />
      <UAlert v-else-if="runError" color="error" variant="subtle" icon="i-lucide-circle-alert" :title="t('digests.loadFailed')" />
      <USkeleton v-else-if="!run || runStatus === 'pending'" class="h-32" />
      <DigestRunView v-else :content="run.content" :today="today" />
    </template>

    <USlideover v-model:open="managing" :title="t('digests.manage')">
      <template #body>
        <Suspense>
          <DigestList embedded :start-adding="startAdding" />
          <template #fallback>
            <USkeleton class="h-32" />
          </template>
        </Suspense>
      </template>
    </USlideover>
  </UContainer>
</template>
