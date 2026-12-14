<script setup lang="ts">
import { VueDraggable, type SortableEvent } from 'vue-draggable-plus'
import type { Card, Column } from '#shared/types/board'
import type { BoardButton } from '#shared/buttons'
import { pageBackgroundStyle } from '#shared/boardBackgrounds'
import { CARD_TITLE_MAX } from '#shared/cards'
import { sumCardTokens } from '#shared/tokenUsage'

// One column of a board on its own page (/boards/:id/lists/:columnId), with its own layout:
// a wide list of larger cards, a grid or a table. A top-level route although the file sits
// under pages/boards/[id]/ (nuxt.config.ts hoists it), so the board page needs no <NuxtPage>.
// Loads the whole board through useBoard, so live updates, undo, permissions and the card
// dialog work as on the board.
const route = useRoute()
const id = route.params.id as string
const columnId = route.params.columnId as string
const { t, locale } = useI18n()
const i18n = useI18nContext()
const toast = useToast()
const boardTabs = useBoardTabs()

const {
  board, error, columns, assigneeGroups, buttons, lists, tags, fields, automations, scheduledActions,
  archived, offline, canEdit, isOwner, limited, canEditCard, canCommentOn, canAddToColumn, dragging, remoteVersion,
  editColumn, setColumnAppearance, sortColumnByPriority, addColumnRule, deleteColumnRule,
  addAutomation, updateAutomation, deleteAutomation, addScheduledAction, deleteScheduledAction,
  addCard, updateCard, setCardCounts, cardLinkChanged, archiveCard, setCardCompleted, snoozeCard, deleteCard,
  cardMoved, moveCard, addTag, updateTag, setFieldValue, updateButton, runButton, setButtonOnCard, saveAsTemplate,
  recurrences, setRecurrence, deleteRecurrence, undo, redo,
} = await useBoard(id)

if (error.value) {
  boardTabs.forget(id)
  throw createError({ statusCode: error.value.statusCode ?? 404, statusMessage: t('board.notFound'), fatal: true })
}

const column = computed(() => columns.value.find(c => c.id === columnId) ?? null)
// An unknown or deleted column falls back to the whole board.
watch(column, (col) => {
  if (col) return
  if (import.meta.client) toast.add({ title: t('columnPage.gone'), color: 'warning' })
  navigateTo(`/boards/${id}`, { replace: true })
}, { immediate: true })

useHead({ title: () => column.value && board.value ? `${column.value.title} · ${board.value.name}` : t('board.title') })

const base = basePath()
const bgStyle = computed(() => pageBackgroundStyle(board.value?.background, id, base, board.value?.accent))
const backed = computed(() => !!bgStyle.value)
useBoardAccent(() => board.value?.accent)

// Layout: personal, for every column page (localStorage, loaded after mount).
const layout = ref<ColumnPageLayout>('list')
onMounted(() => {
  try { layout.value = parseColumnPageLayout(localStorage.getItem(columnPageLayoutKey)) }
  catch { /* storage unavailable */ }
})
watch(layout, (v) => {
  try {
    if (v === 'list') localStorage.removeItem(columnPageLayoutKey)
    else localStorage.setItem(columnPageLayoutKey, v)
  }
  catch { /* storage unavailable */ }
})
const layoutIcons: Record<ColumnPageLayout, string> = { list: 'i-lucide-rows-3', grid: 'i-lucide-layout-grid', table: 'i-lucide-table' }
const layoutItems = computed(() => columnPageLayouts.map(v => ({ label: t(`columnPage.layouts.${v}`), value: v, icon: layoutIcons[v] })))

