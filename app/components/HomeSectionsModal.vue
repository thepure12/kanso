<script setup lang="ts">
import { VueDraggable } from 'vue-draggable-plus'

export interface HomeSectionItem {
  key: string
  label: string
  icon: string
}

// Arranges the home page's shown sections: drag by the grip or use the arrow
// buttons. Every change applies at once (`reorder` with the shown keys in their
// new order); `reset` goes back to the default order.
const props = defineProps<{ sections: HomeSectionItem[], customized: boolean }>()
const emit = defineEmits<{ reorder: [keys: string[]], move: [key: string, delta: number], reset: [] }>()
const open = defineModel<boolean>('open', { default: false })
const { t } = useI18n()

const list = ref<HomeSectionItem[]>([])
watch(() => props.sections, (s) => { list.value = [...s] }, { immediate: true })
const onDrop = () => emit('reorder', list.value.map(s => s.key))
</script>

<template>
  <UModal v-model:open="open" :title="t('home.sections.title')" :description="t('home.sections.description')">
    <template #body>
      <VueDraggable v-model="list" handle=".section-handle" :animation="150" class="space-y-2" data-testid="home-sections-list" @update="onDrop">
        <div v-for="(section, i) in list" :key="section.key" class="flex items-center gap-2 rounded-md border border-default px-3 py-2" :data-section="section.key">
          <UIcon name="i-lucide-grip-vertical" class="section-handle size-4 cursor-grab text-dimmed shrink-0" />
          <UIcon :name="section.icon" class="size-4 text-muted shrink-0" />
          <span class="min-w-0 flex-1 truncate">{{ section.label }}</span>
          <UButton
            icon="i-lucide-arrow-up"
            color="neutral"
            variant="ghost"
            size="sm"
            :disabled="i === 0"
            :aria-label="t('home.sections.moveUp', { name: section.label })"
            @click="emit('move', section.key, -1)"
          />
          <UButton
            icon="i-lucide-arrow-down"
            color="neutral"
            variant="ghost"
            size="sm"
            :disabled="i === list.length - 1"
            :aria-label="t('home.sections.moveDown', { name: section.label })"
            @click="emit('move', section.key, 1)"
          />
        </div>
      </VueDraggable>
    </template>
    <template #footer>
      <div class="flex w-full justify-between gap-2">
        <UButton color="neutral" variant="ghost" icon="i-lucide-rotate-ccw" :label="t('home.sections.reset')" :disabled="!customized" @click="emit('reset')" />
        <UButton :label="t('common.done')" @click="open = false" />
      </div>
    </template>
  </UModal>
</template>
