<script setup lang="ts">
import { priorities, type AssigneeGroup, type BoardField, type Card, type CardLink, type CardPatch, type CardRecurrence, type Column, type FieldValue, type Member, type RecurrenceInput, type Tag } from '#shared/types/board'
import type { CardCounts } from '~/composables/useBoard'
import { CARD_TITLE_MAX } from '#shared/cards'
import type { BoardMatrixRoom } from '#shared/types/matrix'
import { buttonAlignClass, buttonShownIn, buttonShownOn, type BoardButton, type ButtonAlign } from '#shared/buttons'

// Absent optional booleans would become false; undefined keeps the fallback.
const props = withDefaults(defineProps<{
  card: Card
  members: Member[]
  /** Picking one in the assignee select adds its members. */
  assigneeGroups?: AssigneeGroup[]
  tags: Tag[]
  /** Custom fields; their values save at once, not with the form. */
  fields: BoardField[]
  /** The board's unarchived cards and its columns, for links. */
  cards: Card[]
  columns: Column[]
  canEdit: boolean
  /** Comments and time entries (commenters too); defaults to canEdit. */
  canComment?: boolean
  /** Creating card tags (board structure); defaults to canEdit. Off for limited members. */
  canCreateTags?: boolean
  /** Columns the card may move into; all when absent (limited members: their editable ones). */
  moveColumnIds?: string[]
  isOwner: boolean
  /** Comment reactions: everyone on the board while it is not archived (and online). */
  canReact?: boolean
  createTag: (tag: Omit<Tag, 'id'>) => Promise<Tag | undefined>
  /** Changes when someone else changed the board; the dialog then reloads its details. */
  remoteVersion: number
  /**
   * Edit a card template: no dates, links, attachments, time, comments or
   * activity; a Repeat section instead.
   */
  template?: boolean
  /** The template's schedule, or the card's when it repeats once completed. */
  recurrence?: CardRecurrence | null
  /** Making the card repeat (board structure, like templates); defaults to canEdit. Off for limited members. */
  canRepeat?: boolean
  /** Direct link to the card, offered by "Copy link". */
  link?: string
  /** The board has the AI assistant on: offers "Ask the AI assistant". */
  assistantEnabled?: boolean
  /** The board's Matrix room; adds the Matrix tab (not for templates). */
  matrix?: BoardMatrixRoom | null
  /** Own automations and scheduled actions of the card; set (also 0) shows the Automations button. */
  automationCount?: number
  /** Card buttons to offer (shown while the card is editable, not for templates). */
  buttons?: BoardButton[]
  /** Where the card buttons sit in their row (board setting); null = left. */
  buttonAlign?: ButtonAlign | null
}>(), { canComment: undefined, assigneeGroups: () => [] })
const emit = defineEmits<{
  save: [patch: CardPatch]
  updateTag: [tag: Tag, patch: Partial<Omit<Tag, 'id'>>]
  counts: [counts: CardCounts]
  archive: []
  /** Hide the card from the board until this date (YYYY-MM-DD). */
  snooze: [until: string]
  /** Mark the card complete (it stays in its column) or open again. */
  complete: [completed: boolean]
  delete: []
  /** Open another card (a linked one) instead of this one. */
  openCard: [cardId: string]
  link: [link: CardLink, added: boolean]
  setField: [field: BoardField, value: FieldValue | null]
  saveTemplate: [withAssignees: boolean]
  setRecurrence: [input: RecurrenceInput]
  deleteRecurrence: []
  /** Move the card to the end of another column. */
  move: [columnId: string]
  /** Open the card's automations. */
  automations: []
  /** Run a card button on this card. */
  runButton: [button: BoardButton]
  /** Add a card button to this card, or take it off. */
  buttonOnCard: [button: BoardButton, on: boolean]
  /** Ask the AI assistant about this card. */
  assistant: []
}>()
const open = defineModel<boolean>('open', { required: true })
// Card buttons offered on the card: by its (saved) column, or added to it.
const shownButtons = computed(() => (props.buttons ?? []).filter(b => buttonShownOn(b, props.card)))
// Card buttons the user may add to or take off this card: their own personal
// ones, shared ones as editors of the card (the server decides; canEdit = card editor).
const cardButtonItems = computed(() => (props.buttons ?? []).map(b => ({
  type: 'checkbox' as const,
  label: b.name,
  icon: b.icon ?? 'i-lucide-zap',
  checked: b.cardIds.includes(props.card.id),
  description: buttonShownIn(b, props.card.columnId) ? t('buttons.byColumns') : undefined,
  onUpdateChecked: (on: boolean) => emit('buttonOnCard', b, on),
  onSelect: (e: Event) => e.preventDefault(),
})))
const { t, locale } = useI18n()
const i18n = useI18nContext()
// Repeat popover by the due date (normal cards with a saved due date).
const repeatOpen = ref(false)
const canRepeat = computed(() => props.canRepeat ?? props.canEdit)
const repeatLabel = computed(() => props.recurrence ? describeRecurrence(props.recurrence, i18n) : t('recurrence.title'))
function saveRepeat(input: RecurrenceInput) {
  emit('setRecurrence', input)
  repeatOpen.value = false
}
function stopRepeat() {
  emit('deleteRecurrence')
  repeatOpen.value = false
}
const createdText = computed(() => {
  const date = formatDateTime(props.card.createdAt, locale.value)
  return props.card.createdByName ? t('card.createdBy', { name: props.card.createdByName, date }) : t('card.createdOn', { date })
})
// Phones get a full-screen dialog with Save in a footer instead of at the end of the sidebar.
const isMobile = useIsMobile()
const choose = useChoice()
const toast = useToast()

