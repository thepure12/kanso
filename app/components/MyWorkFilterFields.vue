<script setup lang="ts">
import type { MyWorkOptions } from '#shared/types/myWork'
import { myWorkBuckets, myWorkPeople, type MyWorkPanelConfig } from '#shared/myWork'
import { priorities } from '#shared/types/board'

// The query fields of a My work panel (whose cards, columns, card tags,
// boards, priority, due, done), shared by MyWorkPanelModal and DigestModal.
// Edits the given config in place.
const props = defineProps<{ options: MyWorkOptions }>()
const form = defineModel<MyWorkPanelConfig>({ required: true })
const { t } = useI18n()

const peopleItems = computed(() => myWorkPeople.map(p => ({ label: t(`myWork.people.${p}`), value: p })))
const personItems = computed(() => props.options.people.map(p => ({ label: p.name, value: p.id, ...personItem(p, t('bots.badge')) })))
// Typed names stay selectable even when no board has them (yet).
const columnItems = ref([...new Set([...props.options.columns, ...form.value.columns])])
const tagItems = computed(() => {
  const known = new Map(props.options.tags.map(tag => [tag.name.toLowerCase(), tag]))
  const extra = form.value.tags.filter(n => !known.has(n.toLowerCase())).map(n => ({ name: n, color: '#94a3b8' }))
  return [...props.options.tags, ...extra]
})
const boardItems = computed(() => props.options.boards.map(b => ({ label: b.name, value: b.id })))
const priorityItems = computed(() => [...priorities, 'none' as const].map(p => ({ label: p === 'none' ? t('myWork.panels.noPriority') : t(`priority.${p}`), value: p })))
const dueItems = computed(() => myWorkBuckets.map(b => ({ label: t(`myWork.buckets.${b}`), value: b })))

function addColumn(title: string) {
  const v = title.trim()
  if (!v) return
  if (!columnItems.value.some(c => c.toLowerCase() === v.toLowerCase())) columnItems.value.push(v)
  if (!form.value.columns.some(c => c.toLowerCase() === v.toLowerCase())) form.value.columns.push(v)
}
function addTag(tagName: string) {
  const v = tagName.trim()
  if (v && !form.value.tags.some(n => n.toLowerCase() === v.toLowerCase())) form.value.tags.push(v)
}

const peopleMissing = computed(() => form.value.people === 'people' && !form.value.userIds.length)
</script>

<template>
  <div class="space-y-4">
    <UFormField :label="t('myWork.panels.whose')">
      <USelect v-model="form.people" :items="peopleItems" value-key="value" class="w-full" />
    </UFormField>
    <UFormField v-if="form.people === 'people'" :label="t('myWork.panels.assignedTo')" :error="peopleMissing ? t('myWork.panels.pickPeople') : undefined">
      <USelectMenu v-model="form.userIds" :items="personItems" value-key="value" multiple icon="i-lucide-user" class="w-full" />
    </UFormField>
    <UFormField :label="t('myWork.panels.columns')" :hint="t('myWork.panels.byName')">
      <USelectMenu v-model="form.columns" :items="columnItems" multiple create-item icon="i-lucide-columns-3" :placeholder="t('myWork.panels.anyColumn')" class="w-full" @create="addColumn">
        <template #create-item-label="{ item }">
          {{ t('myWork.panels.useName', { name: item }) }}
        </template>
      </USelectMenu>
    </UFormField>
    <UFormField :label="t('myWork.panels.tags')" :hint="t('myWork.panels.byName')">
      <USelectMenu v-model="form.tags" :items="tagItems" value-key="name" label-key="name" multiple create-item icon="i-lucide-tag" :placeholder="t('myWork.panels.anyTag')" class="w-full" @create="addTag">
        <template #item-leading="{ item }">
          <span class="size-3 rounded-full shrink-0 self-center" :style="{ backgroundColor: item.color }" />
        </template>
        <template #create-item-label="{ item }">
          {{ t('myWork.panels.useName', { name: item }) }}
        </template>
      </USelectMenu>
    </UFormField>
    <UFormField :label="t('myWork.panels.boards')">
      <USelectMenu v-model="form.boardIds" :items="boardItems" value-key="value" multiple icon="i-lucide-kanban" :placeholder="t('myWork.panels.anyBoard')" class="w-full" />
    </UFormField>
    <div class="grid gap-4 sm:grid-cols-2">
      <UFormField :label="t('myWork.panels.priority')">
        <USelectMenu v-model="form.priorities" :items="priorityItems" value-key="value" multiple :search-input="false" icon="i-lucide-flag" :placeholder="t('myWork.panels.any')" class="w-full" />
      </UFormField>
      <UFormField :label="t('myWork.panels.due')">
        <USelectMenu v-model="form.due" :items="dueItems" value-key="value" multiple :search-input="false" icon="i-lucide-calendar" :placeholder="t('myWork.panels.any')" class="w-full" />
      </UFormField>
    </div>
    <USwitch v-model="form.showDone" :label="t('myWork.showDone')" />
  </div>
</template>
