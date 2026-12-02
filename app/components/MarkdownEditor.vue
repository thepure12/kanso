<script setup lang="ts">
import type { Attachment, Member } from '#shared/types/board'
import type { MentionRange, MentionText } from '~/utils/mentions'

/**
 * With `members`, typing `@` suggests people and inserts mention tokens (app/utils/mentions.ts).
 * With `upload`, images and files pasted, dropped or picked with the Image button become
 * card attachments, linked at the caret as `attachment:<id>` (app/utils/attachmentLinks.ts).
 * With `previewWhenFilled`, it opens on Preview unless the text is empty.
 */
const props = defineProps<{
  placeholder?: string
  rows?: number
  disabled?: boolean
  members?: Member[]
  upload?: (files: File[]) => Promise<Attachment[]>
  previewWhenFilled?: boolean
}>()
const model = defineModel<string>({ required: true })
const preview = ref(!!props.previewWhenFilled && !!model.value.trim())
const { t } = useI18n()
const toast = useToast()

const textarea = useTemplateRef<{ textareaRef: HTMLTextAreaElement | null }>('textarea')
const mention = ref<{ start: number, query: string } | null>(null)
const highlighted = ref(0)

// The textarea shows picked mentions as `@Name` and remembers where they are; the model keeps
// the stored tokens (`@[Name](user:<id>)`, app/utils/mentions.ts), which the database reads.
const state = shallowRef<MentionText>(parseMentionText(model.value))
// Mention ranges per recent text, so the browser's own undo/redo brings picked mentions back.
const history = new Map<string, MentionRange[]>()
function setState(next: MentionText) {
  state.value = next
  history.delete(next.text)
  history.set(next.text, next.mentions)
  if (history.size > 200) history.delete(history.keys().next().value!)
  model.value = serializeMentionText(next)
}
watch(model, (v) => {
  if (v !== serializeMentionText(state.value)) state.value = parseMentionText(v)
})

const suggestions = computed(() => {
  if (!mention.value || !props.members?.length) return []
  const q = mention.value.query.toLowerCase()
  return props.members
    .filter(m => m.name.toLowerCase().includes(q) || (!m.isBot && m.email.toLowerCase().startsWith(q)))
    .slice(0, 6)
})

function updateMention() {
  const el = textarea.value?.textareaRef
  if (!props.members?.length || !el || el.selectionStart !== el.selectionEnd) {
    mention.value = null
    return
  }
  const at = mentionQuery(el.value, el.selectionStart)
  // Right after a picked `@Name`: that is a mention already, not a new query.
  mention.value = at && !state.value.mentions.some(m => m.start === at.start) ? at : null
  highlighted.value = 0
}

let caretBefore: number | null = null
function onBeforeInput() {
  caretBefore = textarea.value?.textareaRef?.selectionStart ?? null
}

function onInput(e: Event) {
  const el = textarea.value?.textareaRef
  if (!el) return
  const kind = (e as InputEvent).inputType
  const remembered = kind === 'historyUndo' || kind === 'historyRedo' ? history.get(el.value) : undefined
  setState(remembered ? { text: el.value, mentions: remembered } : mentionTextAfterEdit(state.value, el.value, caretBefore))
  caretBefore = null
  updateMention()
}

async function pick(m: Member) {
  const el = textarea.value?.textareaRef
  const at = mention.value
  if (!el || !at) return
  const name = m.name.replace(/[[\]()]/g, '')
  const shown = `@${name}`
  const next = replaceMentionText(state.value, at.start, at.start + 1 + at.query.length, `${shown} `)
  next.mentions = [...next.mentions, { start: at.start, end: at.start + shown.length, userId: m.userId, name }]
  setState(next)
  mention.value = null
  await nextTick()
  el.focus()
  el.setSelectionRange(at.start + shown.length + 1, at.start + shown.length + 1)
}

// Backspace/Delete next to or inside a mention select the whole mention first, so the browser
// deletes it as one unit (and its undo brings it back).
function deleteMentionWhole(e: KeyboardEvent, el: HTMLTextAreaElement) {
  const { selectionStart: s, selectionEnd: end } = el
  const [a, b] = s !== end ? [s, end] : e.key === 'Backspace' ? [s - 1, s] : [s, s + 1]
  const [wa, wb] = widenToMentions(state.value.mentions, a, b)
  if (wa !== a || wb !== b) el.setSelectionRange(wa, wb)
}

// The caret never rests inside a mention: arrows jump over it, clicks go to the nearer edge.
function snapCaret(e?: KeyboardEvent | MouseEvent) {
  const el = textarea.value?.textareaRef
  if (!el || el.selectionStart !== el.selectionEnd || (e && 'shiftKey' in e && e.shiftKey)) return
  const c = el.selectionStart
  const m = mentionAround(state.value.mentions, c)
  if (!m) return
  const key = e && 'key' in e ? e.key : ''
  const to = key === 'ArrowLeft' ? m.start : key === 'ArrowRight' ? m.end : c - m.start < m.end - c ? m.start : m.end
  el.setSelectionRange(to, to)
}

