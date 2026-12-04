<script setup lang="ts">
import { VueDraggable, type SortableEvent } from 'vue-draggable-plus'
import { DRAG_COUNT_ATTR, setStackDragImage, type Point } from '~/utils/dragStack'
import type { DropdownMenuItem } from '@nuxt/ui'
import type { AccessGroup, BulkCardAction, Card, Column, MemberAccess, SavedView } from '#shared/types/board'
import type { BoardMatrixRoom } from '#shared/types/matrix'
import type { BoardButton } from '#shared/buttons'
import { pageBackgroundStyle } from '#shared/boardBackgrounds'
import { columnOutlineStyle, effectiveColumnOutline } from '#shared/columnOutline'
import { CARD_TITLE_MAX } from '#shared/cards'
import type { CardBox } from '~/utils/cardFocus'
import { AUTOPLAY_DEFAULT, AUTOPLAY_MAX, AUTOPLAY_MIN, type CarouselSpot } from '~/utils/carouselColumns'
import type { BoardSettingsSection } from '~/utils/boardSettings'
import type { QuickEditMode } from '~/utils/shortcuts'

const route = useRoute()
const id = route.params.id as string
const boardTabs = useBoardTabs()
const {
  board, error, refresh, columns, columnGroups, assigneeGroups, savedViews, buttons, lists, tags, fields, templates, recurrences, automations, rules, agentRules, scheduledActions, archived, offline, canEdit, isOwner, limited, canEditCard, canCommentOn, canAddToColumn, dragging, remoteVersion,
  renameBoard, setArchived, setBackground, setAccent, setButtonAlign, setColumnOutline, uploadBackground, deleteBoard, addColumn, renameColumn, editColumn, setColumnAppearance, sortColumnByPriority, deleteColumn, columnMoved,
  addColumnRule, deleteColumnRule, addAutomation, updateAutomation, deleteAutomation, addRule, updateRule, deleteRule, addAgentRule, importAgentRules, updateAgentRule, deleteAgentRule, addScheduledAction, deleteScheduledAction, addCard, updateCard, setCardCounts, cardLinkChanged, archiveCard, setCardCompleted, snoozeCard, wakeCard, restoreCard, deleteCard, restoreTrashedCard,
  deleteArchivedCard, cardMoved, cardsMoved, moveCard, addTag, updateTag, deleteTag,
  addField, updateField, fieldMoved, deleteField, setFieldValue,
  addColumnGroup, updateColumnGroup, columnGroupMoved, deleteColumnGroup, addAssigneeGroup, updateAssigneeGroup, deleteAssigneeGroup, addSavedView, updateSavedView, deleteSavedView, addButton, updateButton, deleteButton, runButton, setButtonOnCard,
  addCardFromTemplate, saveAsTemplate, deleteTemplate, setRecurrence, deleteRecurrence, bulkUpdate, undo, redo, undoGroup,
} = await useBoard(id)
const { t } = useI18n()
const confirm = useConfirm()
const ask = usePrompt()
const i18n = useI18nContext()

if (error.value) {
  // A board that is gone or out of reach should not stay among the open tabs.
  boardTabs.forget(id)
  throw createError({ statusCode: error.value.statusCode ?? 404, statusMessage: t('board.notFound'), fatal: true })
}

useHead({ title: () => board.value?.name ?? t('board.title') })

const toggleStar = useBoardStar()

// Open board tabs (personal, this device): this board joins them and keeps its name current.
onMounted(() => watch(() => board.value?.name, (name) => {
  if (name) boardTabs.remember({ id, name })
}, { immediate: true }))

const backgroundOpen = ref(false)
const base = basePath()
const bgStyle = computed(() => pageBackgroundStyle(board.value?.background, id, base, board.value?.accent))
// Over a background, bars and panels get an opaque-ish backing to stay readable.
const backed = computed(() => !!bgStyle.value)
const panel = computed(() => backed.value ? 'bg-default/95 rounded-lg p-2 sm:p-3' : undefined)

useBoardAccent(() => board.value?.accent)

const membersOpen = ref(false)
const panelMembers = computed(() => (board.value?.members ?? []).map(m => ({
  ...m,
  role: m.boardRole,
  note: m.teamRole ? `${board.value!.team!.name} · ${t(`board.role.${m.teamRole}`)}` : undefined,
})))

// Per-member limits (owners): which non-owners are limited, and the dialog editing them.
const limitedIds = computed(() => {
  const b = board.value
  if (!b) return []
  return b.members.filter(m => m.role !== 'owner' && b.memberAccess[m.userId]).map(m => m.userId)
})
const limitGroups = computed(() => {
  const b = board.value
  if (!b) return {}
  const names = new Map(b.accessGroups.map(g => [g.id, g.name]))
  return Object.fromEntries(Object.entries(b.memberAccess)
    .flatMap(([userId, a]) => a.groupId && names.has(a.groupId) ? [[userId, names.get(a.groupId)!]] : []))
})
const canLimit = (m: { userId: string }) =>
  isOwner.value && !archived.value && board.value?.members.find(x => x.userId === m.userId)?.role !== 'owner'
const limitingUserId = ref<string | null>(null)
const limitingMember = computed(() => board.value?.members.find(m => m.userId === limitingUserId.value) ?? null)
const accessOpen = computed({ get: () => !!limitingMember.value, set: (v) => { if (!v) limitingUserId.value = null } })
const accessSaving = ref(false)
const accessError = useApiError()
async function saveAccess(access: MemberAccess | null) {
  const userId = limitingUserId.value
  if (!userId) return
  accessSaving.value = true
  try {
    const url = `/api/boards/${id}/members/${userId}/access`
    if (access) await api(url, { method: 'PUT', body: access })
    else await api(url, { method: 'DELETE' })
    limitingUserId.value = null
  }
  catch (err) { accessError(err, t('memberAccess.saveFailed')) }
  finally { accessSaving.value = false }
  await refresh()
}

// Access groups (owners): named limits for several members (AccessGroupsModal).
const accessGroupsOpen = ref(false)
async function withAccessSaving(fn: () => Promise<unknown>, failed: string) {
  accessSaving.value = true
  try { await fn() }
  catch (err) { accessError(err, failed) }
  finally { accessSaving.value = false }
  await refresh()
}
const joinAccessGroup = (group: AccessGroup) => {
  const userId = limitingUserId.value
  if (!userId) return
  return withAccessSaving(async () => {
    await api<AccessGroup>(`/api/access-groups/${group.id}`, { method: 'PATCH', body: { userIds: [...group.userIds, userId] } })
    limitingUserId.value = null
  }, t('memberAccess.saveFailed'))
}
const createAccessGroup = (group: Pick<AccessGroup, 'name' | 'access' | 'userIds'>) =>
  withAccessSaving(() => api<AccessGroup>(`/api/boards/${id}/access-groups`, { method: 'POST', body: group }), t('accessGroups.saveFailed'))
const updateAccessGroup = (group: AccessGroup, patch: Pick<AccessGroup, 'name' | 'access' | 'userIds'>) =>
  withAccessSaving(() => api<AccessGroup>(`/api/access-groups/${group.id}`, { method: 'PATCH', body: patch }), t('accessGroups.saveFailed'))
const deleteAccessGroup = (group: AccessGroup) =>
  withAccessSaving(() => api<unknown>(`/api/access-groups/${group.id}`, { method: 'DELETE' }), t('accessGroups.deleteFailed'))

// The open card is tracked by id: a board reload replaces the card objects.
const editingCardId = ref<string | null>(null)
const allCards = computed(() => Object.values(lists.value).flat())
const editingCard = computed(() => editingCardId.value
  ? allCards.value.find(c => c.id === editingCardId.value) ?? templates.value.find(c => c.id === editingCardId.value) ?? null
  : null)
const editingTemplate = computed(() => !!editingCard.value && templates.value.includes(editingCard.value))
const cardOpen = computed({ get: () => !!editingCard.value, set: (v) => { if (!v) editingCardId.value = null } })
// Cards with an open blocker; the last column counts as done (see blockedCardIds).
const blockedIds = computed(() => blockedCardIds(allCards.value, columns.value))
// Open cards that block another open card (see blockingCardIds).
const blockingIds = computed(() => blockingCardIds(allCards.value, columns.value))

// ?card=<id> opens that card, and the open card is kept in ?card= (replacing the
// history entry), so the address bar is a direct link to it. Closing drops it.
const toast = useToast()
/** Opens a linked card from the card dialog. Archived cards are not on the board. */
function openLinkedCard(cardId: string) {
  if (!allCards.value.some(c => c.id === cardId)) {
    toast.add({ title: t('board.cardArchived'), color: 'warning' })
    return
  }
  editingCardId.value = cardId
}

function openCardFromQuery() {
  const card = route.query.card
  if (typeof card !== 'string') return
  if (card === editingCardId.value) return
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
  // Also drops ?card= when the open card disappears (archived or deleted elsewhere).
  watch(() => editingCard.value?.id ?? null, setCardQuery)
})
watch(() => route.query.card, openCardFromQuery)
// The card dialog is a lazy chunk (LazyCardModal); fetch it once the page is idle so the
// first card opens without waiting for it.
onMounted(() => {
  const preload = () => { void import('~/components/CardModal.vue') }
  if ('requestIdleCallback' in window) requestIdleCallback(preload, { timeout: 3000 })
  else setTimeout(preload, 1000)
})
/** The open card's direct link, for the dialog's "Copy link". */
const cardLink = computed(() => editingCard.value && import.meta.client
  ? `${window.location.origin}${base}/boards/${id}?card=${editingCard.value.id}`
  : undefined)

const confirmDelete = ref(false)
const tagsOpen = ref(false)
const fieldsOpen = ref(false)
const archiveOpen = ref(false)
const snoozedOpen = ref(false)
const trashOpen = ref(false)
const activityOpen = ref(false)
const copyOpen = ref(false)
const templatesOpen = ref(false)
const webhooksOpen = ref(false)
const botsOpen = ref(false)
const matrixOpen = ref(false)
const gitIssuesOpen = ref(false)
function setMatrixRoom(room: BoardMatrixRoom | null) {
  if (board.value) board.value.matrix = room
}
const automationsOpen = ref(false)
const boardRulesOpen = ref(false)
const agentRulesOpen = ref(false)
// Column preselected in the automations dialog when opened from a column's menu.
const automationsColumnId = ref<string | null>(null)
// Card whose automations the dialog shows (opened from the card dialog); null = the board's.
const automationsCardId = ref<string | null>(null)
const automationsCard = computed(() => automationsCardId.value ? allCards.value.find(c => c.id === automationsCardId.value) ?? null : null)
function openAutomations(columnId: string | null = null, cardId: string | null = null) {
  automationsColumnId.value = columnId
  automationsCardId.value = cardId
  automationsOpen.value = true
}
/** Own automations and scheduled actions of a card (shown on the card dialog's button). */
const cardAutomationCount = (cardId: string) =>
  automations.value.filter(a => a.cardId === cardId).length + scheduledActions.value.filter(s => s.cardId === cardId).length

function openTemplate(template: Card) {
  templatesOpen.value = false
  editingCardId.value = template.id
}

/** "From template" menu of a column: adds a copy of the template at the end of it. */
function templateMenu(col: Column) {
  return [templates.value.map(tpl => ({ label: tpl.title, icon: 'i-lucide-file-text', onSelect: async () => revealCard(await addCardFromTemplate(col.id, tpl)) }))]
}

const colouringColumn = ref<Column | null>(null)
const editingColumn = ref<Column | null>(null)
const columnEditOpen = computed({ get: () => !!editingColumn.value, set: (v) => { if (!v) editingColumn.value = null } })
const colourOpen = computed({ get: () => !!colouringColumn.value, set: (v) => { if (!v) colouringColumn.value = null } })

const rulesColumn = ref<Column | null>(null)
const rulesOpen = computed({ get: () => !!rulesColumn.value, set: (v) => { if (!v) rulesColumn.value = null } })

// Filters. Drag and drop is off while filtering: hidden cards would make the neighbours wrong.
const filter = ref(emptyFilter())
// Forget filters on fields that were deleted or can no longer be filtered on.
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
const visibleIds = computed(() => new Set(allCards.value.filter(c => matchesFilter(c, filter.value, today.value, assigneeGroups.value)).map(c => c.id)))
// Limited members drag the cards they may edit (others carry .card-locked, filtered
// out of dragging) into the columns they may edit (group put).
const dragDisabled = computed(() => (!canEdit.value && !limited.value) || filtering.value)
/**
 * Cards the board view mounts per column: every card, or only the matching ones while a
 * filter is on (drag is off then, so the rendered list may differ from the bound one).
 * Filtered-out cards are not mounted at all, so a narrow filter on a big board stays cheap.
 */