// Cards of the column, filtered as on the board. Who can drag gets every card mounted
// (filtered-out ones carry HIDDEN_CLASS), so Sortable's indexes match the full list.
const allCards = computed(() => Object.values(lists.value).flat())
const columnList = computed(() => lists.value[columnId] ?? [])
const filter = ref(emptyFilter())
watch(fields, (list) => {
  for (const fieldId of Object.keys(filter.value.fields)) {
    if (!list.some(f => f.id === fieldId && isFilterableField(f))) delete filter.value.fields[fieldId]
  }
}, { deep: true })
const filtering = computed(() => isFilterActive(filter.value))
const today = ref(isoDate())
let dayTimer: ReturnType<typeof setInterval> | undefined
onMounted(() => { dayTimer = setInterval(() => { today.value = isoDate() }, 60_000) })
onBeforeUnmount(() => clearInterval(dayTimer))
// Completed cards hidden as on the board (the board's setting or this column's; personal).
const hideCompleted = useHideCompleted(id, computed(() => columns.value.map(c => c.id)))
const visibleCards = computed(() => columnList.value.filter(c => !hideCompleted.hides(c) && matchesFilter(c, filter.value, today.value, assigneeGroups.value)))
const visibleIds = computed(() => new Set(visibleCards.value.map(c => c.id)))
const completedHidden = computed(() => columnList.value.filter(c => hideCompleted.hides(c)).length)
// The table offers no bulk selection here.
const noneSelected = new Set<string>()
const dragDisabled = computed(() => !canEdit.value && !limited.value)
const mountedCards = computed(() => filtering.value && dragDisabled.value ? visibleCards.value : columnList.value)
function cardClass(card: Card) {
  const classes = []
  if (!visibleIds.value.has(card.id)) classes.push(HIDDEN_CLASS)
  if (!canEditCard(card)) classes.push('card-locked')
  return classes.join(' ') || undefined
}
const blockedIds = computed(() => blockedCardIds(allCards.value, columns.value))
const blockingIds = computed(() => blockingCardIds(allCards.value, columns.value))
const cardButtons = computed(() => buttons.value.filter(b => b.scope === 'card'))
const manageableCardButtons = computed(() => cardButtons.value.filter(b => !b.shared || canEdit.value))
const sharedCardButtons = computed(() => cardButtons.value.filter(b => b.shared))
const showError = useApiError()
async function setButtonColumns(button: BoardButton, columnIds: string[] | null) {
  try { await updateButton(button, { columnIds }) }
  catch (err) { showError(err, t('buttons.errors.save')) }
}

function onDragStart() { dragging.value = true }
function onDragEnd() { dragging.value = false }
// Runs after vue-draggable-plus has updated the bound list.
function onDrop(e: SortableEvent) {
  nextTick(() => cardMoved(columnId, e.newIndex!))
}

// Header figures: as on the board's column header, over the shown cards.
const wipState = computed(() => {
  const col = column.value
  if (!col?.wipLimit) return null
  const count = columnList.value.length
  return count > col.wipLimit ? 'over' : count === col.wipLimit ? 'full' : 'ok'
})
const points = computed(() => {
  const estimates = visibleCards.value.filter(c => c.estimate !== null).map(c => c.estimate!)
  return estimates.length ? Number(estimates.reduce((a, b) => a + b, 0).toFixed(2)) : null
})
const minutes = computed(() => visibleCards.value.reduce((sum, c) => sum + c.timeMinutes, 0))
// Token usage: board owners only, unless turned off in the board menu (personal, all boards).
const columnTokensOn = useColumnTokens()
onMounted(loadColumnTokens)
const tokens = computed(() => board.value?.role === 'owner' && columnTokensOn.value ? sumCardTokens(visibleCards.value) : null)

// The open card, by id (reloads replace the card objects). ?card= opens one and follows the open card.
const editingCardId = ref<string | null>(null)
const editingCard = computed(() => editingCardId.value ? allCards.value.find(c => c.id === editingCardId.value) ?? null : null)
const cardOpen = computed({ get: () => !!editingCard.value, set: (v) => { if (!v) editingCardId.value = null } })
function openCardFromQuery() {
  const card = route.query.card
  if (typeof card !== 'string' || card === editingCardId.value) return
  editingCardId.value = card
  if (editingCard.value) return
  editingCardId.value = null
  toast.add({ title: t('board.cardMissing'), color: 'warning' })
  setCardQuery(null)
}
function setCardQuery(cardId: string | null) {
  if ((route.query.card ?? null) === cardId) return
  navigateTo({ query: { ...route.query, card: cardId ?? undefined } }, { replace: true })
}
onMounted(() => {
  openCardFromQuery()
  watch(() => editingCard.value?.id ?? null, setCardQuery)
})
watch(() => route.query.card, openCardFromQuery)
function openLinkedCard(cardId: string) {
  if (!allCards.value.some(c => c.id === cardId)) {
    toast.add({ title: t('board.cardArchived'), color: 'warning' })
    return
  }
  editingCardId.value = cardId
}
const cardLink = computed(() => editingCard.value && import.meta.client
  ? `${window.location.origin}${base}/boards/${id}?card=${editingCard.value.id}`
  : undefined)

