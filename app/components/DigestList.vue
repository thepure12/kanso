<script setup lang="ts">
import { DigestModal } from '#components'
import { DIGESTS_MAX, type Digest, type DigestInput } from '#shared/digests'
import type { MyWorkOptions } from '#shared/types/myWork'

// The user's digests on /account (Notifications tab): list, add, edit,
// switch on/off, delete. `changed` lets the page reload the account (whether
// email notifications reach a digest). Also shown on /digests in a slideover
// (`embedded`: no link to that page; `startAdding` opens the add dialog).
const props = defineProps<{ embedded?: boolean, startAdding?: boolean }>()
const emit = defineEmits<{ changed: [] }>()
const { t, locale } = useI18n()
const i18n = useI18nContext()
const overlay = useOverlay()
const confirm = useConfirm()
const showError = useApiError()

const { data, refresh } = await useFetch<Digest[]>('/api/account/digests', { key: 'account-digests', default: () => [] })
const digests = computed(() => data.value ?? [])
const localZone = ref<string>()
onMounted(() => {
  localZone.value = browserTimeZone()
  if (props.startAdding && digests.value.length < DIGESTS_MAX) edit()
})

function describe(d: Digest) {
  const parts = [describeDigestSchedule(d, i18n, localZone.value)]
  const sections = [
    d.cards ? t('account.digests.cards') : null,
    d.includeNotifications ? t('account.digests.notifications') : null,
    d.includeDue ? t('account.digests.due') : null,
    d.activity ? t('account.digests.activity') : null,
  ].filter(Boolean)
  parts.push(sections.join(', '))
  if (!d.sendEmail) parts.push(t('account.digests.appOnly'))
  if (d.showOnHome) parts.push(t('account.digests.onHome'))
  return parts.join(' · ')
}

// Choices for the card list editor, loaded when the dialog first opens.
let options: MyWorkOptions | null = null
async function edit(digest?: Digest) {
  try {
    options ??= await $fetch<MyWorkOptions>('/api/my-work/options')
  }
  catch (e) {
    showError(e)
    return
  }
  const result = await overlay.create(DigestModal, { destroyOnClose: true }).open({ digest, options }).result as DigestInput | null
  if (!result) return
  try {
    if (digest) await $fetch(`/api/account/digests/${digest.id}`, { method: 'PATCH', body: result })
    else await $fetch('/api/account/digests', { method: 'POST', body: result })
    await refresh()
    emit('changed')
  }
  catch (e) {
    showError(e, t('account.digests.saveFailed'))
  }
}

async function setActive(digest: Digest, active: boolean) {
  try {
    await $fetch(`/api/account/digests/${digest.id}`, { method: 'PATCH', body: { active } })
    await refresh()
    emit('changed')
  }
  catch (e) {
    showError(e, t('account.settingFailed'))
  }
}

async function remove(digest: Digest) {
  const ok = await confirm({
    title: t('account.digests.deleteTitle', { name: digest.name }),
    confirmLabel: t('common.delete'),
    color: 'error',
  })
  if (!ok) return
  try {
    await $fetch(`/api/account/digests/${digest.id}`, { method: 'DELETE' })
    await refresh()
    emit('changed')
  }
  catch (e) {
    showError(e)
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-start justify-between gap-4">
      <div>
        <h2 v-if="!embedded" class="text-lg font-medium">
          {{ t('account.digests.title') }}
        </h2>
        <p class="text-sm text-muted">
          {{ t('account.digests.description') }}
          <ULink v-if="!embedded" to="/digests" class="text-primary">
            {{ t('account.digests.viewAll') }}
          </ULink>
        </p>
      </div>
      <UButton
        icon="i-lucide-plus"
        :label="t('account.digests.add')"
        :disabled="digests.length >= DIGESTS_MAX"
        class="shrink-0"
        @click="edit()"
      />
    </div>
    <p v-if="!digests.length" class="text-sm text-muted">
      {{ t('account.digests.empty') }}
    </p>
    <ul v-else class="divide-y divide-default rounded-md border border-default">
      <li v-for="d in digests" :key="d.id" class="flex items-center gap-3 p-3">
        <USwitch :model-value="d.active" :aria-label="t('account.digests.active')" @update:model-value="(v: boolean) => setActive(d, v)" />
        <div class="min-w-0 flex-1">
          <p class="font-medium truncate">
            {{ d.name }}
          </p>
          <p class="text-sm text-muted">
            {{ describe(d) }}
          </p>
          <p v-if="d.active && d.nextRunAt" class="text-xs text-dimmed">
            {{ t('account.digests.next', { when: formatDateTime(d.nextRunAt, locale) }) }}
          </p>
        </div>
        <UTooltip :text="t('account.digests.view')">
          <UButton icon="i-lucide-eye" color="neutral" variant="ghost" :to="`/digests?digest=${d.id}`" :aria-label="t('account.digests.view')" />
        </UTooltip>
        <UButton icon="i-lucide-pencil" color="neutral" variant="ghost" :aria-label="t('common.edit')" @click="edit(d)" />
        <UButton icon="i-lucide-trash-2" color="neutral" variant="ghost" :aria-label="t('common.delete')" @click="remove(d)" />
      </li>
    </ul>
  </section>
</template>
