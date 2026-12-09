<script setup lang="ts">
import type { CustomViewSummary } from '#shared/types/customViews'
import { VueDraggable } from 'vue-draggable-plus'
import { backgroundStyle } from '#shared/boardBackgrounds'
import { onHomeTileKey } from '~/composables/useHomeTileOrder'

// `sortable`: tiles reorder as in BoardGrid; `reorder` gets every view id in the new order.
const props = defineProps<{ views: CustomViewSummary[], sortable?: boolean }>()
const emit = defineEmits<{ star: [view: CustomViewSummary], reorder: [ids: string[]] }>()
const reorder = (ids: string[]) => emit('reorder', ids)
const onKey = (e: KeyboardEvent, id: string) => {
  if (props.sortable) onHomeTileKey(e, props.views.map(v => v.id), id, reorder)
}
const { t } = useI18n()
</script>

<template>
  <VueDraggable
    :model-value="views"
    :disabled="!sortable"
    :animation="150"
    :delay="200"
    :delay-on-touch-only="true"
    :touch-start-threshold="5"
    ghost-class="opacity-40"
    class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
    @update:model-value="(list: CustomViewSummary[]) => reorder(list.map(v => v.id))"
  >
    <NuxtLink
      v-for="v in views"
      :key="v.id"
      :to="`/views/${v.id}`"
      data-testid="custom-view-tile"
      :data-tile-id="v.id"
      :aria-keyshortcuts="sortable ? 'Alt+Shift+ArrowLeft Alt+Shift+ArrowRight' : undefined"
      @keydown="onKey($event, v.id)"
    >
      <UCard class="hover:ring-primary transition overflow-hidden" :ui="{ header: 'p-0 sm:px-0 h-14' }">
        <template v-if="v.background" #header>
          <div class="size-full" :style="backgroundStyle(v.background, { viewId: v.id }, true, basePath(), v.accent)" />
        </template>
        <div class="flex items-start justify-between gap-2">
          <h3 class="font-medium truncate">
            {{ v.name }}
          </h3>
          <UTooltip :text="v.starred ? t('customViews.unstar') : t('customViews.star')">
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              class="shrink-0"
              :class="v.starred ? 'text-warning' : 'text-dimmed'"
              :aria-label="v.starred ? t('customViews.unstar') : t('customViews.star')"
              :aria-pressed="v.starred"
              @click.prevent.stop="emit('star', v)"
            >
              <template #leading>
                <UIcon name="i-lucide-star" mode="svg" class="size-4" :class="v.starred && '[&_*]:fill-current'" />
              </template>
            </UButton>
          </UTooltip>
        </div>
        <p class="text-sm text-muted mt-2 flex items-center gap-1">
          <UIcon name="i-lucide-columns-3" /> {{ t('customViews.columnCount', {}, v.columnCount) }}
        </p>
      </UCard>
    </NuxtLink>
  </VueDraggable>
</template>
