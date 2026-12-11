<script setup lang="ts">
import { priorities, type AssigneeGroup, type BoardField, type Member, type Tag } from '#shared/types/board'

const props = defineProps<{
  tags: Tag[]
  fields: BoardField[]
  members: Member[]
  assigneeGroups?: AssigneeGroup[]
  /** Boards to filter by (custom views over several boards); the picker shows with two or more. */
  boards?: { id: string, name: string }[]
  shown: number
  total: number
}>()
const filter = defineModel<CardFilter>({ required: true })
/** Picked boards (ids of `boards`); empty = all. */
const boardIds = defineModel<string[]>('boardIds', { default: () => [] })
const { t } = useI18n()

const boardFilter = computed(() => (props.boards?.length ?? 0) > 1)
const active = computed(() => isFilterActive(filter.value) || !!boardIds.value.length)
// Filters set in the panel (the search box sits outside it).
const panelCount = computed(() => {
  const f = filter.value
  return [boardIds.value.length, f.tagIds.length, f.assigneeIds.length, f.priorities.length, f.due !== 'any', ...Object.values(f.fields).map(v => v.length)]
    .filter(Boolean).length
})

// The search box stays collapsed to an icon until opened (click or `/`), and
// collapses again when it loses focus while empty. On phones it only shows
// while focused, laid over the whole toolbar row; with text it collapses to
// a highlighted icon.
const search = useTemplateRef<{ inputRef: HTMLInputElement | null }>('search')
const searchOpen = ref(!!filter.value.text)
const mobile = useIsMobile()
const focused = ref(false)
const showSearch = computed(() => searchOpen.value && (!mobile.value || focused.value))
async function openSearch() {
  searchOpen.value = true
  focused.value = true
  await nextTick()
  search.value?.inputRef?.focus()
}
function onSearchBlur() {
  focused.value = false
  if (!filter.value.text.trim()) searchOpen.value = false
}
function onSearchEscape() {
  filter.value.text = ''
  searchOpen.value = false
  search.value?.inputRef?.blur()
}
watch(() => filter.value.text, v => { if (v) searchOpen.value = true })
defineExpose({ focus: openSearch })

const memberItems = computed(() => [
  { label: t('filters.unassigned'), value: 'none', icon: 'i-lucide-user-x' },
  // A group matches cards assigned to anyone in it.
  ...(props.assigneeGroups ?? []).map(g => ({ label: g.name, value: assigneeGroupKey(g.id), icon: 'i-lucide-users' })),
  ...props.members.map(m => ({ label: m.name, value: m.userId, ...personItem(m, t('bots.badge')) })),
])
const priorityItems = computed(() => [
  ...priorities.map(p => ({ label: t(`priority.${p}`), value: p, icon: priorityMeta[p].icon })),
  { label: t('filters.noPriority'), value: 'none', icon: 'i-lucide-minus' },
])
// Select and checkbox fields, with values as in fieldFilterKey.
const fieldFilters = computed(() => props.fields.filter(isFilterableField).map(f => ({
  field: f,
  items: f.kind === 'checkbox'
    ? [{ label: t('filters.checked'), value: 'true', color: undefined }, { label: t('filters.notChecked'), value: 'none', color: undefined }]
    : [...f.options.map(o => ({ label: o.label, value: o.id, color: o.color as string | undefined })), { label: t('filters.noValue'), value: 'none', color: undefined }],
})))
// Resets what the panel sets; the search text stays.
function clearPanel() {
  filter.value = { ...emptyFilter(), text: filter.value.text }
  boardIds.value = []
}
function clearAll() {
  filter.value = emptyFilter()
  boardIds.value = []
}
function setFieldFilter(fieldId: string, keys: string[]) {
  filter.value = { ...filter.value, fields: { ...filter.value.fields, [fieldId]: keys } }
}

const dueItems = computed(() => (['any', 'overdue', 'today', 'week', 'none', 'started', 'upcoming'] as const)
  .map(value => ({ label: t(`filters.due.${value}`), value })))
</script>