async function copyLink() {
  try {
    await navigator.clipboard.writeText(props.link!)
    toast.add({ title: t('card.linkCopied'), color: 'success' })
  } catch {
    toast.add({ title: t('card.linkCopyFailed'), color: 'error' })
  }
}

const form = reactive({
  title: '',
  description: '',
  assigneeIds: [] as string[],
  tagIds: [] as string[],
  startDate: '',
  dueDate: '',
  priority: null as Card['priority'],
  // Text of the number input; empty = no estimate.
  estimate: '',
})
// The title grows with its text; not UTextarea's autoresize, which lays out the dialog and the
// board behind it twice per keystroke (see useFitRows).
const titleArea = useTemplateRef<{ textareaRef: HTMLTextAreaElement | null }>('titleArea')
useFitTextareaRows(() => titleArea.value?.textareaRef, () => form.title, () => 1, () => 6)
// Reset only when the dialog opens or shows another card, so a board reload keeps the draft.
// Separate sources, not a getter returning an array: that array is new on every
// run, so any new card object (a reload after someone else's move) reset the form.
watch([open, () => props.card.id], ([isOpen]) => {
  if (!isOpen) return
  const c = props.card
  Object.assign(form, {
    title: c.title,
    description: c.description,
    assigneeIds: [...c.assigneeIds],
    tagIds: [...c.tagIds],
    startDate: c.startDate ?? '',
    dueDate: c.dueDate ?? '',
    priority: c.priority,
    estimate: c.estimate?.toString() ?? '',
  })
}, { immediate: true })

// A move can change tags, assignees and dates (column rules). Take the card's new
// values into fields the user has not edited, so a later Save keeps them.
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every(x => b.includes(x))
watch(() => {
  const c = props.card
  return { id: c.id, tagIds: [...c.tagIds], assigneeIds: [...c.assigneeIds], startDate: c.startDate ?? '', dueDate: c.dueDate ?? '' }
}, (now, before) => {
  if (!before || now.id !== before.id) return
  if (sameSet(form.tagIds, before.tagIds)) form.tagIds = now.tagIds
  if (sameSet(form.assigneeIds, before.assigneeIds)) form.assigneeIds = now.assigneeIds
  if (form.startDate === before.startDate) form.startDate = now.startDate
  if (form.dueDate === before.dueDate) form.dueDate = now.dueDate
})

const columnItems = computed(() => props.columns
  .filter(c => !props.moveColumnIds || c.id === props.card.columnId || props.moveColumnIds.includes(c.id))
  .map(c => ({ label: c.title, value: c.id })))
