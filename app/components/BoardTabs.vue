<script setup lang="ts">
import { VueDraggable } from 'vue-draggable-plus'
import { type BoardTab, type BoardTabGroup, type TabGroupColor, boardTabPath, shownBoardTabs, TAB_GROUP_NAME_MAX, tabGroupColors, tabGroupColorValues } from '~/utils/boardTabs'

/**
 * Tab strip of the boards and custom views open on this device (`useBoardTabs`),
 * shown above the board or view header once two or more are open. Middle-click or the x closes a tab;
 * closing the current one opens its neighbour (or the home page). Tabs are
 * reordered by dragging them or with Alt+Shift+Left/Right on a focused tab.
 * Right-click (or the context menu key) on a tab puts it into a tab group: a
 * coloured, named chip before its tabs; clicking the chip collapses the group,
 * right-clicking it renames, recolours, ungroups or closes the group.
 * Tabs closed here can be reopened (menu item, or Alt+Shift+T in the layout).
 */
const props = defineProps<{ activeId: string }>()
const { t } = useI18n()
const { tabs, groups, forget, forgetGroup, move, drop, group, ungroupTab, ungroup, updateGroup, canReopen, reopen } = useBoardTabs()

// Sortable needs a list it may write; it mirrors the stored tabs.
const list = ref<BoardTab[]>([])
watch(tabs, v => { list.value = [...v] }, { immediate: true })

// Menu icons in the group colours (spelled out so Tailwind finds them).
const tabGroupIconClass: Record<TabGroupColor, string> = {
  grey: 'text-zinc-500',
  blue: 'text-blue-500',
  red: 'text-red-500',
  yellow: 'text-yellow-500',
  green: 'text-green-500',
  pink: 'text-pink-500',
  purple: 'text-purple-500',
  cyan: 'text-cyan-500',
  orange: 'text-orange-500',
}

const groupById = computed(() => new Map(groups.value.map(g => [g.id, g])))
const shown = computed(() => shownBoardTabs(list.value, groups.value, props.activeId))

/** Whether the tab at `i` starts its group's run (it carries the group chip). */
function startsGroup(i: number): BoardTabGroup | undefined {
  const tab = list.value[i]!
  if (!tab.groupId || list.value[i - 1]?.groupId === tab.groupId) return undefined
  return groupById.value.get(tab.groupId)
}

function groupColor(tab: BoardTab): string | undefined {
  const g = tab.groupId ? groupById.value.get(tab.groupId) : undefined
  return g ? tabGroupColorValues[g.color] : undefined
}

function groupLabel(g: BoardTabGroup): string {
  const count = tabs.value.filter(tab => tab.groupId === g.id).length
  return g.name || t('boardTabs.unnamedGroup', { count }, count)
}

function onDrop(e: { oldIndex?: number, newIndex?: number }) {
  const moved = e.newIndex === undefined ? undefined : list.value[e.newIndex]
  if (moved) drop(list.value.map(tab => tab.id), moved.id)
}

function onKeydown(e: KeyboardEvent, id: string) {
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return
  const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
  if (!step) return
  e.preventDefault()
  move(id, step)
  // Moving the node can drop focus; put it back on the moved tab.
  nextTick(() => strip.value?.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)?.focus())
}

function close(id: string) {
  const next = forget(id, { reopenable: true })
  if (id === props.activeId) navigateTo(next ? boardTabPath(next) : '/')
}

function closeGroup(groupId: string) {
  const wasActive = tabs.value.some(tab => tab.id === props.activeId && tab.groupId === groupId)
  const next = forgetGroup(groupId, props.activeId)
  if (wasActive) navigateTo(next ? boardTabPath(next) : '/')
}

function reopenClosed() {
  const tab = reopen()
  if (tab) navigateTo(boardTabPath(tab))
}

function onAuxClick(e: MouseEvent, id: string) {
  if (e.button !== 1) return
  e.preventDefault()
  close(id)
}

