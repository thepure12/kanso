<script setup lang="ts">
import type { BoardField, Card, Member, Tag } from '#shared/types/board'
import { buttonAlignClass, buttonShownOn, type BoardButton, type ButtonAlign } from '#shared/buttons'
import { CARD_TITLE_MAX } from '#shared/cards'

const props = withDefaults(defineProps<{
  card: Card
  tags: Tag[]
  /** The board's fields; values of those shown on cards appear as chips. */
  fields?: BoardField[]
  members: Member[]
  canEdit: boolean
  today: string
  /** Some card that blocks this one is still open (see blockedCardIds). */
  blocked?: boolean
  /** This card blocks some other open card (see blockingCardIds). */
  blocking?: boolean
  /** Picked for a bulk action. */
  selected?: boolean
  /** Some card is selected: a click toggles selection instead of opening the card. */
  selecting?: boolean
  /** Bulk selection is offered (off for people limited to some columns/cards). */
  selectable?: boolean
  /** Card buttons, shown as a row at the bottom of the card while it is editable (those shown in its column). */
  buttons?: BoardButton[]
  /** Where the card buttons sit in their row (board setting); null = left. */
  buttonAlign?: ButtonAlign | null
  /** Shows the first lines of the description under the title (column page). */
  excerpt?: boolean
}>(), { fields: () => [], selectable: true, buttons: () => [] })
const emit = defineEmits<{ open: [], delete: [], select: [range: boolean], rename: [title: string], runButton: [button: BoardButton], complete: [completed: boolean] }>()
const { t, locale } = useI18n()
const i18n = useI18nContext()

/** The card's tags in board tag order (alphabetical). */
const cardTags = computed(() => props.tags.filter(t => props.card.tagIds.includes(t.id)))
const labels = useLabelDisplay()
const shownButtons = computed(() => props.buttons.filter(b => buttonShownOn(b, props.card)))
const showButtons = computed(() => props.canEdit && shownButtons.value.length > 0)
const assignees = computed(() => props.members.filter(m => props.card.assigneeIds.includes(m.userId)))
const completed = computed(() => !!props.card.completedAt)
// A completed card has met its due date: no overdue or due soon colours.
const due = computed(() => completed.value ? null : dueStatus(props.card.dueDate, props.today))
const dueColor = computed(() => ({ overdue: 'error', today: 'warning', soon: 'warning', later: 'neutral' } as const)[due.value ?? 'later'])
const excerptText = computed(() => props.excerpt && props.card.description ? descriptionExcerpt(props.card.description) : '')
const checklistDone = computed(() => props.card.checklist.total > 0 && props.card.checklist.done === props.card.checklist.total)
const hasMeta = computed(() => {
  const c = props.card
  return !!(c.description || c.startDate || c.dueDate || c.priority || c.estimate !== null || c.checklist.total
    || c.commentCount || c.attachmentCount || c.timeMinutes || c.assigneeIds.length || c.watching || props.blocked || props.blocking)
})
// Unticked checkboxes are left out like empty values.
const fieldChips = computed(() => props.fields.flatMap((f) => {
  const value = props.card.fields[f.id]
  const text = f.showOnCard && value !== false ? formatFieldValue(f, value, i18n) : null
  if (text === null) return []
  const color = f.kind === 'select' ? f.options.find(o => o.id === value)?.color : undefined
  return [{ id: f.id, kind: f.kind, name: f.name, text, color }]
}))
/**
 * Ctrl/Cmd/Shift+click (or any click while selecting) toggles selection; editors only.
 * With Shift the board selects the cards between the last picked one and this one instead (same column).
 */
function onClick(e: MouseEvent | KeyboardEvent) {
  if (props.canEdit && props.selectable && (props.selecting || e.ctrlKey || e.metaKey || e.shiftKey)) emit('select', e.shiftKey)
  else emit('open')
}

/** `x` on the focused card toggles its selection (same rules as Ctrl/Cmd+click). */
function selectByKey() {
  if (props.canEdit && props.selectable) emit('select', false)
}