function onKeyup(e: KeyboardEvent) {
  if (!e.key.startsWith('Arrow') && e.key !== 'Home' && e.key !== 'End') return
  snapCaret(e)
  updateMention()
}

function onClick(e: MouseEvent) {
  snapCaret(e)
  updateMention()
}

// Highlight boxes drawn over the textarea, in a copy of its text with the same box and font.
const overlayStyle = ref<Record<string, string>>({})
const scrollTop = ref(0)
const segments = computed(() => {
  const { text, mentions } = state.value
  const out: { text: string, mention: boolean }[] = []
  let last = 0
  for (const m of [...mentions].sort((a, b) => a.start - b.start)) {
    out.push({ text: text.slice(last, m.start), mention: false }, { text: text.slice(m.start, m.end), mention: true })
    last = m.end
  }
  out.push({ text: `${text.slice(last)}\u200b`, mention: false })
  return out
})
const copied = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing', 'textIndent', 'textTransform', 'tabSize',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'boxSizing'] as const
function measureOverlay() {
  const el = textarea.value?.textareaRef
  if (!el || !state.value.mentions.length) return
  const cs = getComputedStyle(el)
  const style: Record<string, string> = Object.fromEntries(copied.map(k => [k, cs[k]]))
  style.top = `${el.offsetTop}px`
  style.left = `${el.offsetLeft}px`
  style.width = `${el.offsetWidth}px`
  style.height = `${el.offsetHeight}px`
  overlayStyle.value = style
  scrollTop.value = el.scrollTop
}
// Size changes reach the overlay through the ResizeObserver; text changes only matter when
// the overlay appears.
watch([() => state.value.mentions.length > 0, preview], () => nextTick(measureOverlay))

// Grows the textarea with its text (rows, never below props.rows). Not UTextarea's
// `autoresize`: that shrinks to the minimum and measures twice on every keystroke, each a
// layout of the whole card dialog, which made typing lag in cards with many comments.
// Here typing measures once and only touches the rows when the text no longer fits;
// shrinking (text got shorter) resets first.
let metrics: { padding: number, lineHeight: number } | null = null
function fitRows(shrink: boolean) {
  const el = textarea.value?.textareaRef
  if (!el) return
  const min = props.rows ?? 6
  if (shrink && Number(el.rows) !== min) el.rows = min
  if (el.scrollHeight <= el.clientHeight) return
  if (!metrics) {
    const cs = getComputedStyle(el)
    metrics = { padding: Number.parseFloat(cs.paddingTop) + Number.parseFloat(cs.paddingBottom), lineHeight: Number.parseFloat(cs.lineHeight) }
  }
  if (!metrics.lineHeight) return
  el.rows = Math.max(min, Math.ceil((el.scrollHeight - metrics.padding) / metrics.lineHeight))
}
watch(() => state.value.text, (text, before) => fitRows(text.length < before.length), { flush: 'post' })
watch(preview, (on) => {
  metrics = null
  if (!on) nextTick(() => fitRows(true))
})

onMounted(() => {
  fitRows(true)
  measureOverlay()
  const el = textarea.value?.textareaRef
  if (!el || typeof ResizeObserver === 'undefined') return
  const ro = new ResizeObserver(measureOverlay)
  ro.observe(el)
  onBeforeUnmount(() => ro.disconnect())
})

let uploads = 0

// A placeholder marks the spot while the files upload, so typing on meanwhile keeps its place.
async function insertFiles(files: File[]) {
  const el = textarea.value?.textareaRef
  if (!props.upload || !el) return
  const tooBig = files.filter(f => f.size > ATTACHMENT_MAX_BYTES)
  if (tooBig.length) toast.add({ title: t('attachments.tooBig'), description: tooBig.map(f => f.name).join(', '), color: 'error' })
  const ok = files.filter(f => f.size <= ATTACHMENT_MAX_BYTES)
  if (!ok.length) return

  const marker = `[${t('editor.uploading', { name: ok.map(f => f.name).join(', ') })}](uploading:${++uploads})`
  const { selectionStart: start, selectionEnd: end } = el
  setState(replaceMentionText(state.value, start, end, marker))
  await nextTick()
  el.focus()
  el.setSelectionRange(start + marker.length, start + marker.length)

  const added: Attachment[] = []
  for (let i = 0; i < ok.length; i += 5) added.push(...await props.upload(ok.slice(i, i + 5)))
  const at = state.value.text.indexOf(marker)
  if (at >= 0) setState(replaceMentionText(state.value, at, at + marker.length, added.map(attachmentMarkdown).join('\n')))
}

// preventDefault also tells CardAttachments' document listener to leave the paste alone.
function onPaste(e: ClipboardEvent) {
  if (!props.upload) return
  const files = pastedFiles(e.clipboardData, true)
  if (!files.length) return
  e.preventDefault()
  insertFiles(files)
}

