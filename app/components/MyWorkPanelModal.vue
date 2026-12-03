<script setup lang="ts">
import type { MyWorkOptions, MyWorkPanel } from '#shared/types/myWork'
import { emptyMyWorkPanelConfig, MY_WORK_PANEL_NAME_MAX, type MyWorkPanelConfig } from '#shared/myWork'

// Add or edit a My work panel (opened through useOverlay). Closes with the
// name and query, or null when cancelled.
const props = defineProps<{ panel?: MyWorkPanel, options: MyWorkOptions }>()
const emit = defineEmits<{ close: [{ name: string, config: MyWorkPanelConfig } | null] }>()
const { t } = useI18n()

const name = ref(props.panel?.name ?? '')
const form = ref<MyWorkPanelConfig>(structuredClone(toRaw(props.panel?.config) ?? emptyMyWorkPanelConfig()))
const nameError = ref<string>()

function submit() {
  nameError.value = name.value.trim() ? undefined : t('myWork.panels.nameRequired')
  if (nameError.value || !myWorkConfigComplete(form.value)) return
  emit('close', { name: name.value.trim(), config: cleanMyWorkConfig(form.value) })
}
</script>

<template>
  <UModal
    :title="props.panel ? t('myWork.panels.editTitle') : t('myWork.panels.addTitle')"
    :description="t('myWork.panels.hint')"
    :close="false"
    @update:open="(open: boolean) => { if (!open) emit('close', null) }"
  >
    <template #body>
      <form id="my-work-panel-form" class="space-y-4" @submit.prevent="submit">
        <UFormField :label="t('myWork.panels.name')" :error="nameError" required>
          <UInput v-model="name" class="w-full" autofocus :maxlength="MY_WORK_PANEL_NAME_MAX" @update:model-value="nameError = undefined" />
        </UFormField>
        <MyWorkFilterFields v-model="form" :options="props.options" />
      </form>
    </template>
    <template #footer>
      <div class="flex justify-end gap-2 w-full">
        <UButton color="neutral" variant="ghost" :label="t('common.cancel')" @click="emit('close', null)" />
        <UButton type="submit" form="my-work-panel-form" :label="t('common.save')" />
      </div>
    </template>
  </UModal>
</template>