// Inline title edit: double-click the title (or F2 / `e` on the focused card), Enter or blur saves, Escape cancels.
// A single click on the title waits for a possible second click before it opens the card.
// On touch screens a tap opens the card at once (no double-tap edit, so no wait).
const coarsePointer = useCoarsePointer()
// The hover controls (select box, delete, complete circle) mount only once the card has been
// hovered or focused: most cards of a big board never are, and each control is a tooltip + button.
// Touch screens show them all the time, so they mount at once there. The tooltips of tag bars,
// field chips and card buttons (DeferredTooltip) also wait for the first hover or focus.
const touched = ref(false)
function touch() {
  touched.value = true
}
const showControls = computed(() => touched.value || coarsePointer.value)
const editingTitle = ref(false)
const titleDraft = ref('')
const titleInput = ref<{ textareaRef?: HTMLTextAreaElement } | null>(null)
// Not UTextarea's autoresize, which lays out the whole board twice per keystroke (see useFitRows).
const titleRows = useFitRows(() => titleInput.value?.textareaRef, () => 1)
function onTitleInput(value: string) {
  const shorter = value.length < titleDraft.value.length
  titleDraft.value = value
  titleRows.fit(shorter)
}
let openTimer: ReturnType<typeof setTimeout> | undefined
function cancelOpen() {
  clearTimeout(openTimer)
  openTimer = undefined
}
onBeforeUnmount(cancelOpen)
function onTitleClick(e: MouseEvent) {
  // Selection clicks and read-only cards behave like a click anywhere on the card.
  if (!props.canEdit || props.selecting || coarsePointer.value || e.ctrlKey || e.metaKey || e.shiftKey) return
  e.stopPropagation()
  cancelOpen()
  if (e.detail === 1) openTimer = setTimeout(() => {
    openTimer = undefined
    emit('open')
  }, 250)
  else if (e.detail === 2) startTitleEdit()
}
function startTitleEdit() {
  if (!props.canEdit) return
  titleDraft.value = props.card.title
  editingTitle.value = true
  nextTick(() => {
    const el = titleInput.value?.textareaRef
    titleRows.fit(true)
    el?.focus()
    el?.select()
  })
}
function finishTitleEdit(save: boolean) {
  if (!editingTitle.value) return
  editingTitle.value = false
  const title = titleDraft.value.replace(/\s+/g, ' ').trim().slice(0, CARD_TITLE_MAX)
  if (save && title && title !== props.card.title) emit('rename', title)
}
/** Enter / Escape in the title box: also puts the focus back on the card, for keyboard navigation. */
function finishTitleEditByKey(e: KeyboardEvent, save: boolean) {
  const card = (e.target as HTMLElement).closest<HTMLElement>('[tabindex="0"]')
  finishTitleEdit(save)
  card?.focus({ preventScroll: true })
}
const dateLabel = computed(() => formatDateRange(props.card.startDate, props.card.dueDate, i18n))
const dueAriaLabel = computed(() => {
  const c = props.card
  if (!c.dueDate) return ''
  const date = formatDate(c.dueDate, locale.value)
  const label = c.startDate ? t('boardCard.startsDue', { start: formatDate(c.startDate, locale.value), due: date }) : t('boardCard.due', { due: date })
  const text = due.value === 'overdue' ? t('boardCard.overdue', { label }) : label
  return c.recurring ? t('boardCard.repeats', { label: text }) : text
})
</script>

