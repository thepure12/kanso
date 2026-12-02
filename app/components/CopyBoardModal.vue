<script setup lang="ts">
import type { TeamSummary } from '#shared/types/board'
import { boardCopyNeeds, defaultBoardCopyInclude, type BoardCopyInclude, type BoardCopyPart } from '#shared/boardCopy'

const props = defineProps<{ boardId: string, boardName: string, teamId: string | null }>()
const open = defineModel<boolean>('open', { required: true })
const showError = useApiError()
const { t, te } = useI18n()

// Loaded the first time the dialog opens, not with every board page.
const { data: teams, status: teamsStatus, execute: loadTeams } = useFetch<TeamSummary[]>('/api/teams', { default: () => [], lazy: true, server: false, immediate: false })
const teamItems = computed(() => [
  { label: t('copyBoard.personal'), value: null },
  ...teams.value.filter(t => t.role === 'owner' || t.role === 'editor').map(t => ({ label: t.name, value: t.id })),
])

const form = reactive({ name: '', teamId: null as string | null })
const include = reactive<BoardCopyInclude>({ ...defaultBoardCopyInclude })
watch(open, (isOpen) => {
  if (!isOpen) return
  if (teamsStatus.value === 'idle') loadTeams()
  Object.assign(form, { name: t('copyBoard.defaultName', { name: props.boardName }), teamId: props.teamId })
  Object.assign(include, defaultBoardCopyInclude)
}, { immediate: true })

const groups: { key: string, parts: BoardCopyPart[] }[] = [
  { key: 'cards', parts: ['cards', 'templates', 'assignees', 'checklists'] },
  { key: 'setup', parts: ['tags', 'fields', 'columnGroups', 'assigneeGroups', 'buttons', 'columnRules', 'appearance'] },
  { key: 'people', parts: ['members'] },
]
/** A part whose base parts are all off has nothing to copy. */
function unavailable(part: BoardCopyPart) {
  const needs = boardCopyNeeds[part]
  return !!needs && !needs.some(n => include[n])
}
function partDescription(part: BoardCopyPart) {
  const key = `copyBoard.parts.${part}.description`
  return te(key) ? t(key) : undefined
}

const copying = ref(false)
async function copy() {
  if (!form.name.trim()) return
  copying.value = true
  try {
    const board = await api<{ id: string }>(`/api/boards/${props.boardId}/copy`, { method: 'POST', body: { ...form, name: form.name.trim(), include: { ...include } } })
    open.value = false
    await navigateTo(`/boards/${board.id}`)
  }
  catch (err) { showError(err, t('copyBoard.failed')) }
  finally { copying.value = false }
}
</script>

<template>
  <UModal v-model:open="open" :title="t('copyBoard.title')" :description="t('copyBoard.description')">
    <template #body>
      <form class="space-y-4" @submit.prevent="copy">
        <UFormField :label="t('common.name')" required>
          <UInput v-model="form.name" class="w-full" autofocus />
        </UFormField>
        <UFormField :label="t('copyBoard.team')">
          <USelect v-model="form.teamId" :items="teamItems" class="w-full" />
        </UFormField>
        <fieldset v-for="group in groups" :key="group.key" class="space-y-2">
          <legend class="mb-2 text-sm font-medium">{{ t(`copyBoard.groups.${group.key}`) }}</legend>
          <UCheckbox
            v-for="part in group.parts"
            :key="part"
            v-model="include[part]"
            :data-part="part"
            :disabled="unavailable(part)"
            :label="t(`copyBoard.parts.${part}.label`)"
            :description="partDescription(part)"
          />
        </fieldset>
        <div class="flex justify-end gap-2">
          <UButton color="neutral" variant="ghost" :label="t('common.cancel')" @click="open = false" />
          <UButton type="submit" :label="t('copyBoard.copy')" :loading="copying" />
        </div>
      </form>
    </template>
  </UModal>
</template>