const columnTitle = computed(() => props.columns.find(c => c.id === props.card.columnId)?.title ?? '')
// Archived cards are not in the board's lists, so they cannot be moved from here.
const canMove = computed(() => props.canEdit && props.cards.some(c => c.id === props.card.id))

const cardId = computed(() => props.card.id)
const cd = useCardDetail(cardId)
watch([open, () => props.card.id, () => props.remoteVersion], ([isOpen]) => {
  if (isOpen) cd.load()
}, { immediate: true })

// Keep the board's badges in step with the details.
watch(() => cd.detail.value, (d) => {
  if (!d) return
  emit('counts', {
    checklist: checklistCounts(d.checklists),
    commentCount: d.comments.length,
    attachmentCount: d.attachments.length,
    timeMinutes: d.timeTotal,
    watching: d.watching,
    // Deleting the cover image clears it on the server too.
    coverAttachmentId: d.attachments.some(a => a.id === props.card.coverAttachmentId) ? props.card.coverAttachmentId : null,
  })
}, { deep: true })

async function saveTemplate() {
  let withAssignees = false
  if (props.card.assigneeIds.length > 0) {
    const answer = await choose({ title: t('card.keepAssigneesOnTemplate'), confirmLabel: t('card.keepAssignees'), cancelLabel: t('card.dropAssignees'), color: 'primary' })
    if (answer === null) return
    withAssignees = answer
  }
  emit('saveTemplate', withAssignees)
}

const { user } = useUserSession()
function toggleWatch() {
  const d = cd.detail.value
  if (!d || !user.value) return
  cd.setWatching(!d.watching, { userId: user.value.id, name: user.value.name, avatarUrl: user.value.avatarUrl ?? null })
}

const memberItems = computed(() => props.members.map(m => ({
  label: m.name, value: m.userId, ...personItem(m, t('bots.badge')),
})))
// Groups first (when the board has any); choosing one adds its members.
const assigneeItems = computed(() => {
  const groups = props.assigneeGroups.filter(g => g.userIds.length).map(g => ({
    label: g.name, value: assigneeGroupKey(g.id), icon: 'i-lucide-users',
    description: t('assigneeGroups.memberCount', { count: g.userIds.length }, g.userIds.length),
  }))
  return groups.length ? [groups, memberItems.value] : [memberItems.value]
})
function setAssignees(ids: string[]) {
  form.assigneeIds = expandAssigneeGroups(ids, props.assigneeGroups)
}
// Assignees who lost access stay on the card until removed.
const formerAssignees = computed(() => form.assigneeIds.filter(id => !props.members.some(m => m.userId === id)))
const priorityItems = computed(() => [
  { label: t('common.none'), value: null, icon: 'i-lucide-minus' },
  ...priorities.map(p => ({ label: t(`priority.${p}`), value: p, icon: priorityMeta[p].icon })),
])

const selectedTags = computed(() => props.tags.filter(t => form.tagIds.includes(t.id)))

// Tags save at once (like stickers), not with the form; the rest of a draft stays unsaved.
function setTags(ids: string[]) {
  form.tagIds = [...ids]
  if (props.canEdit && !sameSet(ids, props.card.tagIds)) emit('save', { tagIds: [...ids] })
}

// A tag typed into the select is not created at once: the user picks its colour first.
const newTag = ref<{ name: string, color: string } | null>(null)
const creatingTag = ref(false)

function addTag(name: string) {
  const trimmed = name.trim()
  if (!trimmed) return
  const color = newTag.value?.color ?? colorPresets[Math.floor(Math.random() * colorPresets.length)]!
  newTag.value = { name: trimmed.slice(0, 50), color }
}

async function confirmNewTag() {
  const draft = newTag.value
  const name = draft?.name.trim()
  if (!draft || !name || creatingTag.value) return
  creatingTag.value = true
  try {
    const tag = await props.createTag({ name, color: draft.color })
    if (tag) {
      setTags([...form.tagIds, tag.id])
      newTag.value = null
    }
  }
  finally {
    creatingTag.value = false
  }
}

// Tag whose colour is open in a popover. Tag colours are board-wide and save on close, not with the card.
const picking = ref<{ id: string, color: string } | null>(null)