function columnCards(columnId: string) {
  const list = lists.value[columnId] ?? []
  return filtering.value ? list.filter(c => visibleIds.value.has(c.id)) : list
}
/** Shown cards in board order, for the list, calendar and timeline views. */
const visibleCards = computed(() => columns.value.flatMap(col => (lists.value[col.id] ?? []).filter(c => visibleIds.value.has(c.id))))

// View (?view=, board when absent) and swimlane grouping. The last choice per
// board is remembered in localStorage and restored when the URL names no view.
type BoardView = 'board' | 'list' | 'calendar' | 'timeline'
const views: BoardView[] = ['board', 'list', 'calendar', 'timeline']
const viewIcons: Record<BoardView, string> = { board: 'i-lucide-square-kanban', list: 'i-lucide-list', calendar: 'i-lucide-calendar-days', timeline: 'i-lucide-gantt-chart' }
const viewItems = computed(() => views.map(v => ({ label: t(`board.views.${v}`), value: v, icon: viewIcons[v] })))
const isView = (v: unknown): v is BoardView => views.includes(v as BoardView)
const viewKey = `kanban:view:${id}`
const groupKey = `kanban:group-by:${id}`
const view = computed<BoardView>({
  get: () => isView(route.query.view) ? route.query.view : 'board',
  set: (v) => {
    localStorage.setItem(viewKey, v)
    navigateTo({ query: { ...route.query, view: v === 'board' ? undefined : v } }, { replace: true })
  },
})
const groupBy = ref<GroupBy>('none')
watch(groupBy, v => localStorage.setItem(groupKey, v))
onMounted(() => {
  const stored = localStorage.getItem(viewKey)
  if (route.query.view === undefined && isView(stored) && stored !== 'board') view.value = stored
  const group = localStorage.getItem(groupKey)
  if (group && isValidGroupBy(group, fields.value)) groupBy.value = group
})
// Column group shown in the board view (null = all columns), remembered per board.
// Other views always show every column (see docs/ROADMAP.md).
const columnGroupKey = `kanban:column-group:${id}`
const columnGroupId = ref<string | null>(null)
const shownGroup = computed(() => columnGroups.value.find(g => g.id === columnGroupId.value) ?? null)
const shownColumns = computed(() => columnsInGroup(columns.value, shownGroup.value))
const shownColumnIds = computed(() => new Set(shownColumns.value.map(c => c.id)))
const columnGroupItems = computed(() => [
  { label: t('columnGroups.all'), value: 'all' },
  ...columnGroups.value.map(g => ({ label: g.name, value: g.id, color: g.color ?? undefined })),
])
const columnGroupModel = computed({
  get: () => shownGroup.value?.id ?? 'all',
  set: (v: string) => { showColumnGroup(v === 'all' ? null : v) },
})
function showColumnGroup(groupId: string | null) {
  columnGroupId.value = groupId
  try {
    if (groupId) localStorage.setItem(columnGroupKey, groupId)
    else localStorage.removeItem(columnGroupKey)
  }
  catch { /* storage unavailable */ }
}
onMounted(() => {
  try {
    columnGroupId.value = localStorage.getItem(columnGroupKey)
  }
  catch { /* storage unavailable */ }
})
// A deleted group shows all columns again.
watch(columnGroups, (list) => {
  if (columnGroupId.value && !list.some(g => g.id === columnGroupId.value)) showColumnGroup(null)
})
const columnGroupsOpen = ref(false)
const assigneeGroupsOpen = ref(false)
const buttonsOpen = ref(false)
// Dialogs and slideovers mount (and load their code) only once first opened.
const opened = useOpenedOnce({
  tags: tagsOpen, fields: fieldsOpen, buttons: buttonsOpen, columnGroups: columnGroupsOpen,
  assigneeGroups: assigneeGroupsOpen, archive: archiveOpen, snoozed: snoozedOpen, trash: trashOpen,
  templates: templatesOpen, activity: activityOpen, background: backgroundOpen, bots: botsOpen,
  webhooks: webhooksOpen, matrix: matrixOpen, gitIssues: gitIssuesOpen, copy: copyOpen,
  members: membersOpen, accessGroups: accessGroupsOpen,
})
const cardButtons = computed(() => buttons.value.filter(b => b.scope === 'card'))
// Card buttons whose columns the user may change from the column's rules (shared ones need edit rights).
const manageableCardButtons = computed(() => cardButtons.value.filter(b => !b.shared || canEdit.value))
// Shared card buttons: the ones column rules can add to or remove from cards.
const sharedCardButtons = computed(() => cardButtons.value.filter(b => b.shared))
const buttonError = useApiError()
async function setButtonColumns(button: BoardButton, columnIds: string[] | null) {
  try {
    await updateButton(button, { columnIds })
  }
  catch (err) {
    buttonError(err, t('buttons.errors.save'))
  }
}
const boardButtons = computed(() => buttons.value.filter(b => b.scope === 'board'))
const boardButtonItems = computed(() => [
  boardButtons.value.map(b => ({ label: b.name, description: b.tooltip ?? undefined, icon: b.icon ?? 'i-lucide-zap', slot: 'button' as const, iconColor: buttonCssColor(b.color), onSelect: () => runButton(b) })),
  [{ label: t('buttons.manage'), icon: 'i-lucide-settings-2', onSelect: () => { buttonsOpen.value = true } }],
])
// The swimlane select shows the chosen grouping's icon; the generic rows icon when none.
const groupByOptions = computed(() => groupByItems(fields.value, t))
const groupByIcon = computed(() => groupBy.value === 'none' ? 'i-lucide-rows-3' : groupByOptions.value.find(i => i.value === groupBy.value)?.icon ?? 'i-lucide-rows-3')
// View, swimlane and column tag selects show only their icon on phones, so the toolbar fits one row.
// On wider screens the swimlane and column tag selects do so at compaction steps 4 and 5 of
// useToolbarFit (data-c4 / data-c5; class names spelled out so Tailwind finds them).
const iconOnlyOnPhones = {
  base: 'max-sm:h-8 max-sm:w-8 max-sm:p-0',
  leading: 'max-sm:inset-0 max-sm:p-0 max-sm:justify-center',
  value: 'max-sm:sr-only',
  placeholder: 'max-sm:sr-only',
  trailing: 'max-sm:hidden',
  content: 'min-w-48',
}
const iconOnlyAtC4 = {
  base: `${iconOnlyOnPhones.base} group-data-c4/tb:w-8 group-data-c4/tb:p-0`,
  leading: `${iconOnlyOnPhones.leading} group-data-c4/tb:inset-0 group-data-c4/tb:p-0 group-data-c4/tb:justify-center`,
  value: `${iconOnlyOnPhones.value} group-data-c4/tb:sr-only`,
  placeholder: `${iconOnlyOnPhones.placeholder} group-data-c4/tb:sr-only`,
  trailing: `${iconOnlyOnPhones.trailing} group-data-c4/tb:hidden`,
  content: iconOnlyOnPhones.content,
}
const iconOnlyAtC5 = {
  base: `${iconOnlyOnPhones.base} group-data-c5/tb:w-8 group-data-c5/tb:p-0`,
  leading: `${iconOnlyOnPhones.leading} group-data-c5/tb:inset-0 group-data-c5/tb:p-0 group-data-c5/tb:justify-center`,
  value: `${iconOnlyOnPhones.value} group-data-c5/tb:sr-only`,
  placeholder: `${iconOnlyOnPhones.placeholder} group-data-c5/tb:sr-only`,
  trailing: `${iconOnlyOnPhones.trailing} group-data-c5/tb:hidden`,
  content: iconOnlyOnPhones.content,
}

// Saved views: the view, grouping, column group and filter under a name.
const currentView = computed(() => currentViewConfig({ view: view.value, groupBy: groupBy.value, columnGroupId: columnGroupId.value, filter: filter.value }))
function applySavedView(saved: SavedView) {
  const next = sanitizeViewConfig(saved.config, { tags: tags.value, members: board.value?.members ?? [], fields: fields.value, columnGroups: columnGroups.value, assigneeGroups: assigneeGroups.value })
  if (view.value !== next.view) view.value = next.view
  groupBy.value = next.groupBy
  showColumnGroup(next.columnGroupId)
  filter.value = next.filter
}
/** Turns off swimlanes, the column tag and every filter; the view (board, list, …) stays. */
function resetView() {
  groupBy.value = 'none'
  showColumnGroup(null)
  filter.value = emptyFilter()
}

// Tag and column group chips: names or colour only (personal, all boards).
const labels = useLabelDisplay()
onMounted(loadLabelDisplay)

// Columns as rows: each column a full-width row with its cards side by side
// (board view without swimlanes; personal, per board, localStorage `kanban:orientation:<id>`).
const orientationKey = `kanban:orientation:${id}`
const rows = ref(false)
watch(rows, (v) => {
  try {
    if (v) localStorage.setItem(orientationKey, 'rows')
    else localStorage.removeItem(orientationKey)
  }
  catch { /* storage unavailable */ }
})
onMounted(() => {
  try {
    rows.value = localStorage.getItem(orientationKey) === 'rows'
  }
  catch { /* storage unavailable */ }
})

// Column widths (drag a column's right edge; personal, per board).
const columnWidths = useColumnWidths(id, computed(() => columns.value.map(c => c.id)))
// Collapsed columns (narrow strip with title and count; personal, per board).
const collapsedColumns = useCollapsedColumns(id, computed(() => columns.value.map(c => c.id)))
// Carousel columns (one card at a time with previous/next; personal, per board, either orientation).
const carouselColumns = useCollapsedColumns(id, computed(() => columns.value.map(c => c.id)), { key: carouselColumnsKey(id) })
// The card each carousel shows (this page only, not stored).
const carouselSpots = ref<Record<string, CarouselSpot>>({})
/** Shown card ids of a column in order, the carousel's slides. */
const carouselIds = (columnId: string) => (lists.value[columnId] ?? []).filter(c => visibleIds.value.has(c.id)).map(c => c.id)
/** Per carousel column: its slide ids and the index of the shown one. */
const carousels = computed(() => {
  const map = new Map<string, { ids: string[], index: number }>()
  for (const col of columns.value) {
    if (!carouselColumns.isCollapsed(col.id)) continue
    const ids = carouselIds(col.id)
    map.set(col.id, { ids, index: carouselIndex(ids, carouselSpots.value[col.id]) })
  }
  return map
})
/** Cards a carousel keeps out of sight (every slide but the shown one), by the column lists. */
const carouselHidden = computed(() => {
  const hidden = new Set<string>()
  for (const [columnId, c] of carousels.value) {
    for (const card of lists.value[columnId] ?? []) if (card.id !== c.ids[c.index]) hidden.add(card.id)
  }
  return hidden
})
const carouselShownId = (columnId: string) => {
  const c = carousels.value.get(columnId)
  return c ? c.ids[c.index] : undefined
}
function carouselShow(columnId: string, cardId: string) {
  const index = carouselIds(columnId).indexOf(cardId)
  if (index >= 0) carouselSpots.value = { ...carouselSpots.value, [columnId]: { id: cardId, index } }
}
/** Steps a carousel; false at either end (with `wrap`, it goes round instead). */
function carouselGo(columnId: string, step: number, wrap = false) {
  const next = carouselStep(carouselIds(columnId), carouselSpots.value[columnId], step, wrap)
  if (!next) return false
  carouselSpots.value = { ...carouselSpots.value, [columnId]: next }
  carouselLastStep[columnId] = Date.now()
  return true
}

// Auto-playing columns (personal, per board and column): a carousel's shown card moves on
// every few seconds, round in a loop; any other column scrolls its cards on by itself in an
// endless loop like a queue: the card leaving the top comes back at the bottom (copies of its
// cards follow the real ones, see `loopScrollFrame`; the scrollbar is hidden meanwhile, since
// its thumb would jump back to the start on each round). Both wait
// while the column is hovered or holds keyboard focus, and while the board view is hidden,
// a card is dragged or a dialog is open; carousels also while paused with the play/pause
// button (this page only).
const carouselAutoplay = useCarouselAutoplay(id, computed(() => columns.value.map(c => c.id)))
const carouselPaused = ref(new Set<string>())
const carouselHeld = ref(new Set<string>())
const carouselLastStep: Record<string, number> = {}
const carouselPlaying = (columnId: string) => carouselAutoplay.speedOf(columnId) !== null && !carouselPaused.value.has(columnId)
function toggleCarouselPause(columnId: string) {
  const next = new Set(carouselPaused.value)
  if (!next.delete(columnId)) next.add(columnId)
  carouselPaused.value = next
}
function holdCarousel(columnId: string, held: boolean) {
  if (carouselHeld.value.has(columnId) === held) return
  const next = new Set(carouselHeld.value)
  if (held) next.add(columnId)
  else next.delete(columnId)
  carouselHeld.value = next
}
/** Keyboard focus holds a carousel; a click's focus (on a card or the arrows) does not. */
const keyboardFocus = (el: EventTarget | null) => el instanceof Element && el.matches(':focus-visible')
function enterCarousel(columnId: string, e: PointerEvent) {
  if (e.pointerType === 'mouse') holdCarousel(columnId, true)
}
/** Mouse leaves: still held while keyboard focus stays inside the column. */
function leaveCarousel(columnId: string, e: PointerEvent) {
  if (e.pointerType !== 'mouse') return
  const active = document.activeElement
  holdCarousel(columnId, !!active && (e.currentTarget as HTMLElement).contains(active) && keyboardFocus(active))
}
/** focusout: still held while focus stays inside the column or the mouse is over it. */
function releaseCarouselFocus(columnId: string, e: FocusEvent) {
  const section = e.currentTarget as HTMLElement
  if (!(e.relatedTarget instanceof Node && section.contains(e.relatedTarget))) holdCarousel(columnId, section.matches(':hover'))
}
/** Auto-play waits for the whole page: board view not shown, tab hidden, a drag or a dialog. */
const autoplayWaiting = () => view.value !== 'board' || groupBy.value !== 'none' || settingsOpen.value
  || document.hidden || dragging.value || !!editingCardId.value || dialogOpen()