// Renaming a group: its chip turns into an input.
const editingGroupId = ref<string | null>(null)
const editingName = ref('')
function startRename(g: BoardTabGroup) {
  editingGroupId.value = g.id
  editingName.value = g.name
  nextTick(() => strip.value?.querySelector<HTMLInputElement>(`[data-group-input="${g.id}"]`)?.focus())
}
function finishRename(save: boolean) {
  const id = editingGroupId.value
  if (!id) return
  editingGroupId.value = null
  if (save) updateGroup(id, { name: editingName.value })
}

function addToNewGroup(id: string) {
  const groupId = group(id, null)
  nextTick(() => {
    const g = groupById.value.get(groupId)
    if (g) startRename(g)
  })
}

function tabMenu(tab: BoardTab) {
  const others = groups.value.filter(g => g.id !== tab.groupId)
  return [
    [
      { label: t('boardTabs.addToNewGroup'), icon: 'i-lucide-folder-plus', onSelect: () => addToNewGroup(tab.id) },
      ...(others.length
        ? [{
            label: t('boardTabs.addToGroup'),
            icon: 'i-lucide-folder-input',
            children: others.map(g => ({ label: groupLabel(g), icon: 'i-lucide-circle', ui: { itemLeadingIcon: tabGroupIconClass[g.color] }, onSelect: () => { group(tab.id, g.id) } })),
          }]
        : []),
      ...(tab.groupId ? [{ label: t('boardTabs.removeFromGroup'), icon: 'i-lucide-folder-minus', onSelect: () => ungroupTab(tab.id) }] : []),
    ],
    [
      { label: t('boardTabs.closeTab'), icon: 'i-lucide-x', onSelect: () => close(tab.id) },
      { label: t('boardTabs.reopenClosed'), icon: 'i-lucide-rotate-ccw', kbds: ['alt', 'shift', 't'], disabled: !canReopen.value, onSelect: reopenClosed },
    ],
  ]
}

function groupMenu(g: BoardTabGroup) {
  return [
    [
      { label: t('boardTabs.renameGroup'), icon: 'i-lucide-pencil', onSelect: () => startRename(g) },
      {
        label: t('boardTabs.groupColor'),
        icon: 'i-lucide-palette',
        children: tabGroupColors.map(c => ({
          label: t(`boardTabs.colors.${c}`),
          icon: c === g.color ? 'i-lucide-circle-check' : 'i-lucide-circle',
          ui: { itemLeadingIcon: tabGroupIconClass[c] },
          onSelect: () => updateGroup(g.id, { color: c }),
        })),
      },
      { label: g.collapsed ? t('boardTabs.expandGroup') : t('boardTabs.collapseGroup'), icon: g.collapsed ? 'i-lucide-chevrons-left-right' : 'i-lucide-chevrons-right-left', onSelect: () => updateGroup(g.id, { collapsed: !g.collapsed }) },
    ],
    [
      { label: t('boardTabs.ungroup'), icon: 'i-lucide-folder-x', onSelect: () => ungroup(g.id) },
      { label: t('boardTabs.closeGroup'), icon: 'i-lucide-x', color: 'error' as const, onSelect: () => closeGroup(g.id) },
    ],
  ]
}

// Keep the current tab in view when the strip scrolls.
const strip = ref<HTMLElement>()
onMounted(() => nextTick(() => {
  strip.value?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}))
</script>