<template>
  <!-- The group never wraps inside. From sm up the page lets it grow into the toolbar's
       free space, and the open search box takes that space (up to max-w-96). -->
  <div class="flex flex-wrap sm:flex-nowrap items-center gap-2 max-sm:min-w-max">
    <UPopover :content="{ align: 'start' }">
      <UButton icon="i-lucide-list-filter" color="neutral" :variant="panelCount ? 'soft' : 'outline'" :aria-label="t('filters.button')">
        <span class="hidden sm:inline group-data-c2/tb:hidden">{{ t('filters.button') }}</span>
        <template v-if="panelCount" #trailing>
          <UBadge :label="String(panelCount)" size="sm" variant="solid" />
        </template>
      </UButton>
      <template #content>
        <div class="p-4 w-[min(18rem,calc(100vw-2rem))] flex flex-col gap-3">
          <UFormField v-if="boardFilter" :label="t('filters.boards')">
            <USelectMenu
              v-model="boardIds"
              :items="props.boards"
              value-key="id"
              label-key="name"
              multiple
              :placeholder="t('filters.any')"
              icon="i-lucide-square-kanban"
              class="w-full"
              data-testid="filter-boards"
            />
          </UFormField>
          <UFormField :label="t('filters.tags')">
            <USelectMenu
              v-model="filter.tagIds"
              :items="props.tags"
              value-key="id"
              label-key="name"
              multiple
              :placeholder="t('filters.any')"
              icon="i-lucide-tag"
              class="w-full"
              :search-input="false"
            >
              <template #item-leading="{ item }">
                <span class="size-3 rounded-full shrink-0 self-center" :style="{ backgroundColor: item.color }" />
              </template>
            </USelectMenu>
          </UFormField>
          <UFormField :label="t('filters.assignees')">
            <USelectMenu v-model="filter.assigneeIds" :items="memberItems" value-key="value" multiple :placeholder="t('filters.any')" icon="i-lucide-user" class="w-full" />
          </UFormField>
          <UFormField :label="t('filters.priority')">
            <USelectMenu v-model="filter.priorities" :items="priorityItems" value-key="value" multiple :placeholder="t('filters.any')" icon="i-lucide-flag" class="w-full" :search-input="false" />
          </UFormField>
          <UFormField :label="t('filters.dueLabel')">
            <USelect v-model="filter.due" :items="dueItems" icon="i-lucide-calendar" class="w-full" />
          </UFormField>
          <UFormField v-for="{ field, items } in fieldFilters" :key="field.id" :label="field.name">
            <USelectMenu
              :model-value="filter.fields[field.id] ?? []"
              :items="items"
              value-key="value"
              multiple
              :placeholder="t('filters.any')"
              :icon="fieldKindMeta[field.kind].icon"
              class="w-full"
              :search-input="false"
              @update:model-value="(keys: string[]) => setFieldFilter(field.id, keys)"
            >
              <template #item-leading="{ item }">
                <span v-if="item.color" class="size-3 rounded-full shrink-0 self-center" :style="{ backgroundColor: item.color }" />
              </template>
            </USelectMenu>
          </UFormField>
          <UButton
            v-if="panelCount"
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="sm"
            class="self-end"
            :label="t('filters.clearPanel')"
            @click="clearPanel"
          />
        </div>
      </template>
    </UPopover>
    <!-- Phones: absolute over the toolbar row (the page's row is relative). -->
    <UInput
      v-if="showSearch"
      ref="search"
      v-model="filter.text"
      icon="i-lucide-search"
      :placeholder="t('filters.search')"
      class="max-sm:absolute max-sm:inset-x-0 max-sm:top-0 max-sm:z-10 sm:w-32 sm:grow sm:max-w-96"
      :aria-label="t('filters.search')"
      @focus="focused = true"
      @blur="onSearchBlur"
      @keydown.esc="onSearchEscape"
    >
      <template v-if="filter.text" #trailing>
        <UButton size="xs" color="neutral" variant="link" icon="i-lucide-x" class="-me-1" :aria-label="t('filters.clearSearch')" @mousedown.prevent @click="onSearchEscape" />
      </template>
    </UInput>
    <UTooltip v-else :text="filter.text.trim() ? `${t('filters.search')}: ${filter.text.trim()}` : t('filters.search')">
      <UButton
        icon="i-lucide-search"
        :color="filter.text.trim() ? 'primary' : 'neutral'"
        :variant="filter.text.trim() ? 'soft' : 'ghost'"
        :aria-label="t('filters.search')"
        @click="openSearch"
      />
    </UTooltip>
    <template v-if="active">
      <span class="text-sm text-muted whitespace-nowrap">
        <span class="hidden sm:inline group-data-c1/tb:hidden">{{ t('filters.shown', { shown: props.shown, total: props.total }, props.total) }}</span>
        <!-- Short on phones and in a compacted toolbar (data-c1); the full wording stays for screen readers. -->
        <span class="sm:hidden group-data-c1/tb:inline" aria-hidden="true">{{ props.shown }}/{{ props.total }}</span>
        <span class="sr-only sm:hidden group-data-c1/tb:inline">{{ t('filters.shown', { shown: props.shown, total: props.total }, props.total) }}</span>
      </span>
      <!-- While the search box shows, its own x clears the text; this one is for the other filters. -->
      <UButton v-if="panelCount || !showSearch" size="sm" color="neutral" variant="ghost" icon="i-lucide-x" :aria-label="t('common.clear')" @click="clearAll">
        <span class="hidden sm:inline group-data-c1/tb:hidden">{{ t('common.clear') }}</span>
      </UButton>
    </template>
  </div>
</template>