function carouselTick() {
  const now = Date.now()
  const waiting = autoplayWaiting()
  for (const [columnId, c] of carousels.value) {
    const speed = carouselAutoplay.speedOf(columnId)
    if (!speed) continue
    const seconds = carouselStepSeconds(speed)
    const last = carouselLastStep[columnId]
    if (waiting || last === undefined || c.ids.length < 2 || !carouselPlaying(columnId)
      || carouselHeld.value.has(columnId) || collapsedColumns.isCollapsed(columnId)) {
      carouselLastStep[columnId] = now
      continue
    }
    if (now - last >= seconds * 1000) carouselGo(columnId, carouselAutoplay.reversed(columnId) ? -1 : 1, true)
  }
}
let carouselTimer: ReturnType<typeof setInterval> | undefined
onMounted(() => { carouselTimer = setInterval(carouselTick, 250) })
onBeforeUnmount(() => clearInterval(carouselTimer))

// Endless scrolling of auto-playing columns that are not carousels.
const scrollingColumns = computed(() => columns.value
  .filter(c => carouselAutoplay.speedOf(c.id) !== null && !carouselColumns.isCollapsed(c.id) && !collapsedColumns.isCollapsed(c.id))
  .map(c => c.id))
// Columns whose cards overflow, so they scroll and show copies of their cards after the real ones.
const loopingColumns = ref(new Set<string>())
const loopPositions: Record<string, number> = {}
/** Copies shown after the real cards of a looping column (only while no card is dragged). */
const loopCopies = (columnId: string) => loopingColumns.value.has(columnId) && !dragging.value
  ? columnCards(columnId).filter(c => visibleIds.value.has(c.id) && !draggedAlong(c.id))
  : []
function setLooping(columnId: string, on: boolean) {
  if (loopingColumns.value.has(columnId) === on) return
  const next = new Set(loopingColumns.value)
  if (on) next.add(columnId)
  else next.delete(columnId)
  loopingColumns.value = next
}
let loopFrame: number | undefined
let loopLastTime: number | undefined
function loopScrollFrame(time: number) {
  loopFrame = requestAnimationFrame(loopScrollFrame)
  const dt = loopLastTime === undefined ? 0 : Math.min(time - loopLastTime, 100) / 1000
  loopLastTime = time
  const waiting = autoplayWaiting()
  for (const columnId of scrollingColumns.value) {
    const list = document.querySelector<HTMLElement>(`[data-loop-list="${columnId}"]`)
    if (!list) continue
    const cards = [...list.querySelectorAll<HTMLElement>(':scope > [data-card-id]')].filter(el => el.getClientRects().length > 0)
    if (cards.length < 1) {
      setLooping(columnId, false)
      continue
    }
    // One set of cards and the gap after it: where the copies start.
    const horizontal = rows.value
    const style = getComputedStyle(list)
    const gap = parseFloat(horizontal ? style.columnGap : style.rowGap) || 0
    const first = cards[0]!.getBoundingClientRect()
    const last = cards[cards.length - 1]!.getBoundingClientRect()
    const loop = (horizontal ? last.right - first.left : last.bottom - first.top) + gap
    const padding = horizontal
      ? parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
      : parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
    const viewport = (horizontal ? list.clientWidth : list.clientHeight) - (padding || 0)
    const overflows = loop - gap > viewport
    setLooping(columnId, overflows)
    if (!overflows) continue
    const current = horizontal ? list.scrollLeft : list.scrollTop
    let pos = loopPositions[columnId]
    // Scrolled by hand (or by the browser) since the last frame: go on from there.
    if (pos === undefined || Math.abs(current - pos) > 2) pos = current
    if (!waiting && !carouselHeld.value.has(columnId) && list.querySelector('[data-loop-copy]')) {
      const step = scrollPixelsPerSecond(carouselAutoplay.speedOf(columnId)!) * dt
      pos = loopScroll(pos, carouselAutoplay.reversed(columnId) ? -step : step, loop)
      if (horizontal) list.scrollLeft = pos
      else list.scrollTop = pos
    }
    loopPositions[columnId] = pos
  }
}
watch(() => scrollingColumns.value.length > 0, (on) => {
  if (!import.meta.client) return
  if (on && loopFrame === undefined) {
    loopLastTime = undefined
    loopFrame = requestAnimationFrame(loopScrollFrame)
  }
  else if (!on && loopFrame !== undefined) {
    cancelAnimationFrame(loopFrame)
    loopFrame = undefined
    loopingColumns.value = new Set()
  }
}, { immediate: true })
onBeforeUnmount(() => { if (loopFrame !== undefined) cancelAnimationFrame(loopFrame) })

// A deleted select field ends grouping by it.
watch(fields, (list) => {
  if (!isValidGroupBy(groupBy.value, list)) groupBy.value = 'none'
}, { deep: true })

// Cards picked for a bulk action (board view without swimlanes, list view).
// Only shown cards stay selected, so an action never touches hidden ones.
const selected = ref(new Set<string>())
const selecting = computed(() => selected.value.size > 0)
function select(cardIds: string[], value: boolean) {
  const next = new Set(selected.value)
  for (const cardId of cardIds) {
    if (value) next.add(cardId)
    else next.delete(cardId)
  }
  selected.value = next
}
// The card last picked on its own: Shift+click selects from it to the clicked card.
const selectAnchor = ref<string | null>(null)
/**
 * Toggles a card in the board view. With `range` (Shift) and a selected card
 * picked before in the same column, every shown card the user may edit
 * between the two gets selected instead.
 */
function toggleSelected(cardId: string, range = false) {
  const anchor = selectAnchor.value
  if (range && anchor && anchor !== cardId && selected.value.has(anchor)) {
    const column = Object.values(lists.value).find(ids => ids.some(c => c.id === cardId))
    const editable = new Set(column?.filter(c => visibleIds.value.has(c.id) && canEditCard(c)).map(c => c.id))
    const cardIds = column && selectionRange(column.map(c => c.id), anchor, cardId, id => editable.has(id))
    if (cardIds) {
      select(cardIds, true)
      selectAnchor.value = cardId
      return
    }
  }
  select([cardId], !selected.value.has(cardId))
  selectAnchor.value = cardId
}
/** Shown cards of a column the user may edit: what "Select all" picks. */
function selectableInColumn(columnId: string) {
  return (lists.value[columnId] ?? []).filter(c => visibleIds.value.has(c.id) && canEditCard(c)).map(c => c.id)
}
/** Selects every shown, editable card of a column, or clears them when all are selected already. */
function toggleColumnSelection(columnId: string) {
  const cardIds = selectableInColumn(columnId)
  select(cardIds, !cardIds.every(cardId => selected.value.has(cardId)))
  selectAnchor.value = null
}
const clearSelection = () => {
  selected.value = new Set()
  selectAnchor.value = null
}
watch([visibleIds, canEdit], () => {
  if (!canEdit.value) return clearSelection()
  if ([...selected.value].some(cardId => !visibleIds.value.has(cardId))) {
    selected.value = new Set([...selected.value].filter(cardId => visibleIds.value.has(cardId)))
  }
})
watch([view, groupBy], clearSelection)
async function applyBulk(action: BulkCardAction) {
  const cardIds = [...selected.value]
  await bulkUpdate(cardIds, action)
  if (action.archived) clearSelection()
}

/**
 * A card dragged into another swimlane takes that lane's value. Only priority
 * and select lanes allow it (assignee and tag lanes drag within the lane).
 * The move and the new value undo as one step.
 */
function moveToLane(card: Card, columnId: string, index: number, laneKey?: string) {
  if (laneKey === undefined) return moveCard(card, columnId, index)
  const field = fields.value.find(f => groupBy.value === `field:${f.id}`)
  return undoGroup(t('board.undo.movedCard'), () => Promise.all([
    moveCard(card, columnId, index),
    groupBy.value === 'priority' ? updateCard(card, { priority: lanePriority(laneKey) }) : undefined,
    field ? setFieldValue(card, field, laneKey === 'none' ? null : laneKey) : undefined,
  ]))
}

