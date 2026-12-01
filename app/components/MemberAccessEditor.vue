<script setup lang="ts">
import type { BoardAccess, Card, Column, ColumnGroup, MemberAccess, Tag } from '#shared/types/board'

// Edits limits in place: a default access plus per-column-tag, per-column,
// per-card-tag and per-card overrides (none | read | edit). A column: its own
// entry, else the most generous of its column tags, else the default. A card:
// its own entry, else the most generous of its card tags, else its column. Used for one member (MemberAccessModal) and for access
// groups (AccessGroupsModal).
const props = defineProps<{
  columns: Column[]
  cards: Card[]
  tags?: Tag[]
  columnGroups?: ColumnGroup[]
  /** Leave out "Can edit" (viewers and commenters at most read). */
  readOnly?: boolean
  disabled?: boolean
}>()
const access = defineModel<MemberAccess>({ required: true })
const { t } = useI18n()

const INHERIT = 'inherit'
type Choice = BoardAccess | typeof INHERIT

const pickedCard = ref<string | undefined>()

const accessItems = computed(() => (['none', 'read', 'edit'] as const)
  .filter(v => !props.readOnly || v !== 'edit')
  .map(value => ({ label: t(`memberAccess.levels.${value}`), value })))
const inheritItem = computed(() => ({ label: t('memberAccess.inherit', { level: t(`memberAccess.levels.${access.value.defaultAccess}`) }), value: INHERIT }))
const groupItems = computed(() => [inheritItem.value, ...accessItems.value])
// A column in a column tag that has an entry follows the tag instead of the default.
const columnItems = (columnId: string) => {
  const grouped = (props.columnGroups ?? []).some(g => access.value.columnGroups?.[g.id] && g.columnIds.includes(columnId))
  return [grouped ? { label: t('memberAccess.columnTagInherit'), value: INHERIT } : inheritItem.value, ...accessItems.value]
}

function groupChoice(id: string): Choice {
  return access.value.columnGroups?.[id] ?? INHERIT
}
function setGroup(id: string, v: Choice) {
  const columnGroups = { ...access.value.columnGroups }
  if (v === INHERIT) delete columnGroups[id]
  else columnGroups[id] = v
  access.value = { ...access.value, columnGroups }
}

const tagItems = computed(() => [
  { label: t('memberAccess.tagInherit'), value: INHERIT },
  ...accessItems.value,
])

function tagChoice(id: string): Choice {
  return access.value.tags?.[id] ?? INHERIT
}
function setTag(id: string, v: Choice) {
  const tags = { ...access.value.tags }
  if (v === INHERIT) delete tags[id]
  else tags[id] = v
  access.value = { ...access.value, tags }
}

function columnChoice(id: string): Choice {
  return access.value.columns[id] ?? INHERIT
}
function setColumn(id: string, v: Choice) {
  const columns = { ...access.value.columns }
  if (v === INHERIT) delete columns[id]
  else columns[id] = v
  access.value = { ...access.value, columns }
}

// Entries of cards that are not on the board (archived, gone) are not shown, but kept.
const cardEntries = computed(() => Object.entries(access.value.cards)
  .filter(([id]) => props.cards.some(c => c.id === id))
  .map(([id, level]) => ({ id, access: level })))
function setCard(id: string, v: BoardAccess | null) {
  const cards = { ...access.value.cards }
  if (v) cards[id] = v
  else delete cards[id]
  access.value = { ...access.value, cards }
}

const cardTitle = (id: string) => props.cards.find(c => c.id === id)?.title ?? ''
const cardColumn = (id: string) => {
  const card = props.cards.find(c => c.id === id)
  return props.columns.find(c => c.id === card?.columnId)?.title ?? ''
}
const cardItems = computed(() => props.cards
  .filter(c => !(c.id in access.value.cards))
  .map(c => ({ label: c.title, value: c.id, description: props.columns.find(col => col.id === c.columnId)?.title })))

function addCard(id: string | undefined) {
  if (!id) return
  setCard(id, props.readOnly ? 'read' : 'edit')
  nextTick(() => { pickedCard.value = undefined })
}
</script>

