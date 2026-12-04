<script setup lang="ts">
// Under a carousel column: previous / next, the position and, while auto-playing, play/pause.
// With auto-play the arrows go round (past the last card to the first).
const props = defineProps<{ index: number, count: number, autoplay: boolean, playing: boolean }>()
const emit = defineEmits<{ step: [step: number, wrap: boolean], toggle: [] }>()
const { t } = useI18n()
</script>

<template>
  <div class="flex items-center justify-center gap-2 text-sm text-muted" data-testid="carousel-controls">
    <UButton
      icon="i-lucide-chevron-left"
      size="xs"
      color="neutral"
      variant="ghost"
      :disabled="!props.autoplay && props.index <= 0"
      :aria-label="t('board.column.carouselPrev')"
      @click="emit('step', -1, props.autoplay)"
    />
    <span :aria-live="props.playing ? 'off' : 'polite'" class="tabular-nums" :aria-label="t('board.column.carouselPosition', { n: props.index + 1, count: props.count })">{{ props.index + 1 }} / {{ props.count }}</span>
    <UButton
      icon="i-lucide-chevron-right"
      size="xs"
      color="neutral"
      variant="ghost"
      :disabled="!props.autoplay && props.index >= props.count - 1"
      :aria-label="t('board.column.carouselNext')"
      @click="emit('step', 1, props.autoplay)"
    />
    <UButton
      v-if="props.autoplay && props.count > 1"
      :icon="props.playing ? 'i-lucide-pause' : 'i-lucide-play'"
      size="xs"
      color="neutral"
      variant="ghost"
      :aria-label="props.playing ? t('board.column.carouselPause') : t('board.column.carouselPlay')"
      @click="emit('toggle')"
    />
  </div>
</template>
