<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'
import type { BoardField, Card, Column, Member, Priority, Tag } from '#shared/types/board'
import { priorities } from '#shared/types/board'

const props = withDefaults(defineProps<{
  /** Shown (filtered) cards in board order. */
  cards: Card[]
  columns: Column[]
  members: Member[]
  tags: Tag[]
  fields: BoardField[]
  canEdit: boolean
  today: string
  /** Cards picked for a bulk action. */
  selectedIds: Set<string>
  /** localStorage key for the column widths (none = not kept). */
  widthsKey?: string
  /** Offers the checkbox column for bulk actions (default on; editors only). */
  selectable?: boolean
}>(), { selectable: true })
const emit = defineEmits<{
  open: [cardId: string]
  move: [card: Card, columnId: string]
  priority: [card: Card, priority: Priority | null]
  select: [cardIds: string[], selected: boolean]
}>()

const UButton = resolveComponent('UButton')
const { t, locale } = useI18n()
const i18n = useI18nContext()

const sort = ref<CardSort | null>(null)
/** Ascending, then descending, then board order. */
function toggleSort(key: CardSortKey) {
  if (sort.value?.key !== key) sort.value = { key, desc: false }
  else if (!sort.value.desc) sort.value = { key, desc: true }
  else sort.value = null
}

function sortHeader(label: string, key: CardSortKey) {
  return () => {
    const active = sort.value?.key === key
    const button = h(UButton, {
      color: 'neutral',
      variant: 'ghost',
      size: 'xs',
      label,
      class: '-mx-2',
      trailingIcon: active ? (sort.value!.desc ? 'i-lucide-arrow-down-wide-narrow' : 'i-lucide-arrow-up-narrow-wide') : 'i-lucide-arrow-up-down',
      'aria-label': active ? t(sort.value!.desc ? 'listView.sortedDesc' : 'listView.sortedAsc', { column: label }) : t('listView.sortBy', { column: label }),
      onClick: () => toggleSort(key),
    })
    return [button, resizeHandle(key, label)]
  }
}

/**
 * Drag handle on the right edge of a header cell (between two columns): drag,
 * arrow keys, double-click or Home to reset. Rendered inside the `relative` th.
 */
function resizeHandle(id: string, label: string) {
  return h('div', {
    'role': 'separator',
    'aria-orientation': 'vertical',
    'tabindex': 0,
    'aria-label': t('listView.resize', { column: label }),
    'aria-valuenow': listWidths.fixed.value ? listWidths.widthOf(id) : undefined,
    'aria-valuemin': LIST_COLUMN_MIN,
    'aria-valuemax': LIST_COLUMN_MAX,
    'title': t('listView.resizeHint'),
    'data-list-resize': id,
    'class': 'absolute inset-y-0 -right-1.5 z-10 w-3 cursor-col-resize touch-none group/resize flex justify-center focus:outline-none',
    'onPointerdown': (e: PointerEvent) => listWidths.startResize(id, e),
    'onDblclick': () => listWidths.resetWidth(id),
    'onKeydown': (e: KeyboardEvent) => listWidths.onResizeKey(id, e),
    'onClick': (e: MouseEvent) => e.stopPropagation(),
  }, [h('span', {
    class: ['w-0.5 my-2.5 rounded-full transition-colors group-hover/resize:bg-primary group-focus-visible/resize:bg-primary', listWidths.resizing.value === id ? 'bg-primary' : 'bg-(--ui-border-accented)'],
  })])
}

const shownFields = computed(() => props.fields.filter(f => f.showOnCard))

// Empty cells return null, not '': an empty string renders no text node on the
// server, so the cell's fragment fails to hydrate.
const baseColumns = computed<TableColumn<Card>[]>(() => [
  ...(props.canEdit && props.selectable ? [{ id: 'select' }] : []),
  { id: 'title', header: sortHeader(t('listView.title'), 'title') },
  { id: 'column', header: sortHeader(t('listView.status'), 'column') },
  { id: 'assignees', header: sortHeader(t('listView.assignees'), 'assignees') },
  { id: 'tags', header: sortHeader(t('listView.tags'), 'tags') },
  { id: 'priority', header: sortHeader(t('listView.priority'), 'priority') },
  { id: 'start', header: sortHeader(t('listView.start'), 'start'), cell: ({ row }) => row.original.startDate ? formatDate(row.original.startDate, locale.value) : null },
  { id: 'due', header: sortHeader(t('listView.due'), 'due') },
  { id: 'estimate', header: sortHeader(t('listView.estimate'), 'estimate'), cell: ({ row }) => row.original.estimate === null ? null : row.original.estimate.toLocaleString(locale.value, { maximumFractionDigits: 2 }) },
  { id: 'time', header: sortHeader(t('listView.time'), 'time'), cell: ({ row }) => row.original.timeMinutes ? formatDuration(row.original.timeMinutes, t) : null },
  { id: 'createdBy', header: sortHeader(t('listView.createdBy'), 'createdBy'), cell: ({ row }) => row.original.createdByName },
  { id: 'created', header: sortHeader(t('listView.created'), 'created'), cell: ({ row }) => new Date(row.original.createdAt).toLocaleDateString(locale.value, { dateStyle: 'medium' }) },
  ...shownFields.value.map((f): TableColumn<Card> => ({
    id: `field:${f.id}`,
    header: sortHeader(f.name, `field:${f.id}`),
    cell: ({ row }) => formatFieldValue(f, row.original.fields[f.id], i18n) ?? null,
  })),
])