<template>
  <div class="space-y-5">
    <UFormField :label="t('memberAccess.default')" :help="t('memberAccess.defaultHelp')">
      <USelect
        :model-value="access.defaultAccess"
        :items="accessItems"
        :disabled="props.disabled"
        class="w-full"
        @update:model-value="(v: BoardAccess) => access = { ...access, defaultAccess: v }"
      />
    </UFormField>

    <section v-if="props.columnGroups?.length" class="space-y-2">
      <h3 class="text-sm font-medium">
        {{ t('memberAccess.columnTags') }}
      </h3>
      <p class="text-xs text-muted">
        {{ t('memberAccess.columnTagsHelp') }}
      </p>
      <div v-for="group in props.columnGroups" :key="group.id" class="flex items-center gap-3">
        <div class="flex-1 min-w-0">
          <span
            class="inline-flex items-center max-w-full rounded px-1.5 py-0.5 text-xs font-medium truncate"
            :class="!group.color && 'bg-accented text-default'"
            :style="group.color ? { backgroundColor: group.color, color: contrastText(group.color) } : undefined"
          >{{ group.name }}</span>
        </div>
        <USelect
          :model-value="groupChoice(group.id)"
          :items="groupItems"
          :disabled="props.disabled"
          size="sm"
          class="w-48"
          :aria-label="group.name"
          @update:model-value="(v: string) => setGroup(group.id, v as Choice)"
        />
      </div>
    </section>

    <section class="space-y-2">
      <h3 class="text-sm font-medium">
        {{ t('memberAccess.columns') }}
      </h3>
      <div v-for="col in props.columns" :key="col.id" class="flex items-center gap-3">
        <span class="flex-1 min-w-0 truncate text-sm">{{ col.title }}</span>
        <USelect
          :model-value="columnChoice(col.id)"
          :items="columnItems(col.id)"
          :disabled="props.disabled"
          size="sm"
          class="w-48"
          :aria-label="col.title"
          @update:model-value="(v: string) => setColumn(col.id, v as Choice)"
        />
      </div>
    </section>

    <section v-if="props.tags?.length" class="space-y-2">
      <h3 class="text-sm font-medium">
        {{ t('memberAccess.tags') }}
      </h3>
      <p class="text-xs text-muted">
        {{ t('memberAccess.tagsHelp') }}
      </p>
      <div v-for="tag in props.tags" :key="tag.id" class="flex items-center gap-3">
        <div class="flex-1 min-w-0">
          <TagChip :tag="tag" />
        </div>
        <USelect
          :model-value="tagChoice(tag.id)"
          :items="tagItems"
          :disabled="props.disabled"
          size="sm"
          class="w-48"
          :aria-label="tag.name"
          @update:model-value="(v: string) => setTag(tag.id, v as Choice)"
        />
      </div>
    </section>

    <section class="space-y-2">
      <h3 class="text-sm font-medium">
        {{ t('memberAccess.cards') }}
      </h3>
      <p class="text-xs text-muted">
        {{ t('memberAccess.cardsHelp') }}
      </p>
      <div v-for="entry in cardEntries" :key="entry.id" class="flex items-center gap-3">
        <div class="flex-1 min-w-0">
          <div class="truncate text-sm">
            {{ cardTitle(entry.id) }}
          </div>
          <div class="truncate text-xs text-muted">
            {{ cardColumn(entry.id) }}
          </div>
        </div>
        <USelect
          :model-value="entry.access"
          :items="accessItems"
          :disabled="props.disabled"
          size="sm"
          class="w-36"
          :aria-label="cardTitle(entry.id)"
          @update:model-value="(v: BoardAccess) => setCard(entry.id, v)"
        />
        <UButton v-if="!props.disabled" color="neutral" variant="ghost" size="sm" icon="i-lucide-x" :aria-label="t('common.remove')" @click="setCard(entry.id, null)" />
      </div>
      <USelectMenu
        v-if="!props.disabled"
        v-model="pickedCard"
        :items="cardItems"
        value-key="value"
        :placeholder="t('memberAccess.addCard')"
        icon="i-lucide-plus"
        class="w-full"
        @update:model-value="addCard"
      />
    </section>
  </div>
</template>
