<script setup lang="ts">
import type { AccessGroup, Card, Column, ColumnGroup, Member, MemberAccess, Tag } from '#shared/types/board'

// Owner dialog for access groups: named limits given to several members at once.
// Members follow the group's limits while they are in it; people taken out of a
// group (or whose group is deleted) keep their current limits as their own.
const props = defineProps<{
  groups: AccessGroup[]
  /** Board members; owners are left out (never limited). */
  members: Member[]
  columns: Column[]
  cards: Card[]
  tags?: Tag[]
  columnGroups?: ColumnGroup[]
  saving?: boolean
}>()
const emit = defineEmits<{
  create: [group: Pick<AccessGroup, 'name' | 'access' | 'userIds'>]
  update: [group: AccessGroup, patch: Pick<AccessGroup, 'name' | 'access' | 'userIds'>]
  delete: [group: AccessGroup]
}>()
const open = defineModel<boolean>('open', { required: true })
const { t } = useI18n()
const confirm = useConfirm()

/** The group being edited: an id, 'new', or null for the list. */
const editing = ref<string | null>(null)
const draft = ref<{ name: string, userIds: string[], access: MemberAccess }>({ name: '', userIds: [], access: { defaultAccess: 'none', columns: {}, cards: {}, tags: {}, columnGroups: {} } })

watch(open, (isOpen) => { if (isOpen) editing.value = null })

const memberItems = computed(() => props.members
  .filter(m => m.role !== 'owner')
  .map(m => ({ label: m.name, value: m.userId, ...personItem(m, t('bots.badge')) })))
const memberName = (id: string) => props.members.find(m => m.userId === id)?.name

function edit(group: AccessGroup | null) {
  draft.value = group
    ? {
        name: group.name,
        userIds: group.userIds.filter(id => props.members.some(m => m.userId === id)),
        access: {
          defaultAccess: group.access.defaultAccess,
          columns: Object.fromEntries(Object.entries(group.access.columns).filter(([id]) => props.columns.some(c => c.id === id))),
          cards: Object.fromEntries(Object.entries(group.access.cards).filter(([id]) => props.cards.some(c => c.id === id))),
          tags: Object.fromEntries(Object.entries(group.access.tags).filter(([id]) => (props.tags ?? []).some(tag => tag.id === id))),
          columnGroups: Object.fromEntries(Object.entries(group.access.columnGroups).filter(([id]) => (props.columnGroups ?? []).some(g => g.id === id))),
        },
      }
    : { name: '', userIds: [], access: { defaultAccess: 'none', columns: {}, cards: {}, tags: {}, columnGroups: {} } }
  editing.value = group?.id ?? 'new'
}

const editedGroup = computed(() => props.groups.find(g => g.id === editing.value) ?? null)

function save() {
  const name = draft.value.name.trim()
  if (!name) return
  const value = { name, userIds: draft.value.userIds, access: draft.value.access }
  if (editedGroup.value) emit('update', editedGroup.value, value)
  else emit('create', value)
  editing.value = null
}

async function remove(group: AccessGroup) {
  if (await confirm({ title: t('accessGroups.confirmDelete', { name: group.name }), description: t('accessGroups.deleteNote'), confirmLabel: t('common.delete') })) emit('delete', group)
}
</script>

<template>
  <UModal v-model:open="open" :title="t('accessGroups.title')" :description="t('accessGroups.description')" :ui="{ content: 'max-w-xl' }">
    <template #body>
      <div v-if="editing === null" class="space-y-3">
        <p v-if="!props.groups.length" class="text-sm text-muted">
          {{ t('accessGroups.empty') }}
        </p>
        <div v-for="group in props.groups" :key="group.id" class="flex items-center gap-3">
          <UIcon name="i-lucide-shield" class="size-4 text-dimmed shrink-0" />
          <div class="flex-1 min-w-0">
            <div class="truncate text-sm font-medium">
              {{ group.name }}
            </div>
            <div class="truncate text-xs text-muted">
              {{ group.userIds.length ? group.userIds.map(memberName).filter(Boolean).join(', ') : t('accessGroups.noMembers') }}
            </div>
          </div>
          <UButton color="neutral" variant="ghost" icon="i-lucide-pencil" :aria-label="t('accessGroups.edit', { name: group.name })" @click="edit(group)" />
          <UButton color="error" variant="ghost" icon="i-lucide-trash" :aria-label="t('accessGroups.delete', { name: group.name })" @click="remove(group)" />
        </div>
        <div class="flex justify-end pt-2">
          <UButton icon="i-lucide-plus" :label="t('accessGroups.add')" :disabled="props.saving" @click="edit(null)" />
        </div>
      </div>

      <form v-else class="space-y-5" @submit.prevent="save">
        <UFormField :label="t('accessGroups.name')" required>
          <UInput v-model="draft.name" :maxlength="50" class="w-full" autofocus />
        </UFormField>
        <UFormField :label="t('accessGroups.members')" :help="t('accessGroups.membersHelp')">
          <USelectMenu
            v-model="draft.userIds"
            :items="memberItems"
            value-key="value"
            multiple
            :placeholder="t('accessGroups.pickPeople')"
            class="w-full"
          />
        </UFormField>
        <UAlert color="neutral" variant="subtle" icon="i-lucide-eye" :description="t('accessGroups.viewerNote')" />
        <MemberAccessEditor v-model="draft.access" :columns="props.columns" :cards="props.cards" :tags="props.tags" :column-groups="props.columnGroups" />
        <div class="flex justify-between gap-2">
          <UButton color="neutral" variant="ghost" :label="t('common.cancel')" @click="editing = null" />
          <UButton type="submit" :label="t('common.save')" :loading="props.saving" :disabled="!draft.name.trim()" />
        </div>
      </form>
    </template>
  </UModal>
</template>