// Below Tailwind `md` only the essential columns stay (select, title, status, due).
const narrow = useMediaMatch('(max-width: 767px)')
const essential = new Set(['select', 'title', 'column', 'due'])
const columnVisibility = computed(() => narrow.value
  ? Object.fromEntries(baseColumns.value.flatMap(c => c.id && !essential.has(c.id) ? [[c.id, false]] : []))
  : {})

// Column widths: automatic until someone drags a handle, then fixed for every shown column.
const allColumnIds = computed(() => baseColumns.value.map(c => c.id!))
const shownColumnIds = computed(() => allColumnIds.value.filter(id => (columnVisibility.value as Record<string, boolean>)[id] !== false))
const listWidths = useListColumnWidths(toRef(() => props.widthsKey), allColumnIds)
const fixedWidths = computed(() => listWidths.fixed.value ? fixedListColumnWidths(listWidths.widths.value, shownColumnIds.value) : null)
const tableWidth = computed(() => fixedWidths.value ? Object.values(fixedWidths.value).reduce((a, b) => a + b, 0) : 0)
const tableColumns = computed<TableColumn<Card>[]>(() => baseColumns.value.map((c) => {
  const px = fixedWidths.value?.[c.id!]
  const style = px ? { width: `${px}px` } : undefined
  return { ...c, meta: { class: { th: 'relative' }, style: { th: style, td: style } } }
}))
const tableUi = computed(() => fixedWidths.value
  ? { base: 'table-fixed min-w-0 w-(--list-width)', td: 'py-2 overflow-hidden text-ellipsis' }
  : { td: 'py-2' })

// Grouping: the column (status) or a swimlane grouping.
const groupBy = ref<'column' | GroupBy>('none')
const groupItems = computed(() => [
  ...groupByItems(props.fields, t).slice(0, 1),
  { label: t('listView.status'), value: 'column', icon: 'i-lucide-columns-3' },
  ...groupByItems(props.fields, t).slice(1),
])
watch(() => props.fields, (list) => {
  if (groupBy.value !== 'column' && !isValidGroupBy(groupBy.value, list)) groupBy.value = 'none'
}, { deep: true })

const groups = computed(() => {
  const ctx = { columns: props.columns, members: props.members, tags: props.tags, fields: props.fields }
  const sorted = sortCards(props.cards, sort.value, ctx)
  const by = groupBy.value
  if (by === 'none') return [{ key: 'all', label: '', cards: sorted }]
  if (by === 'column') {
    return props.columns.map(c => ({ key: c.id, label: c.title, cards: sorted.filter(card => card.columnId === c.id) }))
      .filter(g => g.cards.length)
  }
  return buildLanes(sorted, by, ctx, t)
    .map(l => ({ key: l.key, label: l.label, cards: sorted.filter(card => laneKeysOf(card, by, ctx).includes(l.key)) }))
    .filter(g => g.cards.length)
})

/** Header checkbox of a group: all, some (indeterminate) or none of its cards selected. */
function groupSelected(cards: Card[]) {
  const n = cards.filter(c => props.selectedIds.has(c.id)).length
  return n === 0 ? false : n === cards.length ? true : 'indeterminate'
}

const columnItems = computed(() => props.columns.map(c => ({ label: c.title, value: c.id })))
const priorityItems = computed(() => [
  { label: t('common.none'), value: null, icon: 'i-lucide-minus' },
  ...priorities.map(p => ({ label: t(`priority.${p}`), value: p, icon: priorityMeta[p].icon })),
])
/**
 * The priority select's trigger hugs its badge: no chevron (its padding cut the
 * badge off in the narrow Priority column) and no truncation of the value.
 * The menu takes the trigger's width by default, which cut its labels off
 * ("Urg…"), so it grows to fit them.
 */
const priorityTriggerUi = { base: 'px-1 py-0.5', value: 'overflow-visible!', content: 'min-w-fit' }
const columnTitle = (id: string) => props.columns.find(c => c.id === id)?.title ?? ''
const cardTags = (card: Card) => props.tags.filter(t => card.tagIds.includes(t.id))
const assignees = (card: Card) => props.members.filter(m => card.assigneeIds.includes(m.userId))
const dueClass = (card: Card) => {
  const s = card.completedAt ? null : dueStatus(card.dueDate, props.today)
  return s === 'overdue' ? 'text-error font-medium' : s === 'today' || s === 'soon' ? 'text-warning' : ''
}
</script>