<template>
  <nav v-if="tabs.length > 1" :aria-label="t('boardTabs.label')" class="border-b border-default">
    <div ref="strip">
      <VueDraggable
        v-model="list"
        tag="ul"
        direction="horizontal"
        :animation="150"
        :delay="200"
        :delay-on-touch-only="true"
        filter="button, input"
        :prevent-on-filter="false"
        ghost-class="opacity-40"
        class="flex items-end gap-1 overflow-x-auto px-2 sm:px-6 pt-1.5 [scrollbar-width:thin]"
        @update="onDrop"
      >
        <li
          v-for="(tab, i) in list"
          :key="tab.id"
          class="flex items-end shrink-0 gap-1"
          :class="!shown.has(tab.id) && !startsGroup(i) && 'hidden'"
          :data-group-id="tab.groupId"
        >
          <template v-if="startsGroup(i)">
            <UInput
              v-if="editingGroupId === startsGroup(i)!.id"
              v-model="editingName"
              size="xs"
              class="mb-1 w-32"
              :maxlength="TAB_GROUP_NAME_MAX"
              :placeholder="t('boardTabs.groupNamePlaceholder')"
              :aria-label="t('boardTabs.groupName')"
              :data-group-input="startsGroup(i)!.id"
              @keydown.enter.prevent="finishRename(true)"
              @keydown.escape.prevent.stop="finishRename(false)"
              @blur="finishRename(true)"
            />
            <UContextMenu v-else :items="groupMenu(startsGroup(i)!)">
              <button
                type="button"
                class="mb-1 flex items-center gap-1 max-w-40 rounded-md px-2 py-0.5 text-xs font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary"
                :class="startsGroup(i)!.name ? '' : 'min-w-5 justify-center'"
                :style="{ backgroundColor: tabGroupColorValues[startsGroup(i)!.color] }"
                :aria-expanded="!startsGroup(i)!.collapsed"
                :aria-label="t('boardTabs.groupToggle', { name: groupLabel(startsGroup(i)!) })"
                :title="t('boardTabs.groupHint')"
                @click="updateGroup(startsGroup(i)!.id, { collapsed: !startsGroup(i)!.collapsed })"
              >
                <span v-if="startsGroup(i)!.name" class="truncate">{{ startsGroup(i)!.name }}</span>
                <span v-else class="size-1.5 rounded-full bg-white/80" aria-hidden="true" />
              </button>
            </UContextMenu>
          </template>
          <UContextMenu v-if="shown.has(tab.id)" :items="tabMenu(tab)">
            <div
              class="group/tab relative flex items-center max-w-56 rounded-t-md border border-b-0 text-sm"
              :class="tab.id === activeId ? 'bg-default border-default text-highlighted font-medium -mb-px pb-px' : 'border-transparent text-muted hover:bg-elevated/60 hover:text-default'"
              @auxclick="onAuxClick($event, tab.id)"
            >
              <span
                v-if="groupColor(tab)"
                class="absolute inset-x-1 top-0 h-0.5 rounded-full"
                :style="{ backgroundColor: groupColor(tab) }"
                aria-hidden="true"
              />
              <NuxtLink
                :to="boardTabPath(tab)"
                :data-tab-id="tab.id"
                draggable="false"
                class="flex items-center gap-1 min-w-0 ps-3 py-1 focus-visible:outline-2 focus-visible:outline-primary rounded-sm"
                :aria-current="tab.id === activeId ? 'page' : undefined"
                :aria-keyshortcuts="'Alt+Shift+ArrowLeft Alt+Shift+ArrowRight'"
                :title="`${tab.name}\n${t('boardTabs.moveHint')}`"
                @keydown="onKeydown($event, tab.id)"
              >
                <template v-if="tab.kind === 'view'">
                  <UIcon name="i-lucide-columns-3" class="size-3.5 shrink-0" aria-hidden="true" />
                  <span class="sr-only">{{ t('boardTabs.view') }}</span>
                </template>
                <span v-if="tab.groupId && groupById.get(tab.groupId)" class="sr-only">{{ t('boardTabs.inGroup', { name: groupLabel(groupById.get(tab.groupId)!) }) }}</span>
                <span class="truncate">{{ tab.name }}</span>
              </NuxtLink>
              <UButton
                icon="i-lucide-x"
                size="xs"
                color="neutral"
                variant="link"
                class="mx-0.5 p-0.5"
                :class="tab.id !== activeId && 'pointer-fine:opacity-0 pointer-fine:group-hover/tab:opacity-100 focus-visible:opacity-100'"
                :aria-label="t('boardTabs.close', { name: tab.name })"
                @click="close(tab.id)"
              />
            </div>
          </UContextMenu>
        </li>
      </VueDraggable>
    </div>
  </nav>
</template>