const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
async function pickFiles() {
  preview.value = false
  await nextTick()
  fileInput.value?.click()
}
function onPick(e: Event) {
  const el = e.target as HTMLInputElement
  insertFiles([...el.files ?? []])
  el.value = ''
}

const dragOver = ref(false)
const hasFiles = (e: DragEvent) => !!props.upload && !!e.dataTransfer?.types.includes('Files')
function onDragOver(e: DragEvent) {
  if (!hasFiles(e)) return
  e.preventDefault()
  dragOver.value = true
}
function onDrop(e: DragEvent) {
  dragOver.value = false
  if (!hasFiles(e)) return
  e.preventDefault()
  e.stopPropagation()
  insertFiles([...e.dataTransfer!.files])
}

const hint = computed(() => {
  if (props.upload) return props.members?.length ? t('editor.markdownMentionsFiles') : t('editor.markdownFiles')
  return props.members?.length ? t('editor.markdownMentions') : t('editor.markdown')
})

function onKeydown(e: KeyboardEvent) {
  const el = textarea.value?.textareaRef
  if (el && (e.key === 'Backspace' || e.key === 'Delete')) deleteMentionWhole(e, el)
  if (!suggestions.value.length) return
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    const n = suggestions.value.length
    highlighted.value = (highlighted.value + (e.key === 'ArrowDown' ? 1 : n - 1)) % n
  }
  else if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault()
    pick(suggestions.value[highlighted.value]!)
  }
  else if (e.key === 'Escape') {
    e.stopPropagation()
    mention.value = null
  }
}
</script>

<template>
  <div class="space-y-1">
    <div class="flex gap-1">
      <UButton size="xs" :variant="preview ? 'ghost' : 'soft'" color="neutral" :label="t('editor.write')" @click="preview = false" />
      <UButton size="xs" :variant="preview ? 'soft' : 'ghost'" color="neutral" :label="t('editor.preview')" @click="preview = true" />
      <UTooltip v-if="props.upload" :text="t('editor.addImageHint')">
        <UButton
          size="xs"
          variant="ghost"
          color="neutral"
          icon="i-lucide-image-plus"
          :aria-label="t('editor.addImage')"
          :disabled="props.disabled"
          @click="pickFiles"
        >
          <span class="hidden sm:inline">{{ t('editor.addImage') }}</span>
        </UButton>
      </UTooltip>
      <input ref="fileInput" type="file" accept="image/*" multiple class="hidden" @change="onPick">
      <span class="ms-auto text-xs text-dimmed self-center text-end">{{ hint }}</span>
    </div>
    <div v-if="preview" class="min-h-20 rounded-md ring ring-default p-3">
      <MarkdownText v-if="model.trim()" :text="model" />
      <p v-else class="text-sm text-muted">
        {{ t('editor.nothingToPreview') }}
      </p>
    </div>
    <div
      v-else
      class="relative rounded-md"
      :class="dragOver && 'ring-2 ring-primary'"
      @dragover="onDragOver"
      @dragleave="dragOver = false"
      @drop="onDrop"
    >
      <UTextarea
        ref="textarea"
        :model-value="state.text"
        class="w-full"
        :rows="props.rows ?? 6"
        :ui="{ base: 'resize-none' }"
        :placeholder="props.placeholder"
        :disabled="props.disabled"
        @beforeinput="onBeforeInput"
        @input="onInput"
        @click="onClick"
        @keyup="onKeyup"
        @keydown="onKeydown"
        @blur="mention = null"
        @paste="onPaste"
        @scroll="scrollTop = ($event.target as HTMLTextAreaElement).scrollTop"
      >
        <div
          v-if="state.mentions.length"
          aria-hidden="true"
          class="pointer-events-none absolute overflow-hidden border-solid border-transparent whitespace-pre-wrap break-words text-transparent"
          :style="overlayStyle"
        >
          <div :style="{ transform: `translateY(-${scrollTop}px)` }">
            <!-- One line: whitespace between these would shift the boxes. -->
            <component :is="seg.mention ? 'mark' : 'span'" v-for="(seg, i) in segments" :key="i" :class="seg.mention && 'mention-mark'">{{ seg.text }}</component>
          </div>
        </div>
      </UTextarea>
      <ul
        v-if="suggestions.length"
        role="listbox"
        :aria-label="t('editor.mention')"
        class="absolute inset-x-0 top-full z-10 mt-1 max-w-xs rounded-md bg-default p-1 shadow-lg ring ring-default"
      >
        <li
          v-for="(m, i) in suggestions"
          :key="m.userId"
          role="option"
          :aria-selected="i === highlighted"
          class="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm"
          :class="i === highlighted ? 'bg-elevated' : ''"
          @mousedown.prevent="pick(m)"
          @mouseenter="highlighted = i"
        >
          <UAvatar v-bind="personAvatar(m)" size="2xs" />
          <span class="truncate">{{ m.name }}</span>
          <BotBadge v-if="m.isBot" />
          <span v-else class="truncate text-xs text-muted">{{ m.email }}</span>
        </li>
      </ul>
    </div>
  </div>
</template>