/** Scrolls a just-added card into view (its column scrolls once it is full). */
async function revealCard(card: { id: string } | undefined) {
  if (!card) return
  await nextTick()
  document.querySelector(`[data-card-id="${card.id}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
}

/** Ctrl/Cmd+Enter in the add box (`open`) also opens the new card. */
async function addCardAndReveal(columnId: string, title: string, open = false) {
  const card = await addCard(columnId, title)
  if (card && carouselColumns.isCollapsed(columnId)) carouselShow(columnId, card.id)
  revealCard(card)
  if (open && card) editingCardId.value = card.id
}

// Board shortcuts (listed in app/utils/shortcuts.ts). defineShortcuts skips them
// while typing; they also skip while a dialog is open.
const filters = useTemplateRef<{ focus: () => void }>('filters')
useToolbarFit(useTemplateRef<HTMLElement>('toolbar'), 5)
const cardAdds: Record<string, { open: () => void } | null> = {}
defineShortcuts({
  '/': () => { if (!dialogOpen() && !settingsOpen.value) filters.value?.focus() },
  'n': () => {
    const first = shownColumns.value.find(c => !collapsedColumns.isCollapsed(c.id))
    if (canEdit.value && first && !dialogOpen() && !settingsOpen.value) cardAdds[first.id]?.open()
  },
  // Not while typing, so text fields keep their own undo; works in dialogs too.
  'meta_z': () => { undo() },
  'meta_shift_z': () => { redo() },
  'g-t': () => {
    const next = dialogOpen() ? null : stepBoardTab(boardTabs.tabs.value, id, 1)
    if (next) navigateTo(boardTabPath(next))
  },
})

// Escape clears the card selection. Not a defineShortcuts entry: those call preventDefault,
// and the open dialog (card, confirm, slideover) then ignores Escape instead of closing.
function onEscape(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented || !selecting.value || dialogOpen()) return
  const el = e.target as HTMLElement | null
  if (el?.closest('input, textarea, [contenteditable="true"], [contenteditable="plaintext-only"]')) return
  clearSelection()
}
onMounted(() => document.addEventListener('keydown', onEscape))
onBeforeUnmount(() => document.removeEventListener('keydown', onEscape))

// Keyboard card navigation in the board view (also with swimlanes; listed in shortcutGroups).
// Arrow keys / h j k l move the focus between cards by their place on screen (`neighbourCard`);
// with nothing focused they start at the first card. On the focused card: `a` assigns or
// unassigns me, `[` / `]` move it to the end of the previous / next shown column. Enter, `e`
// and `x` are handled by BoardCard itself. Plain listener rather than defineShortcuts, so keys
// only count on a card (or on nothing), never in menus, buttons or fields.
const { user } = useUserSession()
function cardElements() {
  return [...document.querySelectorAll<HTMLElement>('[data-card-id]')].filter(el => el.getClientRects().length > 0)
}
function cardBox(el: HTMLElement): CardBox {
  const r = el.getBoundingClientRect()
  return { id: el.dataset.cardId!, left: r.left, top: r.top, width: r.width, height: r.height }
}
function focusCard(cardId: string) {
  const el = cardElements().find(e => e.dataset.cardId === cardId)
  if (!el) return
  el.focus({ preventScroll: true })
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
async function moveFocusedCard(card: Card, step: 1 | -1) {
  const index = shownColumns.value.findIndex(c => c.id === card.columnId)
  const target = index < 0 ? undefined : shownColumns.value[index + step]
  if (!target || !canEditCard(card) || !canAddToColumn(target.id)) return
  const moved = moveCard(card, target.id)
  await nextTick()
  focusCard(card.id)
  await moved
}
function onCardKey(e: KeyboardEvent) {
  if (e.defaultPrevented || e.metaKey || (e.ctrlKey && !e.altKey) || view.value !== 'board') return
  // Typing (a comment in the card dialog, say) leaves before dialogOpen searches the document.
  const target = e.target as HTMLElement | null
  if (target?.closest('input, textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"]') || dialogOpen()) return
  // Only the card itself or nothing focused; not a button inside a card or anywhere else.
  const cardId = target?.dataset.cardId
  if (!cardId && target !== document.body) return
  const plain = !e.altKey && !e.shiftKey && !e.ctrlKey
  const dir = plain ? focusDirection(e.key) : null
  if (dir) {
    e.preventDefault()
    const els = cardElements()
    if (!cardId) {
      const first = els.map(cardBox).sort((a, b) => a.left - b.left || a.top - b.top)[0]
      if (first) focusCard(first.id)
      return
    }
    // In a carousel, the column's own direction (down/up, or right/left in rows) steps it.
    const inCarousel = cardId ? [...carousels.value].find(([, c]) => c.ids.includes(cardId))?.[0] : undefined
    const step = !inCarousel
      ? 0
      : rows.value ? (dir === 'right' ? 1 : dir === 'left' ? -1 : 0) : (dir === 'down' ? 1 : dir === 'up' ? -1 : 0)
    if (step && carouselGo(inCarousel!, step)) {
      nextTick(() => { const id = carouselShownId(inCarousel!); if (id) focusCard(id) })
      return
    }
    const next = neighbourCard(cardBox(target!), els.map(cardBox), dir)
    if (next) focusCard(next)
    return
  }
  const card = cardId ? allCards.value.find(c => c.id === cardId) : undefined
  if (!card) return
  if (e.key === '[' || e.key === ']') {
    e.preventDefault()
    moveFocusedCard(card, e.key === ']' ? 1 : -1)
  }
  else if (e.key === 'a' && plain && user.value && canEditCard(card)) {
    e.preventDefault()
    const me = user.value.id
    updateCard(card, { assigneeIds: card.assigneeIds.includes(me) ? card.assigneeIds.filter(u => u !== me) : [...card.assigneeIds, me] })
  }
  else if (e.key === 'c' && plain && canEditCard(card)) {
    e.preventDefault()
    // Focus a neighbour first, so the keyboard stays on the board once the card is gone.
    const boxes = cardElements().map(cardBox)
    const next = neighbourCard(cardBox(target!), boxes, 'down') ?? neighbourCard(cardBox(target!), boxes, 'up')
    archiveCard(card)
    if (next) nextTick(() => focusCard(next))
  }
  else if (plain && canEditCard(card) && quickEditKeys[e.key] && (e.key !== 't' || tags.value.length)) {
    e.preventDefault()
    quickEdit.value = { cardId: card.id, mode: quickEditKeys[e.key]! }
    quickEditOpen.value = true
  }
}

// `d` / `t` / `m` on a focused card: due date, card tags or assignees in a small dialog.
const quickEditKeys: Record<string, QuickEditMode> = { d: 'due', t: 'tags', m: 'assignees' }
const quickEdit = ref<{ cardId: string, mode: QuickEditMode } | null>(null)
const quickEditOpen = ref(false)
const quickEditCard = computed(() => quickEdit.value ? allCards.value.find(c => c.id === quickEdit.value!.cardId) ?? null : null)
watch(quickEditOpen, (open) => {
  if (open || !quickEdit.value) return
  const cardId = quickEdit.value.cardId
  // Back to the card once the dialog has closed (and returned focus to whatever it took it from).
  setTimeout(() => focusCard(cardId), 0)
})
watch(quickEditCard, (card) => {
  if (!card) quickEditOpen.value = false
})
onMounted(() => document.addEventListener('keydown', onCardKey))
onBeforeUnmount(() => document.removeEventListener('keydown', onCardKey))

/** Group chips on a column header; none for the group being shown when it is the column's only one. */
function columnChips(col: Column) {
  const groups = groupsForColumn(columnGroups.value, col.id)
  return shownGroup.value && groups.length === 1 ? [] : groups
}

function wipState(col: Column) {
  const count = lists.value[col.id]?.length ?? 0
  if (!col.wipLimit) return null
  return count > col.wipLimit ? 'over' : count === col.wipLimit ? 'full' : 'ok'
}

/** Sum of the estimates of the column's visible cards, or null when none has one. */
function columnPoints(col: Column) {
  const estimates = (lists.value[col.id] ?? []).filter(c => visibleIds.value.has(c.id) && c.estimate !== null).map(c => c.estimate!)
  return estimates.length ? Number(estimates.reduce((a, b) => a + b, 0).toFixed(2)) : null
}

/** Minutes logged on the column's visible cards (0 when none). */
function columnTime(col: Column) {
  return (lists.value[col.id] ?? []).reduce((sum, c) => visibleIds.value.has(c.id) ? sum + c.timeMinutes : sum, 0)
}

// A selected card being dragged takes the other selected cards along: they leave their
// places while it is dragged and gather around it on drop, in board order (`cardsMoved`).
// The dragged card is drawn as a stack with the group's size: a native drag picture
// (`cardDragData`, at the grab point) or, for touch drags, Sortable's clone of the
// card, which copies the count attribute set on it here.
const draggedCardId = ref<string | null>(null)
let grabPoint: Point | null = null
function rememberGrabPoint(e: PointerEvent) { grabPoint = { x: e.clientX, y: e.clientY } }
onMounted(() => document.addEventListener('pointerdown', rememberGrabPoint, true))
onBeforeUnmount(() => document.removeEventListener('pointerdown', rememberGrabPoint, true))
function cardDragData(dataTransfer: DataTransfer, el: HTMLElement) {
  dataTransfer.setData('Text', el.textContent ?? '')
  const others = dragCompanions(el.dataset.cardId)
  if (others.length) setStackDragImage(dataTransfer, el, others.length + 1, grabPoint)
}
function onCardDragStart(e: SortableEvent) {
  const el = e.item as HTMLElement
  draggedCardId.value = el.dataset.cardId ?? null
  const others = dragCompanions(draggedCardId.value ?? undefined)
  if (others.length) el.setAttribute(DRAG_COUNT_ATTR, String(others.length + 1))
  dragging.value = true
}
function onCardDragEnd(e: SortableEvent) {
  (e.item as HTMLElement).removeAttribute(DRAG_COUNT_ATTR)
  draggedCardId.value = null
  dragging.value = false
}
/** The other selected cards that go along with a drag of `cardId` (none when it is not selected). */
function dragCompanions(cardId: string | undefined) {
  if (!cardId || !selected.value.has(cardId)) return []
  return [...selected.value].filter(other => other !== cardId)
}
const groupDragging = computed(() => dragCompanions(draggedCardId.value ?? undefined).length > 0)
/**
 * Whether `cardId` travels with the card being dragged, so it leaves its place until the
 * drop. Hidden with the `hidden` class (HIDDEN_CLASS): Sortable skips such cards when it
 * looks for drop targets but still counts them in indexes, which keeps `newIndex` in step
 * with the column lists.
 */
function draggedAlong(cardId: string) {
  return groupDragging.value && cardId !== draggedCardId.value && selected.value.has(cardId)
}

/**
 * Classes of a card in the board view, as one string (or undefined), never an array or
 * object: a string compares equal across renders, so unchanged cards are not re-rendered.
 */
function boardCardClass(card: Card) {
  const classes = []
  if (!visibleIds.value.has(card.id) || draggedAlong(card.id)) classes.push(HIDDEN_CLASS)
  else if (carouselHidden.value.has(card.id)) classes.push(HIDDEN_CLASS)
  else if (carousels.value.has(card.columnId)) classes.push('carousel-slide')
  if (!canEditCard(card)) classes.push('card-locked')
  return classes.join(' ') || undefined
}

// Draggable handlers run after vue-draggable-plus has updated the bound arrays.
function onCardDrop(columnId: string, e: SortableEvent) {
  const droppedId = (e.item as HTMLElement).dataset.cardId
  const others = dragCompanions(droppedId)
  // A card dropped into a carousel becomes its shown card.
  if (droppedId && carouselColumns.isCollapsed(columnId)) nextTick(() => carouselShow(columnId, droppedId))
  nextTick(() => others.length ? cardsMoved(columnId, e.newIndex!, others) : cardMoved(columnId, e.newIndex!))
}

/**
 * Drop target of a collapsed column: its list stays empty, the dropped card
 * goes to the end of the column. The source list drops the card itself.
 */
const collapsedDropSink: Card[] = []
function onCollapsedDrop(columnId: string, e: SortableEvent) {
  const cardId = (e.item as HTMLElement).dataset.cardId
  const card = cardId ? Object.values(lists.value).flat().find(c => c.id === cardId) : undefined
  const others = dragCompanions(cardId)
  nextTick(() => {
    collapsedDropSink.length = 0
    if (card) moveCard(card, columnId, undefined, others)
  })
}
function onColumnDrop(e: SortableEvent) {
  nextTick(() => columnMoved(e.newIndex!))
}

// Inline column rename: double-click the title, Enter or blur saves, Escape cancels.
const renamingColumnId = ref<string | null>(null)
const columnTitleDraft = ref('')
function startColumnRename(col: Column) {
  if (!canEdit.value) return
  columnTitleDraft.value = col.title
  renamingColumnId.value = col.id
}
function finishColumnRename(col: Column, save: boolean) {
  if (renamingColumnId.value !== col.id) return
  renamingColumnId.value = null
  const title = columnTitleDraft.value.trim()
  if (save && title && title !== col.title) renameColumn(col, title)
}
function focusRenameInput(el: unknown) {
  if (el instanceof HTMLInputElement && document.activeElement !== el) {
    el.focus()
    el.select()
  }
}

/** Slider keys stay with the slider; Escape and Tab still reach the menu. */
function sliderMenuKey(e: KeyboardEvent) {
  if (e.key !== 'Escape' && e.key !== 'Tab') e.stopPropagation()
}

function columnMenu(col: Column) {
  const selectable = selectableInColumn(col.id)
  const allSelected = selectable.length > 0 && selectable.every(cardId => selected.value.has(cardId))
  // Personal display options, for everyone (viewers too).
  // Short labels under a "Cards" heading; auto-scroll reads "Auto-advance"
  // in a carousel column, where it steps through the cards instead.
  const carouselOn = carouselColumns.isCollapsed(col.id)
  const autoplayDirections = carouselOn ? ['forward', 'backward'] as const : rows.value ? ['right', 'left'] as const : ['down', 'up'] as const
  const display = [{
    label: t('board.column.cardsHeading'),
    type: 'label' as const,
  }, {
    label: t('board.column.carousel'),
    icon: 'i-lucide-gallery-horizontal-end',
    type: 'checkbox' as const,
    checked: carouselOn,
    onUpdateChecked: (on: boolean) => carouselColumns.setCollapsed(col.id, on),
  }, {
    label: t(carouselOn ? 'board.column.autoAdvance' : 'board.column.autoScroll'),
    icon: carouselOn ? 'i-lucide-circle-play' : 'i-lucide-infinity',
    type: 'checkbox' as const,
    checked: carouselAutoplay.speedOf(col.id) !== null,
    onUpdateChecked: (on: boolean) => {
      carouselAutoplay.setAutoplay(col.id, on ? AUTOPLAY_DEFAULT : null)
      if (on) carouselPaused.value.delete(col.id)
    },
  }, ...(carouselAutoplay.speedOf(col.id) === null ? [] : [{
    // Rendered by the `autoplay-speed` slot of the menu: a slider.
    label: t('board.column.autoplaySpeed'),
    icon: 'i-lucide-gauge',
    slot: 'autoplay-speed' as const,
    onSelect: (e: Event) => e.preventDefault(),
  }, {
    // Forward/backward through a carousel, else down/up (right/left when columns are rows).
    label: t('board.column.autoplayDirection', { direction: t(`board.column.direction.${autoplayDirections[Number(carouselAutoplay.reversed(col.id))]}`) }),
    icon: 'i-lucide-arrow-down-up',
    children: autoplayDirections.map((direction, i) => ({
      label: t(`board.column.direction.${direction}`),
      type: 'checkbox' as const,
      checked: carouselAutoplay.reversed(col.id) === (i === 1),
      onUpdateChecked: () => carouselAutoplay.setReversed(col.id, i === 1),
    })),
  }])]
  if (!canEdit.value) return [display]
  return [display, [
    { label: t('board.column.edit'), icon: 'i-lucide-pencil', onSelect: () => { editingColumn.value = col } },
    { label: t('board.column.colour'), icon: 'i-lucide-palette', onSelect: () => { colouringColumn.value = col } },
    { label: t('board.column.rules'), icon: 'i-lucide-zap', onSelect: () => { rulesColumn.value = col } },
    { label: t('board.column.automations'), icon: 'i-lucide-timer', onSelect: () => openAutomations(col.id) },
    { label: t('board.column.sortPriority'), icon: 'i-lucide-arrow-down-wide-narrow', disabled: (lists.value[col.id]?.length ?? 0) < 2, onSelect: () => sortColumnByPriority(col) },
    {
      label: t(allSelected ? 'board.column.deselectAll' : 'board.column.selectAll'),
      icon: allSelected ? 'i-lucide-square-x' : 'i-lucide-list-checks',
      disabled: !selectable.length,
      onSelect: () => toggleColumnSelection(col.id),
    },
    {
      label: t('columnGroups.menu'),
      icon: 'i-lucide-columns-3',
      children: [
        columnGroups.value.map(g => ({
          label: g.name,
          type: 'checkbox' as const,
          checked: g.columnIds.includes(col.id),
          onUpdateChecked: (member: boolean) => updateColumnGroup(g, { columnIds: toggleColumn(g.columnIds, col.id, member) }),
          onSelect: (e: Event) => e.preventDefault(),
        })),
        [{ label: t('columnGroups.manage'), icon: 'i-lucide-settings-2', onSelect: () => { columnGroupsOpen.value = true } }],
      ].filter(items => items.length),
    },
    { label: t('common.delete'), icon: 'i-lucide-trash', color: 'error' as const, onSelect: async () => {
      if (await confirm({ title: t('board.column.deleteConfirm', { title: col.title }), confirmLabel: t('common.delete') })) deleteColumn(col)
    } },
  ]]
}

// Board settings and actions in labelled sections, shared by the board menu and the settings
// page (?settings, see BoardSettings); owner-only items and empty sections drop out.
const d = (key: string) => t(`boardSettings.items.${key}`)
const boardSections = computed<BoardSettingsSection[]>(() => {
  const owner = isOwner.value
  const editable = owner && !archived.value
  const b = board.value
  return [
    { key: 'setup', label: t('board.menu.sections.setup'), items: [
      ...(canEdit.value
        ? [
            { key: 'tags', label: t('board.tags'), icon: 'i-lucide-tags', description: d('tags'), count: tags.value.length, settingsOnly: true, onSelect: () => { tagsOpen.value = true } },
            { key: 'fields', label: t('board.menu.fields'), icon: 'i-lucide-list-plus', description: d('fields'), count: fields.value.length, onSelect: () => { fieldsOpen.value = true } },
            { key: 'columnGroups', label: t('board.menu.columnGroups'), icon: 'i-lucide-columns-3', description: d('columnGroups'), count: columnGroups.value.length, onSelect: () => { columnGroupsOpen.value = true } },
            { key: 'assigneeGroups', label: t('board.menu.assigneeGroups'), icon: 'i-lucide-users', description: d('assigneeGroups'), count: assigneeGroups.value.length, onSelect: () => { assigneeGroupsOpen.value = true } },
          ]
        : []),
      { key: 'templates', label: t('board.menu.templates'), icon: 'i-lucide-file-stack', description: d('templates'), count: templates.value.length, onSelect: () => { templatesOpen.value = true } },
      ...(!offline.value ? [{ key: 'buttons', label: t('board.menu.buttons'), icon: 'i-lucide-zap', description: d('buttons'), count: buttons.value.length, onSelect: () => { buttonsOpen.value = true } }] : []),
      ...(editable ? [{ key: 'background', label: t('board.menu.background'), icon: 'i-lucide-image', description: d('background'), onSelect: () => { backgroundOpen.value = true } }] : []),
    ] },
    { key: 'automation', label: t('boardSettings.sections.automation'), items: [
      { key: 'automations', label: t('board.menu.automations'), icon: 'i-lucide-timer', description: d('automations'), count: automations.value.filter(a => !a.cardId).length, onSelect: () => openAutomations() },
      ...(limited.value ? [] : [{ key: 'rules', label: t('board.menu.rules'), icon: 'i-lucide-workflow', description: d('rules'), count: rules.value.length, onSelect: () => { boardRulesOpen.value = true } }]),
      ...(limited.value ? [] : [{ key: 'agentRules', label: t('board.menu.agentRules'), icon: 'i-lucide-bot-message-square', description: d('agentRules'), count: agentRules.value.length, onSelect: () => { agentRulesOpen.value = true } }]),
    ] },
    { key: 'people', label: t('boardSettings.sections.people'), items: [
      { key: 'members', label: t('board.members'), icon: 'i-lucide-users', description: d('members'), count: b?.members.filter(m => !m.isBot).length, settingsOnly: true, onSelect: () => { membersOpen.value = true } },
      ...(owner ? [{ key: 'bots', label: t('board.menu.bots'), icon: 'i-lucide-bot', description: d('bots'), count: b?.bots.length, onSelect: () => { botsOpen.value = true } }] : []),
      ...(editable ? [{ key: 'accessGroups', label: t('board.menu.accessGroups'), icon: 'i-lucide-shield', description: d('accessGroups'), count: b?.accessGroups.length, onSelect: () => { accessGroupsOpen.value = true } }] : []),
    ] },
    { key: 'integrations', label: t('boardSettings.sections.integrations'), items: owner
      ? [
          { key: 'webhooks', label: t('board.menu.webhooks'), icon: 'i-lucide-webhook', description: d('webhooks'), onSelect: () => { webhooksOpen.value = true } },
          { key: 'matrix', label: t('board.menu.matrix'), icon: 'i-lucide-message-square-share', description: b?.matrix ? t('boardSettings.matrixConnected', { room: b.matrix.roomName || b.matrix.roomId }) : d('matrix'), onSelect: () => { matrixOpen.value = true } },
          { key: 'gitIssues', label: t('board.menu.gitIssues'), icon: 'i-simple-icons-github', description: d('gitIssues'), onSelect: () => { gitIssuesOpen.value = true } },
        ]
      : [] },
    { key: 'history', label: t('board.menu.sections.history'), items: [
      { key: 'activity', label: t('board.menu.activity'), icon: 'i-lucide-history', description: d('activity'), onSelect: () => { activityOpen.value = true } },
      { key: 'snoozed', label: t('board.menu.snoozed'), icon: 'i-lucide-alarm-clock', description: d('snoozed'), onSelect: () => { snoozedOpen.value = true } },
      { key: 'archived', label: t('board.menu.archived'), icon: 'i-lucide-archive', description: d('archived'), onSelect: () => { archiveOpen.value = true } },
      ...(canEdit.value ? [{ key: 'trash', label: t('board.menu.trash'), icon: 'i-lucide-trash-2', description: d('trash'), onSelect: () => { trashOpen.value = true } }] : []),
    ] },
    { key: 'share', label: t('board.menu.sections.share'), items: [
      { key: 'copy', label: t('board.menu.copy'), icon: 'i-lucide-copy', description: d('copy'), onSelect: () => { copyOpen.value = true } },
      { key: 'exportJson', label: t('board.menu.exportJson'), icon: 'i-lucide-file-json', description: d('exportJson'), to: `${base}/api/boards/${id}/export?format=json`, external: true, download: true },
      { key: 'exportCsv', label: t('board.menu.exportCsv'), icon: 'i-lucide-file-spreadsheet', description: d('exportCsv'), to: `${base}/api/boards/${id}/export?format=csv`, external: true, download: true },
    ] },
    { key: 'display', label: t('board.menu.sections.display'), items: [
      {
        key: 'tagNames',
        label: t('board.menu.tagNames'),
        icon: 'i-lucide-tag',
        description: d('tagNames'),
        type: 'checkbox' as const,
        checked: labels.value.tagNames,
        onUpdateChecked: (tagNames: boolean) => setLabelDisplay({ tagNames }),
      },
      ...(columnGroups.value.length
        ? [{
            key: 'groupNames',
            label: t('board.menu.groupNames'),
            icon: 'i-lucide-columns-3',
            description: d('groupNames'),
            type: 'checkbox' as const,
            checked: labels.value.groupNames,
            onUpdateChecked: (groupNames: boolean) => setLabelDisplay({ groupNames }),
          }]
        : []),
      {
        key: 'rows',
        label: t('board.menu.rows'),
        icon: 'i-lucide-rows-3',
        description: d('rows'),
        type: 'checkbox' as const,
        checked: rows.value,
        onUpdateChecked: (value: boolean) => { rows.value = value },
      },
    ] },
    { key: 'manage', label: t('board.menu.sections.manage'), danger: true, items: owner
      ? [
          ...(archived.value
            ? [{ key: 'unarchive', label: t('board.menu.unarchive'), icon: 'i-lucide-archive-restore', description: d('unarchive'), action: t('board.unarchive'), onSelect: () => setArchived(false) }]
            : [
                { key: 'rename', label: t('board.menu.rename'), icon: 'i-lucide-pencil', menuOnly: true, onSelect: async () => {
                  const name = (await ask({ title: t('board.menu.rename'), label: t('board.menu.namePrompt'), initial: board.value?.name }))?.trim()
                  if (name) renameBoard(name)
                } },
                { key: 'archive', label: t('board.menu.archive'), icon: 'i-lucide-archive', description: d('archive'), action: t('boardSettings.archive'), onSelect: async () => {
                  if (await confirm({ title: t('board.menu.archiveConfirm'), confirmLabel: t('board.menu.archive'), color: 'primary' })) setArchived(true)
                } },
              ]),
          { key: 'delete', label: t('board.menu.delete'), icon: 'i-lucide-trash', color: 'error' as const, description: d('delete'), action: t('common.delete'), onSelect: () => { confirmDelete.value = true } },
        ]
      : [] },
  ]
})
const boardMenu = computed(() => [
  [{ label: t('boardSettings.title'), icon: 'i-lucide-settings', onSelect: () => { settingsOpen.value = true } }],
  ...boardMenuGroups(boardSections.value),
])
const shownSettings = computed(() => settingsSections(boardSections.value))

// The settings page replaces the board view while ?settings is in the URL (a direct link;
// the board stays loaded, so its dialogs and live updates keep working).
const settingsOpen = computed({
  get: () => route.query.settings !== undefined,
  set: (open) => { navigateTo({ query: { ...route.query, settings: open ? null : undefined } }) },
})
</script>

<template>
  <!-- Calendar, list, timeline and swimlane views fit the window below the site header and scroll inside it.
       The plain board view lets the page scroll, so its toolbar sticks below the site header. -->
  <div
    v-if="board"
    class="flex flex-col min-h-0"
    :class="!settingsOpen && (view !== 'board' || groupBy !== 'none') ? 'flex-none h-[calc(100dvh-var(--ui-header-height)-env(safe-area-inset-bottom))]' : 'flex-1'"
    :style="bgStyle"
  >
    <div class="sm:sticky sm:top-(--ui-header-height) z-20" :class="backed ? 'bg-default/85 backdrop-blur-sm' : 'bg-default/75 backdrop-blur'">
      <BoardTabs :active-id="id" />
      <div class="flex flex-wrap items-center gap-x-1 gap-y-2 sm:gap-3 px-2 sm:px-6 py-2 sm:py-2.5 border-b border-default">
        <UTooltip :text="t('board.allBoards')">
          <UButton to="/" icon="i-lucide-arrow-left" color="neutral" variant="ghost" :aria-label="t('board.allBoards')" />
        </UTooltip>
        <div class="min-w-0 max-sm:flex-1 flex items-center gap-1.5 text-base sm:text-lg">
          <template v-if="board.team">
            <ULink :to="`/teams/${board.team.id}`" class="text-muted hover:underline truncate shrink-[2]">
              {{ board.team.name }}
            </ULink>
            <span class="text-dimmed" aria-hidden="true">/</span>
          </template>
          <h1 class="font-semibold truncate">
            {{ board.name }}
          </h1>
        </div>
        <UTooltip :text="board.starred ? t('board.unstar') : t('board.star')">
          <UButton
            color="neutral"
            variant="ghost"
            :class="board.starred ? 'text-warning' : 'text-dimmed'"
            :aria-label="board.starred ? t('board.unstar') : t('board.star')"
            :aria-pressed="board.starred"
            @click="toggleStar(board)"
          >
            <template #leading>
              <UIcon name="i-lucide-star" mode="svg" class="size-5" :class="board.starred && '[&_*]:fill-current'" />
            </template>
          </UButton>
        </UTooltip>
        <BoardNotificationMenu :board="board" class="-ms-2" />
        <UBadge v-if="archived" color="warning" variant="subtle" icon="i-lucide-archive" :label="t('board.archivedBadge')" />
        <UTooltip v-else-if="offline" :text="t('pwa.readOnlyHint')">
          <UBadge color="warning" variant="subtle" icon="i-lucide-wifi-off" :label="t('pwa.readOnly')" />
        </UTooltip>
        <UTooltip v-else-if="limited" :text="t('memberAccess.limitedHint')">
          <UBadge color="warning" variant="subtle" icon="i-lucide-shield" :label="t('memberAccess.limitedBadge')" />
        </UTooltip>
        <UBadge v-else-if="!canEdit" color="neutral" variant="subtle" icon="i-lucide-eye" :label="t('board.viewOnly')" />
        <!-- Compacts step by step (useToolbarFit) before it wraps: data-c1 short filter count, c2 Views/Filters
             icon only, c3 view tabs icon only, c4 swimlane select icon only, c5 column tag select icon only.
             The search box takes up the space left over. -->
        <div v-show="!settingsOpen" ref="toolbar" class="group/tb relative order-last basis-full 2xl:order-none 2xl:basis-0 2xl:flex-1 min-w-0 flex flex-wrap items-center gap-2">
          <USeparator orientation="vertical" class="h-6 mx-1 hidden 2xl:block" />
          <SavedViewsMenu
            :views="savedViews"
            :current="currentView"
            :can-share="canEdit"
            :offline="offline"
            :create="addSavedView"
            :update="updateSavedView"
            :remove="deleteSavedView"
            @apply="applySavedView"
            @reset="resetView"
          />
          <UDropdownMenu v-if="canEdit && boardButtons.length" :items="boardButtonItems">
            <template #button-leading="{ item, ui }">
              <UIcon :name="item.icon" data-slot="itemLeadingIcon" :class="ui.itemLeadingIcon()" :style="{ color: item.iconColor }" />
            </template>
            <UButton icon="i-lucide-zap" color="neutral" variant="ghost" size="sm" :aria-label="t('buttons.boardButtons')">
              <span class="group-data-c2/tb:sr-only">{{ t('buttons.boardButtons') }}</span>
            </UButton>
          </UDropdownMenu>
          <!-- Tabs from sm up; a select on phones, where four icon tabs take too much room. -->
          <UTabs v-model="view" :items="viewItems" :content="false" size="sm" class="hidden sm:flex" :ui="{ label: 'group-data-c3/tb:sr-only' }" :aria-label="t('board.viewLabel')" />
          <USelect
            v-model="view"
            :items="viewItems"
            :icon="viewIcons[view]"
            class="sm:hidden shrink-0"
            :ui="iconOnlyOnPhones"
            :aria-label="t('board.viewLabel')"
          />
          <USelect
            v-if="view === 'board'"
            v-model="groupBy"
            :items="groupByOptions"
            :icon="groupByIcon"
            class="shrink-0 sm:w-40"
            :ui="iconOnlyAtC4"
            :aria-label="t('board.swimlanes')"
          />
          <USelect
            v-if="view === 'board' && columnGroups.length"
            v-model="columnGroupModel"
            :items="columnGroupItems"
            icon="i-lucide-columns-3"
            class="shrink-0 sm:w-40"
            :ui="iconOnlyAtC5"
            :aria-label="t('columnGroups.show')"
          >
            <template #leading="{ ui }">
              <span v-if="shownGroup?.color" class="size-3 rounded-full shrink-0 ring ring-default" :style="{ backgroundColor: shownGroup.color }" />
              <UIcon v-else name="i-lucide-columns-3" :class="ui.leadingIcon()" />
            </template>
            <template #item-leading="{ item }">
              <!-- Items align to the top, sized for a size-5 icon: centre the dot in that box. -->
              <span v-if="typeof item === 'object' && 'color' in item && item.color" class="size-5 shrink-0 flex items-center justify-center">
                <span class="size-3 rounded-full ring ring-default" :style="{ backgroundColor: item.color }" />
              </span>
            </template>
          </USelect>
          <USeparator orientation="vertical" class="h-6 mx-1 hidden sm:block" />
          <BoardFilters ref="filters" v-model="filter" class="flex-1 min-w-0 sm:flex-none sm:grow" :tags="tags" :fields="fields" :members="board.members" :assignee-groups="assigneeGroups" :shown="visibleIds.size" :total="allCards.length" />
          <USeparator orientation="vertical" class="h-6 mx-1 hidden 2xl:block" />
        </div>
        <div class="ms-auto flex items-center gap-1 sm:gap-2">
          <UAvatarGroup :max="4" size="sm" class="hidden sm:flex">
            <UAvatar v-for="m in board.members" :key="m.userId" v-bind="personAvatar(m)" />
          </UAvatarGroup>
          <UButton v-if="canEdit" icon="i-lucide-tags" color="neutral" variant="outline" :aria-label="t('board.tags')" @click="tagsOpen = true">
            <span class="hidden sm:inline">{{ t('board.tags') }}</span>
          </UButton>
          <UButton icon="i-lucide-users" color="neutral" variant="outline" :aria-label="t('board.members')" @click="membersOpen = true">
            <span class="hidden sm:inline">{{ t('board.members') }}</span>
          </UButton>
          <UDropdownMenu :items="boardMenu">
            <UButton icon="i-lucide-ellipsis" color="neutral" variant="ghost" :aria-label="t('board.actions')" />
          </UDropdownMenu>
        </div>
      </div>
    </div>

    <div v-if="archived" :class="backed && 'bg-default/85 backdrop-blur-sm'">
      <UAlert
        color="warning"
        variant="subtle"
        icon="i-lucide-archive"
        :title="t('board.archivedTitle')"
        :description="isOwner ? t('board.archivedOwner') : t('board.archivedMember')"
        :actions="isOwner ? [{ label: t('board.unarchive'), icon: 'i-lucide-archive-restore', color: 'warning', variant: 'solid', onClick: () => setArchived(false) }] : []"
        class="mx-4 sm:mx-6 my-3 w-auto"
      />
    </div>

    <LazyBoardSettings
      v-if="settingsOpen"
      :board="board"
      :sections="shownSettings"
      :can-rename="isOwner && !archived"
      :rename="renameBoard"
      @close="settingsOpen = false"
    />
    <div v-else-if="view === 'list'" class="flex-1 min-h-0 overflow-auto p-4 sm:p-6">
      <LazyBoardListView
        :class="panel"
        :cards="visibleCards"
        :columns="columns"
        :members="board.members"
        :tags="tags"
        :fields="fields"
        :can-edit="canEdit"
        :today="today"
        :selected-ids="selected"
        :widths-key="listWidthsKey(id)"
        @open="cardId => editingCardId = cardId"
        @move="(card, columnId) => moveCard(card, columnId)"
        @select="select"
      />
    </div>
    <div v-else-if="view === 'calendar'" class="flex-1 min-h-0 overflow-auto p-4 sm:p-6">
      <LazyBoardCalendarView
        :class="panel"
        :cards="visibleCards"
        :tags="tags"
        :can-edit="canEdit"
        :today="today"
        @open="cardId => editingCardId = cardId"
        @set-date="(card, patch) => updateCard(card, patch)"
        @dragging="v => dragging = v"
      />
    </div>
    <div v-else-if="view === 'timeline'" class="flex-1 min-h-0 overflow-auto p-4 sm:p-6">
      <LazyBoardTimelineView :class="panel" :cards="visibleCards" :columns="columns" :today="today" @open="cardId => editingCardId = cardId" />
    </div>
    <div v-else-if="groupBy !== 'none'" class="flex-1 min-h-0 overflow-auto">
      <LazyBoardSwimlanes
        :class="panel"
        :group-by="groupBy"
        :columns="shownColumns"
        :column-width="columnWidths.widthOf"
        :collapsed="collapsedColumns.isCollapsed"
        :outline="board.columnOutline"
        :lists="lists"
        :tags="tags"
        :fields="fields"
        :members="board.members"
        :visible-ids="visibleIds"
        :blocked-ids="blockedIds"
        :blocking-ids="blockingIds"
        :can-edit="canEdit"
        :drag-disabled="dragDisabled"
        :today="today"
        @open="cardId => editingCardId = cardId"
        @delete="deleteCard"
        @move="moveToLane"
        @dragging="v => dragging = v"
        :buttons="cardButtons"
        :button-align="board.buttonAlign"
        @rename="(card, title) => updateCard(card, { title })"
        @complete="(card, value) => setCardCompleted(card, value)"
        @collapse="(columnId, value) => collapsedColumns.setCollapsed(columnId, value)"
        @run-button="(b, card) => runButton(b, card)"
      />
    </div>
    <div v-else class="flex-1" :class="rows ? 'min-h-0 overflow-y-auto' : 'overflow-x-auto snap-x snap-proximity sm:snap-none scroll-px-3'">
      <div class="flex gap-3 sm:gap-4 p-3 sm:p-6" :class="rows ? 'flex-col' : 'items-start min-h-full w-max min-w-full'">
        <VueDraggable
          v-model="columns"
          :disabled="!canEdit || !!shownGroup"
          handle=".column-handle"
          :animation="150"
          class="flex gap-4"
          :class="rows ? 'flex-col' : 'items-start'"
          @start="dragging = true"
          @end="dragging = false"
          @update="onColumnDrop"
        >
          <section
            v-for="col in columns"
            v-show="shownColumnIds.has(col.id)"
            :key="col.id"
            class="ui-column group/col relative rounded-lg"
            :class="[
              !effectiveColumnOutline(col, board.columnOutline) && ['ring', wipState(col) === 'over' ? 'ring-error' : 'ring-default'],
              backed ? 'bg-elevated/95 shadow-lg' : 'bg-elevated/60',
              !rows ? 'shrink-0 snap-start flex flex-col max-h-[calc(100dvh-14rem)]' : collapsedColumns.isCollapsed(col.id) ? 'flex flex-col' : 'grid grid-cols-1 sm:grid-cols-[16rem_minmax(0,1fr)] sm:grid-rows-[auto_auto_1fr]',
            ]"
            :style="[rows ? {} : collapsedColumns.isCollapsed(col.id) ? { width: `${COLLAPSED_COLUMN_WIDTH}px` } : columnWidths.styleOf(col.id), columnOutlineStyle(effectiveColumnOutline(col, board.columnOutline), wipState(col) === 'over', col.color) ?? {}]"
            @pointerenter="enterCarousel(col.id, $event)"
            @pointerleave="leaveCarousel(col.id, $event)"
            @focusin="keyboardFocus($event.target) && holdCarousel(col.id, true)"
            @focusout="releaseCarouselFocus(col.id, $event)"
          >
            <!-- Collapsed: a narrow strip with the title and card count; click expands. Drag it to move the column; drop a card on it to move the card to the end. -->
            <VueDraggable
              v-if="collapsedColumns.isCollapsed(col.id)"
              :model-value="collapsedDropSink"
              :group="{ name: 'cards', put: canAddToColumn(col.id) }"
              :disabled="dragDisabled"
              draggable="[data-card-id]"
              class="flex flex-col rounded-lg has-[[data-card-id]]:ring-2 has-[[data-card-id]]:ring-primary [&>[data-card-id]]:hidden"
              :data-collapsed-column="col.id"
              @add="onCollapsedDrop(col.id, $event)"
            >
              <button
                type="button"
                class="flex items-center gap-2 rounded-lg cursor-pointer hover:bg-accented/40 focus-visible:outline-2 focus-visible:outline-primary"
                :class="[rows ? 'px-3 py-2 text-left' : 'flex-col py-2 min-h-40', canEdit && !shownGroup && 'column-handle']"
                :style="col.color ? { backgroundColor: col.color, color: contrastText(col.color) } : undefined"
                :aria-label="t('board.column.expand', { title: col.title, count: lists[col.id]?.length ?? 0 })"
                :title="t('board.column.expand', { title: col.title, count: lists[col.id]?.length ?? 0 })"
                @click="collapsedColumns.setCollapsed(col.id, false)"
              >
                <UIcon :name="rows ? 'i-lucide-unfold-vertical' : 'i-lucide-unfold-horizontal'" class="size-4 shrink-0" :class="!col.color && 'text-dimmed'" />
                <UBadge
                  :color="wipState(col) === 'over' ? 'error' : wipState(col) === 'full' ? 'warning' : 'neutral'"
                  :variant="wipState(col) === 'over' ? 'solid' : 'soft'"
                  size="sm"
                  :label="col.wipLimit ? `${lists[col.id]?.length ?? 0}/${col.wipLimit}` : String(lists[col.id]?.length ?? 0)"
                />
                <span class="font-medium whitespace-nowrap overflow-hidden text-ellipsis" :class="rows ? 'min-w-0' : '[writing-mode:vertical-rl] max-h-[calc(100dvh-20rem)]'">{{ col.title }}</span>
              </button>
            </VueDraggable>
            <template v-else>
              <UTooltip v-if="!rows" :content="{ side: 'right' }" :text="t('board.column.resizeHint')">
                <div
                  role="separator"
                  aria-orientation="vertical"
                  tabindex="0"
                  :aria-label="t('board.column.resize')"
                  :aria-valuenow="columnWidths.widthOf(col.id)"
                  :aria-valuemin="COLUMN_WIDTH_MIN"
                  :aria-valuemax="COLUMN_WIDTH_MAX"
                  class="absolute inset-y-0 -right-2.5 z-10 w-3 cursor-col-resize touch-none group/resize flex justify-center focus:outline-none"
                  @pointerdown="columnWidths.startResize(col.id, $event)"
                  @dblclick="columnWidths.resetWidth(col.id)"
                  @keydown="columnWidths.onResizeKey(col.id, $event)"
                >
                  <span
                    class="w-0.5 h-full rounded-full transition-colors group-hover/resize:bg-primary group-focus-visible/resize:bg-primary"
                    :class="columnWidths.resizing.value === col.id ? 'bg-primary' : 'bg-transparent'"
                  />
                </div>
              </UTooltip>
              <!-- Row 1: grip, title (wraps, never hidden), count, collapse, menu. Row 2 (when there is any): rules, points, time. -->
              <header
                class="@container flex flex-col gap-1.5 px-3 py-2 rounded-t-lg"
                :class="rows && 'sm:col-start-1 sm:row-start-1 sm:rounded-tr-none'"
                :style="col.color ? { backgroundColor: col.color, color: contrastText(col.color) } : undefined"
              >
                <div class="flex items-start gap-2">
                  <UIcon v-if="canEdit && !shownGroup" name="i-lucide-grip-vertical" class="column-handle cursor-grab shrink-0 mt-1 pointer-coarse:size-6 pointer-coarse:mt-0.5" :class="col.color ? 'opacity-60' : 'text-dimmed'" />
                  <input
                    v-if="renamingColumnId === col.id"
                    :ref="focusRenameInput"
                    v-model="columnTitleDraft"
                    maxlength="100"
                    :aria-label="t('board.column.titlePrompt')"
                    class="min-w-0 flex-1 font-medium bg-default text-default rounded px-1 -mx-1 outline-none ring ring-primary"
                    @keydown.enter.prevent="finishColumnRename(col, true)"
                    @keydown.esc.stop.prevent="finishColumnRename(col, false)"
                    @blur="finishColumnRename(col, true)"
                  >
                  <h2
                    v-else
                    class="min-w-0 flex-1 font-medium leading-6 wrap-break-word"
                    :class="canEdit && 'cursor-text select-none'"
                    @dblclick="startColumnRename(col)"
                  >
                    {{ col.title }}
                  </h2>
                  <div class="flex items-center gap-0.5 shrink-0 min-h-6">
                    <UTooltip v-if="col.wipLimit" :text="wipState(col) === 'over' ? t('board.column.overWip', { limit: col.wipLimit }) : t('board.column.wip', { limit: col.wipLimit })">
                      <UBadge
                        :color="wipState(col) === 'over' ? 'error' : wipState(col) === 'full' ? 'warning' : 'neutral'"
                        :variant="wipState(col) === 'over' ? 'solid' : 'soft'"
                        size="sm"
                        class="hidden @min-[15rem]:inline-flex"
                        :label="`${lists[col.id]?.length ?? 0}/${col.wipLimit}`"
                      />
                    </UTooltip>
                    <UBadge v-else color="neutral" variant="soft" size="sm" class="hidden @min-[15rem]:inline-flex" :label="String(lists[col.id]?.length ?? 0)" />
                    <UTooltip :text="t('board.column.collapse')">
                      <UButton
                        :icon="rows ? 'i-lucide-fold-vertical' : 'i-lucide-fold-horizontal'"
                        size="xs"
                        color="neutral"
                        variant="ghost"
                        :class="[collapseButtonClass, col.color && 'text-inherit hover:bg-black/10']"
                        :aria-label="t('board.column.collapse')"
                        @click="collapsedColumns.setCollapsed(col.id, true)"
                      />
                    </UTooltip>
                    <UDropdownMenu :items="columnMenu(col)">
                      <template #autoplay-speed="{ item }">
                        <UIcon :name="item.icon!" class="shrink-0 size-5 text-dimmed" />
                        <span class="shrink-0">{{ item.label }}</span>
                        <!-- Keep the slider's own keys and drags from the menu's item navigation and focus.
                             Menu items align their children to the top (items-start), so centre the slider on the label. -->
                        <div class="flex-1 min-w-24 px-1 self-center flex items-center" @keydown="sliderMenuKey" @pointermove.stop @pointerdown.stop>
                          <USlider
                            :model-value="carouselAutoplay.speedOf(col.id) ?? AUTOPLAY_DEFAULT"
                            :min="AUTOPLAY_MIN"
                            :max="AUTOPLAY_MAX"
                            :step="1"
                            size="sm"
                            :tooltip="true"
                            :aria-label="item.label"
                            @update:model-value="(v) => carouselAutoplay.setAutoplay(col.id, typeof v === 'number' ? v : AUTOPLAY_DEFAULT)"
                          />
                        </div>
                      </template>
                      <UButton icon="i-lucide-ellipsis" size="xs" color="neutral" variant="ghost" class="pointer-coarse:p-1.5" :aria-label="t('board.column.actions')" :class="col.color && 'text-inherit hover:bg-black/10'" />
                    </UDropdownMenu>
                  </div>
                </div>
                <!-- Narrow columns (header under 15rem) show the count here instead of in row 1, leaving the title more room. -->
                <div
                  class="flex flex-wrap items-center gap-x-2.5 gap-y-1 -mt-1"
                  :class="[
                    canEdit && !shownGroup && 'pl-6 pointer-coarse:pl-8',
                    col.color ? 'opacity-80' : 'text-muted',
                    !(col.rules.length || columnPoints(col) !== null || columnTime(col)) && '@min-[15rem]:hidden',
                  ]"
                >
                  <UTooltip v-if="col.wipLimit" :text="wipState(col) === 'over' ? t('board.column.overWip', { limit: col.wipLimit }) : t('board.column.wip', { limit: col.wipLimit })">
                    <UBadge
                      :color="wipState(col) === 'over' ? 'error' : wipState(col) === 'full' ? 'warning' : 'neutral'"
                      :variant="wipState(col) === 'over' ? 'solid' : 'soft'"
                      size="sm"
                      class="@min-[15rem]:hidden"
                      :label="`${lists[col.id]?.length ?? 0}/${col.wipLimit}`"
                    />
                  </UTooltip>
                  <UBadge v-else color="neutral" variant="soft" size="sm" class="@min-[15rem]:hidden" :label="String(lists[col.id]?.length ?? 0)" />
                  <UTooltip v-if="col.rules.length" :text="t('board.column.ruleCount', { count: col.rules.length }, col.rules.length)">
                    <span class="inline-flex items-center gap-0.5 text-xs font-medium tabular-nums">
                      <UIcon name="i-lucide-zap" class="size-3.5 shrink-0" />{{ col.rules.length }}
                    </span>
                  </UTooltip>
                  <UTooltip v-if="columnPoints(col) !== null" :text="filtering ? t('board.column.pointsShown', { points: formatPoints(columnPoints(col)!, i18n) }) : formatPoints(columnPoints(col)!, i18n)">
                    <span class="inline-flex items-center gap-0.5 text-xs font-medium tabular-nums">
                      <UIcon name="i-lucide-sigma" class="size-3.5 shrink-0" />{{ columnPoints(col) }}
                    </span>
                  </UTooltip>
                  <UTooltip v-if="columnTime(col)" :text="t(filtering ? 'board.column.timeShown' : 'board.column.timeLogged', { time: formatDuration(columnTime(col), t) })">
                    <span class="inline-flex items-center gap-0.5 text-xs font-medium tabular-nums">
                      <UIcon name="i-lucide-timer" class="size-3.5 shrink-0" />{{ formatDuration(columnTime(col), t) }}
                    </span>
                  </UTooltip>
                </div>
                <!-- On a coloured header the chips sit on a translucent strip so chips of the column's own colour stay visible. -->
                <div
                  v-if="columnChips(col).length"
                  class="flex flex-wrap items-center gap-1"
                  :class="col.color ? '-mx-1.5 mt-0.5 px-1.5 py-1.5 rounded-md bg-default/60' : 'border-t border-current/15 pt-1.5'"
                >
                  <UTooltip v-for="g in columnChips(col)" :key="g.id" :disabled="labels.groupNames" :text="g.name">
                    <button
                      type="button"
                      class="cursor-pointer rounded ring ring-inset ring-black/10 hover:opacity-80"
                      :style="g.color ? { backgroundColor: g.color, color: contrastText(g.color) } : undefined"
                      :class="[!g.color && 'bg-accented text-default', labels.groupNames ? 'inline-flex items-center gap-1 px-1.5 text-xs leading-5' : 'h-2 w-8 rounded-full']"
                      :aria-label="t('columnGroups.showOnly', { name: g.name })"
                      @click="showColumnGroup(g.id)"
                    >
                      <template v-if="labels.groupNames">
                        <UIcon name="i-lucide-columns-3" class="size-3 shrink-0" />{{ g.name }}
                      </template>
                    </button>
                  </UTooltip>
                </div>
              </header>

              <VueDraggable
                v-model="lists[col.id]!"
                :group="{ name: 'cards', put: canAddToColumn(col.id) }"
                :disabled="dragDisabled"
                :animation="150"
                :delay="200"
                :delay-on-touch-only="true"
                :touch-start-threshold="5"
                :force-auto-scroll-fallback="true"
                :scroll-sensitivity="80"
                :scroll-speed="16"
                filter=".card-title-edit, .card-locked"
                :prevent-on-filter="false"
                ghost-class="opacity-40"
                :set-data="cardDragData"
                class="flex gap-2 px-3 py-2"
                :data-loop-list="col.id"
                :class="[rows ? 'items-start min-h-24 overflow-x-auto sm:col-start-2 sm:row-start-1 sm:row-span-3 *:shrink-0 *:w-(--card-width)' : 'flex-col min-h-8 overflow-y-auto', loopingColumns.has(col.id) && '[overflow-anchor:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden']"
                :style="rows ? { '--card-width': `${columnWidths.widthOf(col.id) - 24}px` } : undefined"
                @start="onCardDragStart"
                @end="onCardDragEnd"
                @add="onCardDrop(col.id, $event)"
                @update="onCardDrop(col.id, $event)"
              >
                <BoardCard
                  v-for="card in columnCards(col.id)"
                  :key="card.id"
                  :class="boardCardClass(card)"
                  :data-card-id="card.id"
                  :card="card"
                  :tags="tags"
                  :fields="fields"
                  :members="board.members"
                  :can-edit="canEditCard(card)"
                  :selectable="!limited"
                  :today="today"
                  :blocked="blockedIds.has(card.id)"
                  :blocking="blockingIds.has(card.id)"
                  :selected="selected.has(card.id)"
                  :selecting="selecting"
                  @open="editingCardId = card.id"
                  @delete="deleteCard(card)"
                  @select="range => toggleSelected(card.id, range)"
                  :buttons="cardButtons"
                  :button-align="board.buttonAlign"
                  @rename="title => updateCard(card, { title })"
                  @complete="value => setCardCompleted(card, value)"
                  @run-button="b => runButton(b, card)"
                />
                <!-- Auto-play scrolling: copies of the cards after the real ones, so the list goes round without a jump. Display only. -->
                <div v-if="loopCopies(col.id).length" data-loop-copy inert aria-hidden="true" class="contents pointer-events-none">
                  <BoardCard
                    v-for="card in loopCopies(col.id)"
                    :key="card.id"
                    :class="rows && 'shrink-0 w-(--card-width)'"
                    :card="card"
                    :tags="tags"
                    :fields="fields"
                    :members="board.members"
                    :can-edit="false"
                    :selectable="false"
                    :today="today"
                    :blocked="blockedIds.has(card.id)"
                    :blocking="blockingIds.has(card.id)"
                    :selected="false"
                    :selecting="false"
                    :buttons="cardButtons"
                    :button-align="board.buttonAlign"
                  />
                </div>
              </VueDraggable>

              <!-- Carousel: one card at a time; previous / next and the position. -->
              <div
                v-if="carousels.get(col.id)?.ids.length"
                class="px-3 pb-2 flex items-center justify-center gap-2 text-sm text-muted"
                :class="rows && 'sm:col-start-1 sm:row-start-2 sm:justify-start'"
              >
                <UButton
                  icon="i-lucide-chevron-left"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :disabled="carouselAutoplay.speedOf(col.id) === null && carousels.get(col.id)!.index <= 0"
                  :aria-label="t('board.column.carouselPrev')"
                  @click="carouselGo(col.id, -1, carouselAutoplay.speedOf(col.id) !== null)"
                />
                <span :aria-live="carouselPlaying(col.id) ? 'off' : 'polite'" class="tabular-nums" :aria-label="t('board.column.carouselPosition', { n: carousels.get(col.id)!.index + 1, count: carousels.get(col.id)!.ids.length })">{{ carousels.get(col.id)!.index + 1 }} / {{ carousels.get(col.id)!.ids.length }}</span>
                <UButton
                  icon="i-lucide-chevron-right"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :disabled="carouselAutoplay.speedOf(col.id) === null && carousels.get(col.id)!.index >= carousels.get(col.id)!.ids.length - 1"
                  :aria-label="t('board.column.carouselNext')"
                  @click="carouselGo(col.id, 1, carouselAutoplay.speedOf(col.id) !== null)"
                />
                <UButton
                  v-if="carouselAutoplay.speedOf(col.id) !== null && carousels.get(col.id)!.ids.length > 1"
                  :icon="carouselPlaying(col.id) ? 'i-lucide-pause' : 'i-lucide-play'"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :aria-label="carouselPlaying(col.id) ? t('board.column.carouselPause') : t('board.column.carouselPlay')"
                  @click="toggleCarouselPause(col.id)"
                />
              </div>

              <div v-if="canAddToColumn(col.id)" class="px-3 pb-3 flex items-start gap-1" :class="rows && 'sm:col-start-1 sm:row-start-3 sm:pt-1'">
                <InlineAdd :ref="el => { cardAdds[col.id] = el as { open: () => void } | null }" :label="t('board.addCard')" :placeholder="t('board.cardTitle')" :maxlength="CARD_TITLE_MAX" openable class="flex-1 min-w-0" @add="(title, open) => addCardAndReveal(col.id, title, open)" />
                <UDropdownMenu v-if="templates.length" :items="templateMenu(col)" :content="{ align: 'end' }">
                  <UTooltip :text="t('board.fromTemplate')">
                    <UButton color="neutral" variant="ghost" icon="i-lucide-file-plus" :aria-label="t('board.addFromTemplate')" />
                  </UTooltip>
                </UDropdownMenu>
              </div>
            </template>
          </section>
        </VueDraggable>

        <div v-if="canEdit" class="w-72 max-w-[calc(100vw-3rem)] shrink-0 snap-start" :class="backed && 'bg-default/85 backdrop-blur-sm rounded-lg p-1'">
          <InlineAdd :label="t('board.addColumn')" :placeholder="t('board.columnTitle')" @add="title => addColumn(title, shownGroup?.id)" />
        </div>
      </div>
    </div>

    <LazyBulkActionsBar
      v-if="selecting"
      :count="selected.size"
      :columns="columns"
      :tags="tags"
      :members="board.members"
      :assignee-groups="assigneeGroups"
      @apply="applyBulk"
      @clear="clearSelection"
    />
    <LazyCardQuickEdit
      v-if="quickEdit && quickEditCard"
      v-model:open="quickEditOpen"
      :card="quickEditCard"
      :mode="quickEdit.mode"
      :tags="tags"
      :members="board.members"
      @update="patch => updateCard(quickEditCard!, patch)"
    />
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
      :move-column-ids="limited ? columns.filter(c => canAddToColumn(c.id)).map(c => c.id) : undefined"
      :is-owner="isOwner && !archived"
      :can-react="!archived && !offline"
      :create-tag="addTag"
      :remote-version="remoteVersion"
      :template="editingTemplate"
      :link="editingTemplate ? undefined : cardLink"
      :matrix="board.matrix"
      :automation-count="editingTemplate ? undefined : cardAutomationCount(editingCard.id)"
      :recurrence="editingTemplate ? recurrences.find(r => r.templateId === editingCard!.id) ?? null : null"
      @update-tag="updateTag"
      @save="patch => updateCard(editingCard!, patch)"
      @counts="counts => setCardCounts(editingCard!, counts)"
      @archive="archiveCard(editingCard!)"
      @snooze="until => snoozeCard(editingCard!, until)"
      @complete="value => setCardCompleted(editingCard!, value)"
      @delete="editingTemplate ? deleteTemplate(editingCard!) : deleteCard(editingCard!)"
      @save-template="withAssignees => saveAsTemplate(editingCard!, withAssignees)"
      @set-recurrence="input => setRecurrence(editingCard!, input)"
      @delete-recurrence="deleteRecurrence(editingCard!)"
      @open-card="openLinkedCard"
      @link="(link, added) => cardLinkChanged(editingCard!, link, added)"
      @set-field="(field, value) => setFieldValue(editingCard!, field, value)"
      @move="columnId => moveCard(editingCard!, columnId)"
      :buttons="editingTemplate ? undefined : cardButtons"
      :button-align="board.buttonAlign"
      @automations="openAutomations(null, editingCard!.id)"
      @run-button="b => runButton(b, editingCard!)"
      @button-on-card="(b, on) => setButtonOnCard(b, editingCard!, on)"
    />
    <LazyColumnEditModal
      v-if="editingColumn"
      v-model:open="columnEditOpen"
      :column="editingColumn"
      @save="value => editColumn(editingColumn!, value)"
    />
    <LazyColumnColorModal
      v-if="colouringColumn"
      v-model:open="colourOpen"
      :title="colouringColumn.title"
      :color="colouringColumn.color"
      :outline="colouringColumn.outline"
      :board-outline="board.columnOutline"
      @save="value => setColumnAppearance(colouringColumn!, value)"
    />
    <LazyColumnRulesModal
      v-if="rulesColumn"
      v-model:open="rulesOpen"
      :column="rulesColumn"
      :tags="tags"
      :members="board?.members ?? []"
      :cards="lists[rulesColumn.id] ?? []"
      :buttons="manageableCardButtons"
      :rule-buttons="sharedCardButtons"
      :column-ids="columns.map(c => c.id)"
      @add="(rule, applyToExisting) => addColumnRule(rulesColumn!, rule, applyToExisting)"
      @delete="rule => deleteColumnRule(rulesColumn!, rule)"
      @button-columns="setButtonColumns"
    />
    <LazyTagsModal
      v-if="opened.tags"
      v-model:open="tagsOpen"
      :tags="tags"
      @create="addTag"
      @update="updateTag"
      @delete="deleteTag"
    />
    <LazyBoardFieldsModal
      v-if="opened.fields"
      v-model:open="fieldsOpen"
      v-model:fields="fields"
      @create="addField"
      @update="updateField"
      @move="fieldMoved"
      @delete="deleteField"
    />
    <LazyBoardButtonsModal
      v-if="opened.buttons"
      v-model:open="buttonsOpen"
      :buttons="buttons"
      :columns="columns"
      :tags="tags"
      :members="board.members"
      :can-edit="canEdit"
      :create="addButton"
      :update="updateButton"
      :remove="deleteButton"
      :align="board.buttonAlign"
      :can-set-align="isOwner && !archived && !offline"
      @set-align="setButtonAlign"
    />
    <LazyColumnGroupsModal
      v-if="opened.columnGroups"
      v-model:open="columnGroupsOpen"
      v-model:groups="columnGroups"
      :columns="columns"
      @create="addColumnGroup"
      @update="updateColumnGroup"
      @move="columnGroupMoved"
      @delete="deleteColumnGroup"
    />
    <LazyAssigneeGroupsModal
      v-if="opened.assigneeGroups"
      v-model:open="assigneeGroupsOpen"
      :groups="assigneeGroups"
      :members="board.members"
      @create="addAssigneeGroup"
      @update="updateAssigneeGroup"
      @delete="deleteAssigneeGroup"
    />
    <LazyArchiveSlideover
      v-if="opened.archive"
      v-model:open="archiveOpen"
      :board-id="board.id"
      :columns="columns"
      :can-edit="canEdit"
      :version="remoteVersion"
      :restore="restoreCard"
      :remove="deleteArchivedCard"
    />
    <LazySnoozedSlideover
      v-if="opened.snoozed"
      v-model:open="snoozedOpen"
      :board-id="board.id"
      :columns="columns"
      :can-edit="canEdit"
      :version="remoteVersion"
      :wake="wakeCard"
    />
    <LazyTrashSlideover
      v-if="opened.trash"
      v-model:open="trashOpen"
      :board-id="board.id"
      :columns="columns"
      :version="remoteVersion"
      :restore="restoreTrashedCard"
    />
    <LazyTemplatesSlideover
      v-if="opened.templates"
      v-model:open="templatesOpen"
      :templates="templates"
      :recurrences="recurrences"
      :columns="columns"
      :can-edit="canEdit"
      @open="openTemplate"
      @delete="deleteTemplate"
    />
    <LazyBoardRulesModal
      v-if="boardRulesOpen"
      v-model:open="boardRulesOpen"
      :rules="rules"
      :tags="tags"
      :columns="columns"
      :members="board?.members ?? []"
      :can-edit="canEdit"
      @add="addRule"
      @update="updateRule"
      @delete="deleteRule"
    />
    <LazyBoardAgentRulesModal
      v-if="agentRulesOpen"
      v-model:open="agentRulesOpen"
      :board-id="board.id"
      :rules="agentRules"
      :tags="tags"
      :columns="columns"
      :members="board?.members ?? []"
      :can-edit="canEdit"
      @add="addAgentRule"
      @import="importAgentRules"
      @update="updateAgentRule"
      @delete="deleteAgentRule"
    />
    <!-- Mounted on open, so its portal comes after an open card dialog and stacks over it. -->
    <LazyBoardAutomationsModal
      v-if="automationsOpen"
      v-model:open="automationsOpen"
      :automations="automations"
      :tags="tags"
      :columns="columns"
      :column-id="automationsColumnId"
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
    <LazyBoardActivitySlideover v-if="opened.activity" v-model:open="activityOpen" :board-id="board.id" :version="remoteVersion" />
    <LazyBoardBackgroundModal
      v-if="isOwner && opened.background"
      v-model:open="backgroundOpen"
      :owner="board.id"
      :background="board.background"
      :accent="board.accent"
      :column-outline="board.columnOutline"
      :upload="uploadBackground"
      @set="setBackground"
      @set-accent="setAccent"
      @set-column-outline="setColumnOutline"
    />
    <LazyBotsSlideover
      v-if="isOwner && opened.bots"
      v-model:open="botsOpen"
      :board-id="board.id"
      :bots="board.bots ?? []"
      :columns="columns"
      :limited-ids="limitedIds"
      :can-limit="!archived"
      @limit="botId => limitingUserId = botId"
      @changed="refresh"
    />
    <LazyWebhooksSlideover v-if="isOwner && opened.webhooks" v-model:open="webhooksOpen" :board-id="board.id" />
    <LazyMatrixSlideover v-if="isOwner && opened.matrix" v-model:open="matrixOpen" :board-id="board.id" :room="board.matrix" @update:room="setMatrixRoom" />
    <LazyGitIssuesSlideover v-if="isOwner && opened.gitIssues" v-model:open="gitIssuesOpen" :board-id="board.id" :columns="board.columns" />
    <LazyCopyBoardModal v-if="opened.copy" v-model:open="copyOpen" :board-id="board.id" :board-name="board.name" :team-id="board.team?.id ?? null" />
    <LazyMembersSlideover
      v-if="opened.members"
      v-model:open="membersOpen"
      :title="t('board.membersTitle')"
      :description="board.team ? t('board.membersTeam', { team: board.team.name }) : t('board.membersPersonal')"
      :endpoint="`/api/boards/${board.id}/members`"
      :members="panelMembers"
      :invites="board.invites"
      :invites-endpoint="`/api/boards/${board.id}/invites`"
      :can-manage="isOwner"
      :limited-ids="limitedIds"
      :limit-groups="limitGroups"
      :can-limit="canLimit"
      @limit="userId => limitingUserId = userId"
      @changed="refresh"
      @left="navigateTo('/')"
    />
    <LazyMemberAccessModal
      v-if="limitingMember"
      v-model:open="accessOpen"
      :member="limitingMember"
      :columns="columns"
      :cards="allCards"
      :tags="board.tags"
      :column-groups="board.columnGroups"
      :access="board.memberAccess[limitingMember.userId] ?? null"
      :groups="board.accessGroups"
      :saving="accessSaving"
      @save="saveAccess"
      @join="joinAccessGroup"
      @remove="saveAccess(null)"
    />
    <LazyAccessGroupsModal
      v-if="isOwner && opened.accessGroups"
      v-model:open="accessGroupsOpen"
      :groups="board.accessGroups"
      :members="board.members"
      :columns="columns"
      :cards="allCards"
      :tags="board.tags"
      :column-groups="board.columnGroups"
      :saving="accessSaving"
      @create="createAccessGroup"
      @update="updateAccessGroup"
      @delete="deleteAccessGroup"
    />

    <UModal v-model:open="confirmDelete" :title="t('board.deleteTitle')" :description="t('board.deleteDescription')">
      <template #footer>
        <div class="flex justify-end gap-2 w-full">
          <UButton color="neutral" variant="ghost" :label="t('common.cancel')" @click="confirmDelete = false" />
          <UButton color="error" :label="t('board.menu.delete')" @click="deleteBoard" />
        </div>
      </template>
    </UModal>
  </div>
</template>