<template>
  <div class="flex flex-col gap-4 max-h-full">
    <div class="flex items-center gap-2">
      <USelect v-model="groupBy" :items="groupItems" :icon="groupBy === 'none' ? 'i-lucide-rows-3' : groupItems.find(i => i.value === groupBy)?.icon ?? 'i-lucide-rows-3'" class="w-44" :aria-label="t('listView.groupBy')" />
      <span class="text-sm text-muted">{{ t('listView.cardCount', { n: props.cards.length }, props.cards.length) }}</span>
      <UButton
        v-if="listWidths.fixed.value"
        color="neutral"
        variant="ghost"
        size="xs"
        icon="i-lucide-move-horizontal"
        :label="t('listView.resetWidths')"
        class="ms-auto"
        @click="listWidths.resetAll()"
      />
    </div>
    <!-- Grows with the cards up to the window height, then scrolls; a single table scrolls itself so its header stays visible. -->
    <div class="min-h-0 overflow-y-auto flex flex-col gap-4">
      <section
        v-for="g in groups"
        :key="g.key"
        class="rounded-lg ring ring-default overflow-hidden flex flex-col"
        :class="groups.length === 1 ? 'min-h-0' : 'shrink-0'"
      >
        <h3 v-if="g.label" class="px-4 py-2 text-sm font-medium bg-elevated/60 border-b border-default">
          {{ g.label }} <span class="text-muted font-normal">· {{ g.cards.length }}</span>
        </h3>
        <UTable
          :data="g.cards"
          :columns="tableColumns"
          :column-visibility="columnVisibility"
          :empty="t('listView.noCards')"
          sticky="header"
          class="min-h-0"
          :style="fixedWidths ? { '--list-width': `${tableWidth}px` } : undefined"
          :ui="tableUi"
        >
          <template #select-header>
            <UCheckbox
              :model-value="groupSelected(g.cards)"
              :aria-label="t('listView.selectAll')"
              @update:model-value="v => emit('select', g.cards.map(c => c.id), v === true)"
            />
          </template>
          <template #select-cell="{ row }">
            <UCheckbox
              :model-value="props.selectedIds.has(row.original.id)"
              :aria-label="t('listView.select', { title: row.original.title })"
              @update:model-value="v => emit('select', [row.original.id], v === true)"
            />
          </template>
          <template #title-cell="{ row }">
            <button type="button" class="text-left font-medium hover:underline focus-visible:underline truncate block" :class="[row.original.completedAt && 'line-through text-muted', fixedWidths ? 'max-w-full' : 'max-w-48 sm:max-w-80']" @click="emit('open', row.original.id)">
              {{ row.original.title }}
            </button>
          </template>
          <template #column-cell="{ row }">
            <USelect
              v-if="props.canEdit"
              :model-value="row.original.columnId"
              :items="columnItems"
              size="xs"
              class="w-36 max-w-full"
              :ui="{ content: 'min-w-fit max-w-80' }"
              :aria-label="t('listView.statusOf', { title: row.original.title })"
              @update:model-value="(v: string) => v !== row.original.columnId && emit('move', row.original, v)"
            />
            <span v-else>{{ columnTitle(row.original.columnId) }}</span>
          </template>
          <template #assignees-cell="{ row }">
            <div v-if="assignees(row.original).length" class="flex items-center gap-1.5">
              <UAvatarGroup :max="3" size="2xs">
                <UAvatar v-for="m in assignees(row.original)" :key="m.userId" v-bind="personAvatar(m)" />
              </UAvatarGroup>
              <span class="truncate max-w-40">{{ assignees(row.original).map(m => m.name).join(', ') }}</span>
            </div>
          </template>
          <template #tags-cell="{ row }">
            <div class="flex flex-wrap gap-1 max-w-56">
              <TagChip v-for="t in cardTags(row.original)" :key="t.id" :tag="t" />
            </div>
          </template>
          <template #priority-cell="{ row }">
            <USelect
              v-if="props.canEdit"
              :model-value="row.original.priority"
              :items="priorityItems"
              variant="ghost"
              size="xs"
              :trailing="false"
              class="-mx-1 cursor-pointer"
              :ui="priorityTriggerUi"
              :aria-label="t('listView.priorityOf', { title: row.original.title })"
              @update:model-value="(v: Priority | null) => v !== row.original.priority && emit('priority', row.original, v)"
            >
              <template #default>
                <UBadge
                  v-if="row.original.priority"
                  :color="priorityMeta[row.original.priority].color"
                  variant="subtle"
                  size="sm"
                  :icon="priorityMeta[row.original.priority].icon"
                  :label="t(`priority.${row.original.priority}`)"
                />
                <span v-else class="text-dimmed">{{ t('common.none') }}</span>
              </template>
            </USelect>
            <UBadge
              v-else-if="row.original.priority"
              :color="priorityMeta[row.original.priority].color"
              variant="subtle"
              size="sm"
              :icon="priorityMeta[row.original.priority].icon"
              :label="t(`priority.${row.original.priority}`)"
            />
          </template>
          <template #due-cell="{ row }">
            <span v-if="row.original.dueDate" :class="dueClass(row.original)">{{ formatDate(row.original.dueDate, locale) }}</span>
          </template>
        </UTable>
      </section>
      <p v-if="!groups.length" class="text-sm text-muted text-center py-8">
        {{ t('listView.empty') }}
      </p>
    </div>
  </div>
</template>
