<script setup lang="ts">
import { assistantProviderMeta, assistantProviders, type AssistantProvider, type AssistantSettings } from '#shared/assistant'

// The AI assistant tab on /account: the person's own credential per provider
// (an API key, sealed on the server; only its last characters come back) and
// the model. Saving checks the key with the provider first.

const { t, locale } = useI18n()
const toast = useToast()
const showError = useApiError()
const confirm = useConfirm()

const { data: settings } = await useFetch<AssistantSettings>('/api/account/assistant')

const provider = ref<AssistantProvider>(settings.value?.credentials[0]?.provider ?? assistantProviders[0])
const providerItems = assistantProviders.map(p => ({ label: assistantProviderMeta[p].label, value: p }))
const meta = computed(() => assistantProviderMeta[provider.value])
const stored = computed(() => settings.value?.credentials.find(c => c.provider === provider.value))

const apiKey = ref('')
const model = ref(stored.value?.model ?? meta.value.defaultModel)
watch(provider, () => {
  apiKey.value = ''
  model.value = stored.value?.model ?? meta.value.defaultModel
})
const modelItems = computed(() => meta.value.models.map(m => ({ label: m.label, value: m.id })))

const saving = ref(false)
const canSave = computed(() => !!apiKey.value.trim() || (!!stored.value && model.value !== stored.value.model))

async function save() {
  if (!canSave.value) return
  saving.value = true
  try {
    settings.value = await $fetch<AssistantSettings>(`/api/account/assistant/${provider.value}`, {
      method: 'PUT',
      body: { apiKey: apiKey.value.trim() || undefined, model: model.value },
    })
    apiKey.value = ''
    toast.add({ title: t('assistant.settings.saved'), color: 'success' })
  }
  catch (err) { showError(err, t('assistant.settings.saveFailed')) }
  finally { saving.value = false }
}

async function remove() {
  if (!(await confirm({ title: t('assistant.settings.removeTitle'), description: t('assistant.settings.removeHelp'), confirmLabel: t('common.remove'), color: 'error' }))) return
  try {
    settings.value = await $fetch<AssistantSettings>(`/api/account/assistant/${provider.value}`, { method: 'DELETE' })
    toast.add({ title: t('assistant.settings.removed'), color: 'success' })
  }
  catch (err) { showError(err, t('assistant.settings.removeFailed')) }
}
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="font-semibold">
        {{ t('assistant.settings.title') }}
      </h2>
      <p class="text-sm text-muted">
        {{ t('assistant.settings.help') }}
      </p>
    </div>
    <UAlert v-if="settings && !settings.enabled" color="neutral" variant="subtle" icon="i-lucide-power-off" :title="t('assistant.disabled')" />
    <form class="space-y-4 max-w-lg" @submit.prevent="save">
      <UFormField v-if="providerItems.length > 1" :label="t('assistant.settings.provider')">
        <USelect v-model="provider" :items="providerItems" class="w-full" />
      </UFormField>
      <UFormField :label="t('assistant.settings.apiKey')" :help="stored ? t('assistant.settings.storedKey', { hint: stored.hint, date: formatDateTime(stored.updatedAt, locale) }) : undefined">
        <UInput
          v-model="apiKey"
          type="password"
          autocomplete="off"
          :placeholder="stored ? t('assistant.settings.keepKey') : meta.keyPlaceholder"
          class="w-full"
        />
        <template #description>
          {{ t('assistant.settings.keyWhere') }}
          <ULink :to="meta.keyUrl" target="_blank" rel="noopener" class="underline">{{ meta.keyUrl.replace('https://', '') }}</ULink>
        </template>
      </UFormField>
      <UFormField :label="t('assistant.settings.model')">
        <USelect v-model="model" :items="modelItems" class="w-full" />
      </UFormField>
      <div class="flex gap-2">
        <UButton type="submit" :label="t('assistant.settings.save')" :loading="saving" :disabled="!canSave" />
        <UButton v-if="stored" color="error" variant="outline" :label="t('assistant.settings.remove')" @click="remove" />
      </div>
    </form>
    <p class="text-sm text-muted">
      {{ t('assistant.settings.subscriptionNote') }}
    </p>
  </section>
</template>
