<script setup lang="ts">
import type { AccessGroup, Card, Column, ColumnGroup, Member, MemberAccess, Tag } from '#shared/types/board'

// Owner dialog limiting a non-owner to column tags, columns, card tags and cards: either through an access
// group (the group's limits, AccessGroupsModal) or with the member's own default
// access plus per-column-tag, per-column, per-card-tag and per-card overrides. The server enforces it (RLS).
const props = defineProps<{
  member: Member
  columns: Column[]
  cards: Card[]
  tags?: Tag[]
  columnGroups?: ColumnGroup[]
  /** Current limits; null = not limited. */
  access: MemberAccess | null
  groups?: AccessGroup[]
  saving?: boolean
}>()
const emit = defineEmits<{ save: [access: MemberAccess], join: [group: AccessGroup], remove: [] }>()
const open = defineModel<boolean>('open', { required: true })
const { t } = useI18n()

const OWN = 'own'
const draft = ref<MemberAccess>({ defaultAccess: 'none', columns: {}, cards: {}, tags: {}, columnGroups: {} })
const groupChoice = ref<string>(OWN)

const isViewer = computed(() => readOnlyRole(props.member.role))
const groups = computed(() => props.groups ?? [])
const pickedGroup = computed(() => groups.value.find(g => g.id === groupChoice.value) ?? null)

function ownStart(): MemberAccess {
  const a = props.access
  // Not limited yet: start from what the member has now, so the dialog shows their real access.
  return {
    defaultAccess: a?.defaultAccess ?? (isViewer.value ? 'read' : 'edit'),
    columns: Object.fromEntries(Object.entries(a?.columns ?? {}).filter(([id]) => props.columns.some(c => c.id === id))),
    cards: Object.fromEntries(Object.entries(a?.cards ?? {}).filter(([id]) => props.cards.some(c => c.id === id))),
    tags: Object.fromEntries(Object.entries(a?.tags ?? {}).filter(([id]) => (props.tags ?? []).some(tag => tag.id === id))),
    columnGroups: Object.fromEntries(Object.entries(a?.columnGroups ?? {}).filter(([id]) => (props.columnGroups ?? []).some(g => g.id === id))),
  }
}

watch(open, (isOpen) => {
  if (!isOpen) return
  const groupId = props.access?.groupId
  groupChoice.value = groupId && groups.value.some(g => g.id === groupId) ? groupId : OWN
  draft.value = ownStart()
}, { immediate: true })

const groupItems = computed(() => [
  { label: t('memberAccess.ownLimits'), value: OWN },
  ...groups.value.map(g => ({ label: g.name, value: g.id, icon: 'i-lucide-shield' })),
])

// The editor shows the group's limits (read-only) while a group is picked.
const shown = computed<MemberAccess>({
  get: () => pickedGroup.value?.access ?? draft.value,
  set: (v) => { if (!pickedGroup.value) draft.value = v },
})

function save() {
  if (pickedGroup.value) emit('join', pickedGroup.value)
  else emit('save', draft.value)
}
</script>

<template>
  <UModal v-model:open="open" :title="t('memberAccess.title', { name: props.member.name })" :description="t('memberAccess.description')" :ui="{ content: 'max-w-xl' }">
    <template #body>
      <div class="space-y-5">
        <UAlert v-if="isViewer" color="neutral" variant="subtle" icon="i-lucide-eye" :description="t('memberAccess.viewerNote')" />

        <UFormField v-if="groups.length" :label="t('memberAccess.group')" :help="pickedGroup ? t('memberAccess.groupHelp') : t('memberAccess.ownHelp')">
          <USelect v-model="groupChoice" :items="groupItems" class="w-full" />
        </UFormField>

        <MemberAccessEditor v-model="shown" :columns="props.columns" :cards="props.cards" :tags="props.tags" :column-groups="props.columnGroups" :read-only="isViewer && !pickedGroup" :disabled="!!pickedGroup" />

        <div class="flex justify-between gap-2">
          <UButton
            color="neutral"
            variant="ghost"
            icon="i-lucide-shield-off"
            :label="t('memberAccess.remove')"
            :disabled="!props.access || props.saving"
            @click="emit('remove')"
          />
          <UButton :label="t('common.save')" :loading="props.saving" @click="save" />
        </div>
      </div>
    </template>
  </UModal>
</template>