// Column dialogs (editors), as in the board's column menu.
const editOpen = ref(false)
const colourOpen = ref(false)
const rulesOpen = ref(false)
const automationsOpen = ref(false)
const automationsCardId = ref<string | null>(null)
const automationsCard = computed(() => automationsCardId.value ? allCards.value.find(c => c.id === automationsCardId.value) ?? null : null)
function openAutomations(cardId: string | null = null) {
  automationsCardId.value = cardId
  automationsOpen.value = true
}
const cardAutomationCount = (cardId: string) =>
  automations.value.filter(a => a.cardId === cardId).length + scheduledActions.value.filter(s => s.cardId === cardId).length

const columnWatch = useColumnWatch()
const columnMenu = computed(() => {
  const back = [
    { label: t('board.column.showBoard'), icon: 'i-lucide-square-kanban', to: `/boards/${id}` },
    ...(column.value ? [columnWatch.menuItem(board.value, column.value, offline.value)] : []),
  ]
  const display = [{
    label: t('board.column.hideCompleted'),
    icon: 'i-lucide-circle-check',
    type: 'checkbox' as const,
    checked: hideCompleted.inColumn(columnId),
    disabled: hideCompleted.board.value,
    onUpdateChecked: (on: boolean) => hideCompleted.setColumn(columnId, on),
  }]
  if (!canEdit.value || !column.value) return [back, display]
  return [back, display, [
    { label: t('board.column.edit'), icon: 'i-lucide-pencil', onSelect: () => { editOpen.value = true } },
    { label: t('board.column.colour'), icon: 'i-lucide-palette', onSelect: () => { colourOpen.value = true } },
    { label: t('board.column.rules'), icon: 'i-lucide-zap', onSelect: () => { rulesOpen.value = true } },
    { label: t('board.column.automations'), icon: 'i-lucide-timer', onSelect: () => openAutomations() },
    { label: t('board.column.sortPriority'), icon: 'i-lucide-arrow-down-wide-narrow', disabled: columnList.value.length < 2, onSelect: () => sortColumnByPriority(column.value!) },
  ]]
})

