<script setup lang="ts">
import type { BoardSummary } from '#shared/types/board'
import { VueDraggable } from 'vue-draggable-plus'
import { backgroundStyle } from '#shared/boardBackgrounds'
import { onHomeTileKey } from '~/composables/useHomeTileOrder'

// With `sortable`, tiles are dragged into a new order (whole tile; on touch
// after a 200 ms hold, so swipes scroll) or moved with Alt+Shift+arrows;
// `reorder` gets every board id in the new order.
const props = defineProps<{ boards: BoardSummary[], sortable?: boolean }>()
const emit = defineEmits<{ star: [board: BoardSummary], reorder: [ids: string[]] }>()
const reorder = (ids: string[]) => emit('reorder', ids)
const onKey = (e: KeyboardEvent, id: string) => {
  if (props.sortable) onHomeTileKey(e, props.boards.map(b => b.id), id, reorder)
}

const roleColor = { owner: 'primary', editor: 'success', commenter: 'info', viewer: 'neutral' } as const
const { t } = useI18n()
</script>

<template>
  <VueDraggable
    :model-value="boards"
    :disabled="!sortable"
    :animation="150"
    :delay="200"
    :delay-on-touch-only="true"
    :touch-start-threshold="5"
    ghost-class="opacity-40"
    class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
    @update:model-value="(list: BoardSummary[]) => reorder(list.map(b => b.id))"
  >
    <NuxtLink
      v-for="b in boards"
      :key="b.id"
      :to="`/boards/${b.id}`"
      :data-tile-id="b.id"
      :aria-keyshortcuts="sortable ? 'Alt+Shift+ArrowLeft Alt+Shift+ArrowRight' : undefined"
      @keydown="onKey($event, b.id)"
    >
      <UCard class="hover:ring-primary transition overflow-hidden" :class="b.archivedAt && 'opacity-75'" :ui="{ header: 'p-0 sm:px-0 h-14' }">
        <template v-if="b.background" #header>
          <div class="size-full" :style="backgroundStyle(b.background, b.id, true, basePath(), b.accent)" />
        </template>
        <div class="flex items-start justify-between gap-2">
          <h3 class="font-medium truncate">
            {{ b.name }}
          </h3>
          <div class="flex items-center gap-1 shrink-0">
            <UBadge v-if="b.archivedAt" color="neutral" variant="outline" icon="i-lucide-archive" :label="t('board.grid.archived')" />
            <UBadge :color="roleColor[b.role]" variant="subtle" :label="t(`board.role.${b.role}`)" />
            <UTooltip :text="b.starred ? t('board.unstar') : t('board.star')">
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                :class="b.starred ? 'text-warning' : 'text-dimmed'"
                :aria-label="b.starred ? t('board.unstar') : t('board.star')"
                :aria-pressed="b.starred"
                @click.prevent.stop="emit('star', b)"
              >
                <template #leading>
                  <UIcon name="i-lucide-star" mode="svg" class="size-4" :class="b.starred && '[&_*]:fill-current'" />
                </template>
              </UButton>
            </UTooltip>
          </div>
        </div>
        <p class="text-sm text-muted mt-2 flex items-center gap-1">
          <UIcon name="i-lucide-users" /> {{ t('board.grid.members', { count: b.memberCount }, b.memberCount) }}
        </p>
      </UCard>
    </NuxtLink>
  </VueDraggable>
</template>
