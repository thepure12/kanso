<script setup lang="ts">
import type { BoardDetail, BoardSummary, Column, Member, NewAgentRule, Tag } from '#shared/types/board'
import type { AgentRuleImportProblem } from '~/utils/agentRuleImport'

/** Copies agent rules of another board the user can see onto this one (columns and card tags matched by name). */
const props = defineProps<{
  boardId: string
  columns: Column[]
  tags: Tag[]
  members: Member[]
}>()
const emit = defineEmits<{ import: [rules: NewAgentRule[]] }>()
const { t } = useI18n()
const showError = useApiError()

const bots = computed(() => props.members.filter(m => m.isBot))
const botItems = computed(() => bots.value.map(m => ({ label: m.name, value: m.userId })))

const boards = ref<BoardSummary[] | null>(null)
const sourceId = ref<string | undefined>()
const source = ref<BoardDetail | null>(null)
const loading = ref(false)
const botId = ref<string | undefined>(bots.value[0]?.userId)
/** Source rule ids picked for import. */
const picked = ref<Set<string>>(new Set())

onMounted(async () => {
  try {
    const all = await $fetch<BoardSummary[]>('/api/boards')
    boards.value = all.filter(b => b.id !== props.boardId).sort((a, b) => a.name.localeCompare(b.name))
  }
  catch (err) {
    boards.value = []
    showError(err, t('agentRules.import.loadFailed'))
  }
})

const boardItems = computed(() => (boards.value ?? []).map(b => ({ label: b.name, value: b.id })))

watch(sourceId, async (id) => {
  source.value = null
  picked.value = new Set()
  if (!id) return
  loading.value = true
  try {
    const detail = await $fetch<BoardDetail>(`/api/boards/${id}`)
    if (sourceId.value !== id) return
    source.value = detail
  }
  catch (err) {
    showError(err, t('agentRules.import.loadFailed'))
  }
  finally {
    loading.value = false
  }
})

const items = computed(() => {
  const s = source.value
  if (!s) return []
  return mapAgentRules(
    s.agentRules,
    { columns: s.columns, tags: s.tags, botIds: s.members.filter(m => m.isBot).map(m => m.userId) },
    { columns: props.columns, tags: props.tags, botIds: bots.value.map(b => b.userId) },
    botId.value ?? null,
  )
})

// Every rule without a missing column or tag starts picked once a board's rules are shown
// (changing the bot later keeps the picks).
watch(source, () => {
  picked.value = new Set(items.value.filter(i => !i.problems.length).map(i => i.source.id))
})

/** Whether some rule takes the chosen bot (its own is not on this board). */
const needsBot = computed(() => items.value.some(i => !i.sameBot && !i.problems.length))
const chosen = computed(() => items.value.flatMap(i => i.rule && picked.value.has(i.source.id) ? [i.rule] : []))

function toggle(id: string, on: boolean | 'indeterminate') {
  const next = new Set(picked.value)
  if (on === true) next.add(id)
  else next.delete(id)
  picked.value = next
}

function problemText(p: AgentRuleImportProblem) {
  return t(`agentRules.import.missing.${p.kind}`, { name: p.name })
}

function submit() {
  if (!chosen.value.length) return
  emit('import', chosen.value)
  sourceId.value = undefined
}
</script>

<template>
  <div class="space-y-3" data-testid="agent-rule-import">
    <p class="text-sm text-muted">
      {{ t('agentRules.import.help') }}
    </p>
    <p v-if="boards && !boards.length" class="text-sm text-muted">
      {{ t('agentRules.import.noBoards') }}
    </p>
    <div v-else class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <UFormField :label="t('agentRules.import.board')">
        <USelectMenu
          v-model="sourceId"
          :items="boardItems"
          value-key="value"
          :loading="!boards"
          :placeholder="t('agentRules.import.pickBoard')"
          class="w-full"
          data-testid="agent-rule-import-board"
        />
      </UFormField>
      <UFormField v-if="needsBot" :label="t('agentRules.import.bot')" :help="t('agentRules.import.botHelp')">
        <USelect v-model="botId" :items="botItems" class="w-full" />
      </UFormField>
    </div>
    <p v-if="loading" class="text-sm text-muted">
      {{ t('common.loading') }}
    </p>
    <template v-else-if="source">
      <p v-if="!items.length" class="text-sm text-muted">
        {{ t('agentRules.import.noRules') }}
      </p>
      <div v-for="i in items" :key="i.source.id" class="flex items-start gap-2 text-sm" data-testid="agent-rule-import-item">
        <UCheckbox
          :model-value="picked.has(i.source.id)"
          :disabled="!i.rule"
          :aria-label="i.source.name"
          class="mt-0.5"
          @update:model-value="v => toggle(i.source.id, v)"
        />
        <div class="flex-1 min-w-0" :class="{ 'opacity-60': !i.rule }">
          <p class="font-medium">
            {{ i.source.name }}
          </p>
          <p v-for="p in i.problems" :key="p.kind" class="text-xs text-error">
            {{ problemText(p) }}
          </p>
          <p v-if="!i.problems.length && !i.sameBot && !i.rule" class="text-xs text-error">
            {{ t('agentRules.import.pickBot') }}
          </p>
        </div>
      </div>
      <UButton
        v-if="items.length"
        icon="i-lucide-download"
        :label="t('agentRules.import.submit', { count: chosen.length }, chosen.length)"
        :disabled="!chosen.length"
        data-testid="agent-rule-import-submit"
        @click="submit"
      />
    </template>
  </div>
</template>