async function addCardAndOpen(title: string, open: boolean) {
  const card = await addCard(columnId, title)
  if (!card) return
  await nextTick()
  document.querySelector(`[data-card-id="${card.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  if (open) editingCardId.value = card.id
}

const filters = useTemplateRef<{ focus: () => void }>('filters')
const cardAdd = useTemplateRef<{ open: () => void }>('cardAdd')
defineShortcuts({
  '/': () => { if (!dialogOpen()) filters.value?.focus() },
  'n': () => { if (canAddToColumn(columnId) && !dialogOpen()) cardAdd.value?.open() },
  'meta_z': () => { undo() },
  'meta_shift_z': () => { redo() },
})

const headerStyle = (col: Column) => col.color ? { backgroundColor: col.color, color: contrastText(col.color) } : undefined
</script>

<template>
  <div v-if="board && column" class="flex-1 flex flex-col min-h-0" :style="bgStyle">
    <div class="sm:sticky sm:top-(--ui-header-height) z-20" :class="backed ? 'bg-default/85 backdrop-blur-sm' : 'bg-default/75 backdrop-blur'">
      <BoardTabs :active-id="id" />
      <div class="flex flex-wrap items-center gap-x-1 gap-y-2 sm:gap-3 px-2 sm:px-6 py-2 sm:py-2.5 border-b border-default">
        <UTooltip :text="t('board.column.showBoard')">
          <UButton :to="`/boards/${id}`" icon="i-lucide-arrow-left" color="neutral" variant="ghost" :aria-label="t('board.column.showBoard')" />
        </UTooltip>
        <div class="min-w-0 max-sm:flex-1 flex items-center gap-1.5 text-base sm:text-lg">
          <ULink :to="`/boards/${id}`" class="text-muted hover:underline truncate shrink-[2]">
            {{ board.name }}
          </ULink>
          <span class="text-dimmed" aria-hidden="true">/</span>
          <h1 class="font-semibold truncate rounded-md" :class="column.color && 'px-2'" :style="headerStyle(column)">
            {{ column.title }}
          </h1>
        </div>
        <UBadge v-if="archived" color="warning" variant="subtle" icon="i-lucide-archive" :label="t('board.archivedBadge')" />
        <UBadge v-else-if="limited" color="warning" variant="subtle" icon="i-lucide-shield" :label="t('memberAccess.limitedBadge')" />
        <UBadge v-else-if="!canEdit" color="neutral" variant="subtle" icon="i-lucide-eye" :label="t('board.viewOnly')" />
        <div class="ms-auto flex items-center gap-2 min-w-0">
          <BoardFilters
            ref="filters"
            v-model="filter"
            class="min-w-0"
            :tags="tags"
            :fields="fields"
            :members="board.members"
            :assignee-groups="assigneeGroups"
            :shown="visibleCards.length"
            :total="columnList.length"
          />
          <UTabs v-model="layout" :items="layoutItems" :content="false" size="sm" class="hidden sm:flex" :aria-label="t('columnPage.layoutLabel')" />
          <USelect v-model="layout" :items="layoutItems" :icon="layoutIcons[layout]" class="sm:hidden shrink-0" :aria-label="t('columnPage.layoutLabel')" />
          <UDropdownMenu :items="columnMenu" :content="{ align: 'end' }">
            <UButton icon="i-lucide-ellipsis" color="neutral" variant="ghost" :aria-label="t('board.column.actions')" />
          </UDropdownMenu>
        </div>
      </div>
    </div>

    <div class="flex-1 min-h-0 p-3 sm:p-6">
      <div class="mx-auto flex flex-col gap-4" :class="layout === 'list' ? 'max-w-3xl' : 'max-w-7xl'">
        <!-- Column header: description and figures. -->
        <section class="flex flex-col gap-2" :class="backed && 'bg-default/90 backdrop-blur-sm rounded-lg p-3 sm:p-4'">
          <MarkdownText v-if="column.description" :text="column.description" class="text-sm" />
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted" data-testid="column-stats">
            <span class="inline-flex items-center gap-1 tabular-nums">
              <UIcon name="i-lucide-layers" class="size-4 shrink-0" />
              {{ filtering ? t('columnPage.cardsShown', { shown: visibleCards.length, count: columnList.length }) : t('columnPage.cardCount', { count: columnList.length }, columnList.length) }}
            </span>
            <UTooltip v-if="column.wipLimit" :text="wipState === 'over' ? t('board.column.overWip', { limit: column.wipLimit }) : t('board.column.wip', { limit: column.wipLimit })">
              <UBadge
                :color="wipState === 'over' ? 'error' : wipState === 'full' ? 'warning' : 'neutral'"
                :variant="wipState === 'over' ? 'solid' : 'soft'"
                size="sm"
                icon="i-lucide-gauge"
                :label="t('columnPage.wip', { count: columnList.length, limit: column.wipLimit })"
              />
            </UTooltip>
            <span v-if="points !== null" class="inline-flex items-center gap-1 tabular-nums">
              <UIcon name="i-lucide-sigma" class="size-4 shrink-0" />{{ formatPoints(points, i18n) }}
            </span>
            <span v-if="minutes" class="inline-flex items-center gap-1 tabular-nums">
              <UIcon name="i-lucide-timer" class="size-4 shrink-0" />{{ t('board.column.timeLogged', { time: formatDuration(minutes, t) }) }}
            </span>
            <UTooltip v-if="tokens" :text="columnTokensText(tokens, filtering, t, locale)">
              <span class="inline-flex items-center gap-1 tabular-nums" data-testid="column-tokens">
                <UIcon name="i-lucide-cpu" class="size-4 shrink-0" />{{ formatTokens(tokens.count, locale) }}
              </span>
            </UTooltip>
            <span v-if="columnWatch.watching(board, columnId)" class="inline-flex items-center gap-1" data-testid="column-watching">
              <UIcon name="i-lucide-bell-ring" class="size-4 shrink-0" />{{ t('board.column.watchingHint') }}
            </span>
            <span v-if="completedHidden" class="inline-flex items-center gap-1 tabular-nums" data-testid="completed-hidden">
              <UIcon name="i-lucide-eye-off" class="size-4 shrink-0" />{{ t('board.column.completedHidden', { count: completedHidden }, completedHidden) }}
            </span>
            <component
              :is="canEdit ? 'button' : 'span'"
              v-if="column.rules.length"
              :type="canEdit ? 'button' : undefined"
              class="inline-flex items-center gap-1 tabular-nums"
              :class="canEdit && 'cursor-pointer hover:text-default hover:underline'"
              @click="canEdit && (rulesOpen = true)"
            >
              <UIcon name="i-lucide-zap" class="size-4 shrink-0" />{{ t('board.column.ruleCount', { count: column.rules.length }, column.rules.length) }}
            </component>
          </div>
        </section>

        <div v-if="layout === 'table'" :class="backed && 'bg-default/95 rounded-lg p-2 sm:p-3'">
          <LazyBoardListView
            :cards="visibleCards"
            :columns="columns"
            :members="board.members"
            :tags="tags"
            :fields="fields"
            :can-edit="canEdit"
            :selectable="false"
            :today="today"
            :selected-ids="noneSelected"
            :widths-key="`kanban:column-page:list-widths:${id}`"
            @open="cardId => editingCardId = cardId"
            @move="(card, toColumnId) => moveCard(card, toColumnId)"
            @priority="(card, priority) => updateCard(card, { priority })"
          />
        </div>
        <template v-else>
          <VueDraggable
            v-model="lists[columnId]!"
            :disabled="dragDisabled"
            :animation="150"
            :delay="200"
            :delay-on-touch-only="true"
            :touch-start-threshold="5"
            filter=".card-title-edit, .card-locked"
            :prevent-on-filter="false"
            ghost-class="opacity-40"
            :class="layout === 'grid' ? 'grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] items-start' : 'flex flex-col gap-2'"
            data-testid="column-cards"
            @start="onDragStart"
            @end="onDragEnd"
            @update="onDrop"
          >
            <BoardCard
              v-for="card in mountedCards"
              :key="card.id"
              :class="cardClass(card)"
              :data-card-id="card.id"
              :card="card"
              :tags="tags"
              :fields="fields"
              :members="board.members"
              :can-edit="canEditCard(card)"
              :selectable="false"
              :today="today"
              :blocked="blockedIds.has(card.id)"
              :blocking="blockingIds.has(card.id)"
              :buttons="cardButtons"
              :button-align="board.buttonAlign"
              excerpt
              @open="editingCardId = card.id"
              @delete="deleteCard(card)"
              @rename="title => updateCard(card, { title })"
              @complete="value => setCardCompleted(card, value)"
              @run-button="b => runButton(b, card)"
            />
          </VueDraggable>
          <p v-if="!visibleCards.length" class="text-sm text-muted text-center py-6" :class="backed && 'bg-default/90 rounded-lg'">
            {{ filtering && columnList.length ? t('columnPage.noMatch') : completedHidden ? t('board.column.completedHidden', { count: completedHidden }, completedHidden) : t('columnPage.empty') }}
          </p>
        </template>
        <div v-if="canAddToColumn(columnId)" :class="[layout === 'grid' ? 'max-w-sm' : '', backed && 'bg-default/90 rounded-lg p-1']">
          <InlineAdd ref="cardAdd" :label="t('board.addCard')" :placeholder="t('board.cardTitle')" :maxlength="CARD_TITLE_MAX" openable @add="addCardAndOpen" />
        </div>
      </div>
    </div>

    <LazyCardModal
      v-if="editingCard"
      v-model:open="cardOpen"
      :card="editingCard"
      :members="board.members"
      :assignee-groups="assigneeGroups"
      :tags="tags"
      :fields="fields"
      :cards="allCards"
      :columns="columns"
      :can-edit="canEditCard(editingCard)"
      :can-comment="canCommentOn(editingCard)"
      :can-create-tags="canEdit"
      :can-repeat="canEdit"
      :recurrence="recurrences.find(r => r.templateId === editingCard!.id) ?? null"
      :move-column-ids="limited ? columns.filter(c => canAddToColumn(c.id)).map(c => c.id) : undefined"
      :is-owner="isOwner && !archived"
      :can-react="!archived && !offline"
      :create-tag="addTag"
      :remote-version="remoteVersion"
      :link="cardLink"
      :matrix="board.matrix"
      :automation-count="cardAutomationCount(editingCard.id)"
      :buttons="cardButtons"
      :button-align="board.buttonAlign"
      @update-tag="updateTag"
      @save="patch => updateCard(editingCard!, patch)"
      @counts="counts => setCardCounts(editingCard!, counts)"
      @archive="archiveCard(editingCard!)"
      @snooze="until => snoozeCard(editingCard!, until)"
      @complete="value => setCardCompleted(editingCard!, value)"
      @delete="deleteCard(editingCard!)"
      @save-template="withAssignees => saveAsTemplate(editingCard!, withAssignees)"
      @set-recurrence="input => setRecurrence(editingCard!, input)"
      @delete-recurrence="deleteRecurrence(editingCard!)"
      @open-card="openLinkedCard"
      @link="(link, added) => cardLinkChanged(editingCard!, link, added)"
      @set-field="(field, value) => setFieldValue(editingCard!, field, value)"
      @move="toColumnId => moveCard(editingCard!, toColumnId)"
      @automations="openAutomations(editingCard!.id)"
      @run-button="b => runButton(b, editingCard!)"
      @button-on-card="(b, on) => setButtonOnCard(b, editingCard!, on)"
    />
    <LazyColumnEditModal v-if="editOpen" v-model:open="editOpen" :column="column" @save="value => editColumn(column!, value)" />
    <LazyColumnColorModal
      v-if="colourOpen"
      v-model:open="colourOpen"
      :title="column.title"
      :color="column.color"
      :outline="column.outline"
      :board-outline="board.columnOutline"
      @save="value => setColumnAppearance(column!, value)"
    />
    <LazyColumnRulesModal
      v-if="rulesOpen"
      v-model:open="rulesOpen"
      :column="column"
      :tags="tags"
      :members="board.members"
      :cards="columnList"
      :buttons="manageableCardButtons"
      :rule-buttons="sharedCardButtons"
      :column-ids="columns.map(c => c.id)"
      @add="(rule, applyToExisting) => addColumnRule(column!, rule, applyToExisting)"
      @delete="rule => deleteColumnRule(column!, rule)"
      @button-columns="setButtonColumns"
    />
    <LazyBoardAutomationsModal
      v-if="automationsOpen"
      v-model:open="automationsOpen"
      :automations="automations"
      :tags="tags"
      :columns="columns"
      :column-id="automationsCardId ? null : columnId"
      :cards="allCards"
      :card="automationsCard"
      :scheduled-actions="scheduledActions"
      :can-edit="canEdit"
      @add="addAutomation"
      @update="updateAutomation"
      @delete="deleteAutomation"
      @schedule="action => automationsCard && addScheduledAction(automationsCard, action)"
      @unschedule="deleteScheduledAction"
      @skip="skip => automationsCard && updateCard(automationsCard, { skipAutomations: skip })"
    />
  </div>
</template>