<template>
  <UCard
    :ui="{ body: 'p-3 sm:p-3' }"
    class="board-card group relative shrink-0 cursor-pointer hover:ring-primary/50 transition-[color,background-color,box-shadow] outline-none focus-visible:ring-2 focus-visible:ring-primary"
    :class="props.selected && 'ring-2 ring-primary bg-primary/5'"
    tabindex="0"
    @click="onClick"
    @keydown.enter.self="onClick"
    @keydown.f2.self.prevent="startTitleEdit"
    @keydown.e.exact.self.prevent="startTitleEdit"
    @keydown.x.exact.self.prevent="selectByKey"
    @pointerenter.once="touch"
    @focusin.once="touch"
  >
    <UTooltip v-if="props.canEdit && props.selectable && (showControls || props.selected || props.selecting)" :text="t(props.selected ? 'boardCard.deselect' : 'boardCard.select')">
      <UButton
        :icon="props.selected ? 'i-lucide-square-check' : 'i-lucide-square'"
        size="xs"
        color="neutral"
        variant="ghost"
        :aria-label="t(props.selected ? 'boardCard.deselect' : 'boardCard.select')"
        :aria-pressed="props.selected"
        class="absolute z-10 top-1 right-7 transition"
        :class="props.selected || props.selecting ? 'opacity-100' : 'pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 focus-visible:opacity-100'"
        @click.stop="e => emit('select', e.shiftKey)"
      />
    </UTooltip>
    <UTooltip v-if="props.canEdit && showControls" :text="t('boardCard.delete')">
      <UButton
        icon="i-lucide-x"
        size="xs"
        color="neutral"
        variant="ghost"
        :aria-label="t('boardCard.delete')"
        class="absolute z-10 top-1 right-1 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 focus-visible:opacity-100 transition"
        @click.stop="emit('delete')"
      />
    </UTooltip>
    <img
      v-if="props.card.coverAttachmentId"
      :src="appUrl(`/api/attachments/${props.card.coverAttachmentId}`)"
      alt=""
      loading="lazy"
      class="-mx-3 -mt-3 mb-2 h-32 w-[calc(100%+1.5rem)] max-w-none object-cover rounded-t-lg"
    >
    <div v-if="cardTags.length" class="flex flex-wrap gap-1 mb-2" :class="props.canEdit && 'pe-12'">
      <TagChip v-for="t in cardTags" :key="t.id" :tag="t" :compact="!labels.tagNames" :tooltip="touched" />
    </div>
    <UTextarea
      v-if="editingTitle"
      ref="titleInput"
      :model-value="titleDraft"
      :rows="1"
      :maxlength="CARD_TITLE_MAX"
      :aria-label="t('board.cardTitle')"
      class="card-title-edit w-full"
      :class="props.canEdit && 'pe-12'"
      :ui="{ base: 'text-sm font-medium px-1 py-0.5' }"
      @click.stop
      @update:model-value="v => onTitleInput(String(v))"
      @keydown.stop
      @keydown.enter.exact.prevent="finishTitleEditByKey($event, true)"
      @keydown.esc.prevent="finishTitleEditByKey($event, false)"
      @blur="finishTitleEdit(true)"
    />
    <div v-else class="flex items-start gap-1" :class="props.canEdit && 'pe-12'">
      <!-- Complete toggle: always shown once complete; editors see the empty circle on hover (touch: in the dialog). -->
      <DeferredTooltip v-if="completed || (props.canEdit && showControls)" :armed="touched && props.canEdit" :text="t(completed ? 'boardCard.reopen' : 'boardCard.complete')">
        <button
          type="button"
          class="card-complete shrink-0 -ms-0.5 mt-px size-4 inline-flex items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-primary"
          :class="[
            completed ? 'text-success' : 'text-dimmed hover:text-success pointer-fine:hidden pointer-fine:group-hover:inline-flex pointer-fine:focus-visible:inline-flex pointer-coarse:hidden',
            !props.canEdit && 'cursor-default',
          ]"
          :aria-label="t(completed ? 'boardCard.reopen' : 'boardCard.complete')"
          :aria-pressed="completed"
          :disabled="!props.canEdit"
          @click.stop="emit('complete', !completed)"
        >
          <UIcon :name="completed ? 'i-lucide-circle-check' : 'i-lucide-circle'" class="size-4" />
        </button>
      </DeferredTooltip>
      <p
        class="min-w-0 flex-1 text-sm font-medium break-words"
        :class="completed && 'line-through text-muted'"
        @click="onTitleClick"
      >
        {{ props.card.title }}
      </p>
    </div>
    <p v-if="excerptText" class="mt-1.5 text-sm text-muted break-words line-clamp-3">
      {{ excerptText }}
    </p>
    <div v-if="props.card.stickers?.length" class="flex flex-wrap gap-0.5 mt-1.5 text-xl leading-none" role="img" :aria-label="t('stickers.onCard', { stickers: props.card.stickers.join(' ') })">
      <span v-for="s in props.card.stickers" :key="s" aria-hidden="true">{{ s }}</span>
    </div>
    <div v-if="fieldChips.length" class="flex flex-wrap gap-1 mt-2">
      <template v-for="chip in fieldChips" :key="chip.id">
        <DeferredTooltip v-if="chip.color" :armed="touched" :text="`${chip.name}: ${chip.text}`">
          <span
            class="inline-flex items-center max-w-full rounded px-1.5 py-0.5 text-xs font-medium truncate"
            :style="{ backgroundColor: chip.color, color: contrastText(chip.color) }"
          >
            {{ chip.text }}
          </span>
        </DeferredTooltip>
        <UBadge
          v-else-if="chip.kind === 'checkbox'"
          color="neutral"
          variant="outline"
          size="sm"
          icon="i-lucide-check"
          :label="chip.name"
          class="max-w-full"
        />
        <DeferredTooltip v-else :armed="touched" :text="`${chip.name}: ${chip.text}`">
          <UBadge
            color="neutral"
            variant="outline"
            size="sm"
            :label="`${chip.name}: ${chip.text}`"
            class="max-w-full truncate"
          />
        </DeferredTooltip>
      </template>
    </div>
    <div v-if="hasMeta" class="flex flex-wrap items-center gap-x-2 gap-y-1 mt-2 text-xs text-dimmed">
      <UBadge v-if="props.blocked" color="error" variant="subtle" size="sm" icon="i-lucide-ban" :label="t('boardCard.blocked')" />
      <UBadge v-if="props.blocking" color="warning" variant="subtle" size="sm" icon="i-lucide-octagon-alert" :label="t('boardCard.blocks')" />
      <UBadge
        v-if="props.card.priority"
        :color="priorityMeta[props.card.priority].color"
        variant="subtle"
        size="sm"
        :icon="priorityMeta[props.card.priority].icon"
        :label="t(`priority.${props.card.priority}`)"
      />
      <UBadge
        v-if="props.card.dueDate"
        :color="dueColor"
        :variant="due === 'overdue' ? 'solid' : 'subtle'"
        size="sm"
        :icon="props.card.recurring ? 'i-lucide-calendar-sync' : 'i-lucide-calendar'"
        :label="dateLabel"
        :aria-label="dueAriaLabel"
      />
      <UBadge
        v-else-if="props.card.startDate"
        color="neutral"
        variant="subtle"
        size="sm"
        icon="i-lucide-calendar"
        :label="dateLabel"
        :aria-label="t('boardCard.starts', { start: formatDate(props.card.startDate, locale) })"
      />
      <UBadge
        v-if="props.card.estimate !== null"
        color="neutral"
        variant="outline"
        size="sm"
        :label="props.card.estimate.toLocaleString(locale, { maximumFractionDigits: 2 })"
        :aria-label="t('boardCard.estimate', { points: formatPoints(props.card.estimate, i18n) })"
      />
      <UIcon v-if="props.card.watching" name="i-lucide-eye" class="size-4" :aria-label="t('boardCard.watching')" />
      <UIcon v-if="props.card.description && !excerptText" name="i-lucide-align-left" class="size-4" :aria-label="t('boardCard.hasDescription')" />
      <span v-if="props.card.checklist.total" class="inline-flex items-center gap-0.5" :class="checklistDone && 'text-success'">
        <UIcon name="i-lucide-square-check" class="size-4" />
        {{ props.card.checklist.done }}/{{ props.card.checklist.total }}
      </span>
      <span v-if="props.card.commentCount" class="inline-flex items-center gap-0.5">
        <UIcon name="i-lucide-message-square" class="size-4" />
        {{ props.card.commentCount }}
      </span>
      <span v-if="props.card.attachmentCount" class="inline-flex items-center gap-0.5">
        <UIcon name="i-lucide-paperclip" class="size-4" />
        {{ props.card.attachmentCount }}
      </span>
      <span v-if="props.card.timeMinutes" class="inline-flex items-center gap-0.5" :aria-label="t('boardCard.timeLogged', { time: formatDuration(props.card.timeMinutes, t) })">
        <UIcon name="i-lucide-timer" class="size-4" />
        {{ formatDuration(props.card.timeMinutes, t) }}
      </span>
      <UAvatarGroup v-if="assignees.length" :max="3" size="2xs" class="ms-auto">
        <UAvatar v-for="m in assignees" :key="m.userId" v-bind="personAvatar(m)" />
      </UAvatarGroup>
    </div>
    <div v-if="showButtons" class="flex flex-wrap gap-1 mt-2" :class="buttonAlignClass(props.buttonAlign)" role="group" :aria-label="t('buttons.cardButtons')">
      <DeferredTooltip v-for="b in shownButtons" :key="b.id" :armed="touched && !!b.tooltip" :text="b.tooltip ?? undefined">
        <UButton
          :icon="b.icon ?? 'i-lucide-zap'"
          :label="b.name"
          color="neutral"
          variant="soft"
          size="xs"
          class="max-w-full"
          :class="buttonColorClass"
          :style="buttonColorStyle(b.color)"
          :ui="{ label: 'truncate' }"
          @click.stop="emit('runButton', b)"
        />
      </DeferredTooltip>
    </div>
  </UCard>
</template>