function setPicking(tag: Tag, isOpen: boolean) {
  if (isOpen) {
    picking.value = { id: tag.id, color: tag.color }
    return
  }
  const p = picking.value
  picking.value = null
  if (p?.id === tag.id && p.color !== tag.color) emit('updateTag', tag, { color: p.color })
}

const estimate = computed(() => {
  const text = String(form.estimate ?? '').trim()
  return text === '' ? null : Number(text)
})
const estimateInvalid = computed(() => estimate.value !== null && !(Number.isFinite(estimate.value) && estimate.value >= 0 && estimate.value <= 9999))
const datesInvalid = computed(() => !!form.startDate && !!form.dueDate && form.startDate > form.dueDate)
const titleLength = computed(() => form.title.trim().length)
const titleTooLong = computed(() => titleLength.value > CARD_TITLE_MAX)
const invalid = computed(() => !form.title.trim() || titleTooLong.value || estimateInvalid.value || datesInvalid.value)

const dirty = computed(() => {
  const c = props.card
  return form.title.trim() !== c.title || form.description !== c.description
    || !sameSet(form.assigneeIds, c.assigneeIds) || !sameSet(form.tagIds, c.tagIds)
    || (form.startDate || null) !== c.startDate || (form.dueDate || null) !== c.dueDate
    || form.priority !== c.priority || estimate.value !== c.estimate
})

function save() {
  if (invalid.value) return
  emit('save', {
    title: form.title.trim(),
    description: form.description,
    assigneeIds: form.assigneeIds,
    tagIds: form.tagIds,
    startDate: form.startDate || null,
    dueDate: form.dueDate || null,
    priority: form.priority,
    estimate: estimate.value,
  })
}

// The title is a textarea so long titles wrap; Enter still saves like the old input did.
function onTitleEnter(e: KeyboardEvent) {
  if (e.isComposing) return
  e.preventDefault()
  save()
}

// Ctrl/Cmd+Enter submits what is being edited: the card (title, description and
// sidebar fields) or another form inside the dialog, such as a comment.
function onModKeydown(e: KeyboardEvent) {
  if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.isComposing || e.defaultPrevented) return
  const target = e.target as HTMLElement
  const form = target.closest('form')
  if (form && form.id !== 'card-form') {
    e.preventDefault()
    form.requestSubmit()
  }
  else if (props.canEdit && (form || target.closest('aside'))) {
    e.preventDefault()
    if (dirty.value) save()
  }
}

// Ctrl/Cmd+Shift+Enter marks the open card complete or opens it again, also while typing.
const canComplete = computed(() => props.canEdit && !props.template)
defineShortcuts({
  meta_shift_enter: {
    usingInput: true,
    handler: () => {
      if (open.value && canComplete.value) emit('complete', !props.card.completedAt)
    },
  },
})

const tab = ref('comments')
// Comments and the Matrix thread in one tab (a personal choice, see useCardConversation).
const conversationMerged = useCardConversationMerged()
onMounted(() => {
  loadCardConversation()
  loadCommentOrder()
})
const merged = computed(() => !!props.matrix && conversationMerged.value)
watch(merged, (on) => { if (on && tab.value === 'matrix') tab.value = 'comments' })
const tabs = computed(() => [
  merged.value
    ? { label: t('card.conversation.tab'), value: 'comments', icon: 'i-lucide-messages-square', slot: 'conversation' as const }
    : {
        label: cd.detail.value?.comments.length ? t('card.commentsCount', { count: cd.detail.value.comments.length }) : t('card.comments'),
        value: 'comments',
        icon: 'i-lucide-message-square',
        slot: 'comments' as const,
      },
  { label: t('card.activity'), value: 'activity', icon: 'i-lucide-history', slot: 'activity' as const },
  ...(props.matrix && !merged.value ? [{ label: t('matrix.thread.tab'), value: 'matrix', icon: 'i-lucide-message-square-share', slot: 'matrix' as const }] : []),
])
</script>

<template>
  <UModal v-model:open="open" :title="props.canEdit ? (props.template ? t('card.editTemplate') : t('card.editCard')) : form.title" :fullscreen="isMobile" :ui="{ content: 'sm:max-w-4xl' }">
    <template #body>
      <div class="grid gap-6 md:grid-cols-[1fr_16rem]" @keydown="onModKeydown">
        <div class="space-y-6 min-w-0">
          <form id="card-form" class="space-y-4" @submit.prevent="save">
            <UFormField
              v-if="props.canEdit"
              :label="t('card.title')"
              required
              :hint="titleLength > CARD_TITLE_MAX - 100 ? t('card.titleCount', { count: titleLength, max: CARD_TITLE_MAX }) : undefined"
              :error="titleTooLong ? t('card.errors.titleTooLong', { max: CARD_TITLE_MAX }) : undefined"
            >
              <UTextarea
                ref="titleArea"
                :model-value="form.title"
                :maxlength="CARD_TITLE_MAX"
                :rows="1"
                class="w-full"
                @update:model-value="v => form.title = String(v).replace(/\s*[\r\n]+\s*/g, ' ')"
                @keydown.enter.exact="onTitleEnter"
              />
            </UFormField>
            <UFormField :label="t('card.description')">
              <MarkdownEditor
                v-if="props.canEdit"
                :key="props.card.id"
                v-model="form.description"
                preview-when-filled
                :upload="props.template ? undefined : cd.upload"
                :placeholder="t('card.descriptionPlaceholder')"
              />
              <MarkdownText v-else-if="form.description" :text="form.description" />
              <p v-else class="text-sm text-muted">
                {{ t('card.noDescription') }}
              </p>
            </UFormField>
          </form>

          <CardChecklists :lists="cd.detail.value?.checklists ?? null" :can-edit="props.canEdit" :cd="cd" :members="props.members" :template="props.template" />
          <CardRecurrenceForm
            v-if="props.template"
            :recurrence="props.recurrence ?? null"
            :columns="props.columns"
            :default-column-id="props.card.columnId"
            :can-edit="props.canEdit"
            @save="input => emit('setRecurrence', input)"
            @remove="emit('deleteRecurrence')"
          />
          <template v-else>
            <CardLinks
              :items="cd.detail.value?.links ?? null"
              :card-id="props.card.id"
              :cards="props.cards"
              :columns="props.columns"
              :can-edit="props.canEdit"
              :cd="cd"
              @open="id => emit('openCard', id)"
              @changed="(link, added) => emit('link', link, added)"
            />
            <CardAttachments
              :items="cd.detail.value?.attachments ?? null"
              :can-edit="props.canEdit"
              :cd="cd"
              :cover-id="props.card.coverAttachmentId"
              @cover="coverAttachmentId => emit('save', { coverAttachmentId })"
            />
            <CardTime
              :items="cd.detail.value?.timeEntries ?? null"
              :total="cd.detail.value?.timeTotal ?? 0"
              :can-edit="props.canComment ?? props.canEdit"
              :is-owner="props.isOwner"
              :cd="cd"
            />
            <CardTokenUsage :items="cd.detail.value?.tokenUsage ?? null" />

            <UTabs v-model="tab" :items="tabs" variant="link" class="w-full">
              <template #comments>
                <CardComments
                  :items="cd.detail.value?.comments ?? null"
                  :can-edit="props.canComment ?? props.canEdit"
                  :can-upload="props.canEdit"
                  :is-owner="props.isOwner"
                  :can-react="props.canReact ?? props.canEdit"
                  :cd="cd"
                  :members="props.members"
                />
              </template>
              <template v-if="props.matrix" #conversation>
                <CardConversation
                  :items="cd.detail.value?.comments ?? null"
                  :can-edit="props.canEdit"
                  :can-comment="props.canComment ?? props.canEdit"
                  :is-owner="props.isOwner"
                  :can-react="props.canReact ?? props.canEdit"
                  :cd="cd"
                  :members="props.members"
                  :room="props.matrix"
                  :thread="cd.detail.value ? cd.detail.value.matrixThread : undefined"
                />
              </template>
              <template #activity>
                <CardActivity :items="cd.detail.value?.activity ?? null" />
              </template>
              <template v-if="props.matrix" #matrix>
                <CardMatrix
                  :room="props.matrix"
                  :thread="cd.detail.value ? cd.detail.value.matrixThread : undefined"
                  :can-edit="props.canEdit"
                  :cd="cd"
                />
              </template>
            </UTabs>
          </template>
        </div>

        <aside class="space-y-4">
          <UFormField v-if="!props.template" :label="t('card.list')">
            <USelect
              v-if="canMove"
              :model-value="props.card.columnId"
              :items="columnItems"
              class="w-full"
              @update:model-value="(v: string) => v !== props.card.columnId && emit('move', v)"
            />
            <p v-else class="text-sm">
              {{ columnTitle }}
            </p>
          </UFormField>
          <UTooltip v-if="!props.template && (props.canEdit || props.card.completedAt)" :text="t(props.card.completedAt ? 'card.reopen' : 'card.markCompleteHint')" :kbds="['meta', 'shift', 'enter']" :disabled="!props.canEdit">
            <UButton
              block
              :icon="props.card.completedAt ? 'i-lucide-circle-check' : 'i-lucide-circle'"
              :label="props.card.completedAt ? t('card.completed') : t('card.markComplete')"
              :color="props.card.completedAt ? 'success' : 'neutral'"
              :variant="props.card.completedAt ? 'soft' : 'outline'"
              :disabled="!props.canEdit"
              :aria-pressed="!!props.card.completedAt"
              class="justify-start"
              data-testid="card-complete"
              @click="emit('complete', !props.card.completedAt)"
            />
          </UTooltip>
          <div v-if="cd.detail.value && !props.template" class="flex items-center gap-2">
            <UButton
              :icon="cd.detail.value.watching ? 'i-lucide-eye-off' : 'i-lucide-eye'"
              :label="cd.detail.value.watching ? t('card.unwatch') : t('card.watch')"
              color="neutral"
              variant="outline"
              size="sm"
              @click="toggleWatch"
            />
            <CardReminders :items="cd.detail.value.reminders" :due-date="props.card.dueDate" :cd="cd" />
            <UTooltip v-if="props.link" :text="t('card.copyLink')">
              <UButton
                icon="i-lucide-link"
                :aria-label="t('card.copyLink')"
                color="neutral"
                variant="outline"
                size="sm"
                @click="copyLink"
              />
            </UTooltip>
            <UTooltip v-if="props.link && props.assistantEnabled" :text="t('assistant.askAboutCard')">
              <UButton
                icon="i-lucide-sparkles"
                :aria-label="t('assistant.askAboutCard')"
                color="neutral"
                variant="outline"
                size="sm"
                @click="emit('assistant')"
              />
            </UTooltip>
            <UTooltip v-if="props.automationCount !== undefined" :text="t('card.automations')">
              <UButton
                icon="i-lucide-timer"
                :label="props.automationCount ? String(props.automationCount) : undefined"
                :aria-label="t('card.automations')"
                :color="props.automationCount || props.card.skipAutomations ? 'primary' : 'neutral'"
                variant="outline"
                size="sm"
                @click="emit('automations')"
              />
            </UTooltip>
            <UTooltip v-if="cd.detail.value.watchers.length" :text="t('card.watchers', { names: cd.detail.value.watchers.map(w => w.name).join(', ') })">
              <UAvatarGroup
                :max="4"
                size="2xs"
                class="ms-auto"
              >
                <UAvatar v-for="w in cd.detail.value.watchers" :key="w.userId" :src="w.avatarUrl ?? undefined" :alt="w.name" />
              </UAvatarGroup>
            </UTooltip>
          </div>
          <CardStickers
            v-if="!props.template"
            :stickers="props.card.stickers ?? []"
            :can-edit="props.canEdit"
            @update="stickers => emit('save', { stickers })"
          />
          <div v-if="cardButtonItems.length && props.canEdit && !props.template" class="flex flex-wrap items-center gap-1.5" :class="buttonAlignClass(props.buttonAlign)" role="group" :aria-label="t('buttons.cardButtons')">
            <UTooltip v-for="b in shownButtons" :key="b.id" :text="b.tooltip ?? undefined" :disabled="!b.tooltip">
              <UButton
                :icon="b.icon ?? undefined"
                :label="b.name"
                color="neutral"
                variant="soft"
                :class="buttonColorClass"
                :style="buttonColorStyle(b.color)"
                size="sm"
                @click="emit('runButton', b)"
              />
            </UTooltip>
            <UDropdownMenu :items="[[{ type: 'label', label: t('buttons.onThisCardHint') }], cardButtonItems]" :content="{ align: 'start' }" :ui="{ label: 'font-normal text-muted' }">
              <UButton icon="i-lucide-plus" color="neutral" variant="ghost" size="sm" :aria-label="t('buttons.onThisCard')" :title="t('buttons.onThisCard')" />
            </UDropdownMenu>
          </div>
          <UFormField :label="t('card.tags')">
            <USelectMenu
              :model-value="form.tagIds"
              :items="props.tags"
              value-key="id"
              label-key="name"
              multiple
              :create-item="props.canCreateTags ?? props.canEdit"
              :placeholder="t('card.noTags')"
              class="w-full"
              :disabled="!props.canEdit"
              @update:model-value="setTags"
              @create="addTag"
            >
              <template v-if="selectedTags.length" #default>
                <span class="flex flex-wrap gap-1 min-w-0">
                  <TagChip v-for="tag in selectedTags" :key="tag.id" :tag="tag" />
                </span>
              </template>
              <template #item-leading="{ item }">
                <span class="size-3 rounded-full shrink-0 self-center" :style="{ backgroundColor: item.color }" />
              </template>
              <template #create-item-label="{ item }">
                {{ t('card.createTag', { name: item }) }}
              </template>
              <template #empty>
                {{ t('card.noBoardTags') }}
              </template>
            </USelectMenu>
            <form
              v-if="props.canEdit && newTag"
              class="mt-2 p-3 rounded-md ring ring-default space-y-3"
              :aria-label="t('card.newTag')"
              @submit.prevent="confirmNewTag"
            >
              <div class="flex items-center gap-2">
                <span class="size-6 shrink-0 rounded-md ring ring-default" :style="{ backgroundColor: newTag.color }" />
                <UInput v-model="newTag.name" :maxlength="50" :aria-label="t('card.newTag')" class="flex-1" autofocus />
              </div>
              <div class="max-w-72">
                <ColorField v-model="newTag.color" />
              </div>
              <div class="flex justify-end gap-2">
                <UButton color="neutral" variant="ghost" :label="t('common.cancel')" @click="newTag = null" />
                <UButton type="submit" icon="i-lucide-plus" :label="t('common.create')" :loading="creatingTag" :disabled="!newTag.name.trim()" />
              </div>
            </form>
            <div v-if="props.canEdit && selectedTags.length" class="flex flex-wrap gap-1 mt-2">
              <UPopover
                v-for="tag in selectedTags"
                :key="tag.id"
                :open="picking?.id === tag.id"
                @update:open="v => setPicking(tag, v)"
              >
                <button type="button" class="max-w-full rounded cursor-pointer" :aria-label="t('card.changeTagColour', { name: tag.name })">
                  <TagChip :tag="picking?.id === tag.id ? { ...tag, color: picking.color } : tag" />
                </button>
                <template #content>
                  <div v-if="picking" class="p-4 w-[min(18rem,calc(100vw-2rem))]">
                    <ColorField v-model="picking.color" />
                  </div>
                </template>
              </UPopover>
            </div>
            <template v-if="props.canEdit && selectedTags.length" #help>
              {{ t('card.tagColourHelp') }}
            </template>
          </UFormField>

          <UFormField :label="t('card.assignees')">
            <USelectMenu
              :model-value="form.assigneeIds"
              :items="assigneeItems"
              value-key="value"
              multiple
              :placeholder="t('card.unassigned')"
              class="w-full"
              :disabled="!props.canEdit"
              @update:model-value="setAssignees"
            />
            <template v-if="formerAssignees.length" #help>
              {{ t('card.formerAssignees', { count: formerAssignees.length }, formerAssignees.length) }}
              <UButton v-if="props.canEdit" size="xs" variant="link" :label="t('common.remove')" class="p-0" @click="form.assigneeIds = form.assigneeIds.filter(id => !formerAssignees.includes(id))" />
            </template>
          </UFormField>

          <UFormField v-if="!props.template" :label="t('card.startDate')" :error="datesInvalid ? t('card.startAfterDue') : undefined">
            <div class="flex gap-1">
              <UInput v-model="form.startDate" type="date" class="flex-1" :max="form.dueDate || undefined" :disabled="!props.canEdit" />
              <UTooltip v-if="props.canEdit && form.startDate" :text="t('card.clearStartDate')">
                <UButton
                  icon="i-lucide-x"
                  color="neutral"
                  variant="ghost"
                  :aria-label="t('card.clearStartDate')"
                  @click="form.startDate = ''"
                />
              </UTooltip>
            </div>
          </UFormField>

          <UFormField v-if="!props.template" :label="t('card.dueDate')">
            <div class="flex gap-1">
              <UInput v-model="form.dueDate" type="date" class="flex-1" :disabled="!props.canEdit" />
              <UTooltip v-if="props.canEdit && form.dueDate" :text="t('card.clearDueDate')">
                <UButton
                  icon="i-lucide-x"
                  color="neutral"
                  variant="ghost"
                  :aria-label="t('card.clearDueDate')"
                  @click="form.dueDate = ''"
                />
              </UTooltip>
            </div>
            <UPopover v-if="props.recurrence || canRepeat" v-model:open="repeatOpen" :content="{ align: 'start' }">
              <UButton
                icon="i-lucide-repeat"
                :label="repeatLabel"
                :color="props.recurrence ? 'primary' : 'neutral'"
                :variant="props.recurrence ? 'soft' : 'ghost'"
                size="sm"
                class="mt-1 max-w-full"
                :ui="{ label: 'truncate' }"
                :disabled="!props.card.dueDate"
                :title="props.card.dueDate ? undefined : t('recurrence.needsDueDate')"
                data-testid="card-repeat"
              />
              <template #content>
                <div class="p-4 w-[min(22rem,calc(100vw-2rem))]">
                  <CardRecurrenceForm
                    :recurrence="props.recurrence ?? null"
                    :columns="props.columns"
                    :default-column-id="props.card.columnId"
                    :can-edit="canRepeat"
                    :due-date="props.card.dueDate ?? ''"
                    @save="saveRepeat"
                    @remove="stopRepeat"
                  />
                </div>
              </template>
            </UPopover>
          </UFormField>

          <UFormField :label="t('card.priority')">
            <USelect v-model="form.priority" :items="priorityItems" class="w-full" :disabled="!props.canEdit" />
          </UFormField>

          <UFormField :label="t('card.estimate')" :error="estimateInvalid ? t('card.estimateInvalid') : undefined">
            <UInput
              v-model="form.estimate"
              type="number"
              min="0"
              max="9999"
              step="0.5"
              :placeholder="t('card.storyPoints')"
              class="w-full"
              :disabled="!props.canEdit"
            />
          </UFormField>

          <CardFields
            :fields="props.fields"
            :values="props.card.fields"
            :can-edit="props.canEdit"
            @set="(field, value) => emit('setField', field, value)"
          />

          <template v-if="props.canEdit">
            <template v-if="!isMobile">
              <UButton type="submit" form="card-form" block :label="t('common.save')" :disabled="!dirty || invalid" />
              <USeparator />
            </template>
            <div class="flex flex-col gap-1">
              <template v-if="!props.template">
                <UButton color="neutral" variant="ghost" icon="i-lucide-copy-plus" :label="t('card.saveAsTemplate')" class="justify-start" @click="saveTemplate" />
                <CardSnoozeButton @snooze="until => { emit('snooze', until); open = false }" />
                <UButton color="neutral" variant="ghost" icon="i-lucide-archive" :label="t('card.archive')" class="justify-start" @click="emit('archive'); open = false" />
              </template>
              <UButton color="error" variant="ghost" icon="i-lucide-trash" :label="t('common.delete')" class="justify-start" @click="emit('delete'); open = false" />
            </div>
          </template>
          <p class="text-xs text-muted" data-testid="card-created">
            {{ createdText }}
          </p>
        </aside>
      </div>
    </template>
    <template v-if="isMobile && props.canEdit" #footer>
      <UButton type="submit" form="card-form" block :label="t('common.save')" :disabled="!dirty || invalid" />
    </template>
  </UModal>
</template>
