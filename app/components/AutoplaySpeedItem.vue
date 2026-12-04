<script setup lang="ts">
import { AUTOPLAY_DEFAULT, AUTOPLAY_MAX, AUTOPLAY_MIN, type AutoplaySpeed } from '~/utils/carouselColumns'

// The "Speed" item of a column menu (the `autoplay-speed` slot): icon, label and a slider.
defineProps<{ icon?: string, label?: string, speed: AutoplaySpeed | null }>()
const emit = defineEmits<{ update: [speed: AutoplaySpeed] }>()

/** Slider keys stay with the slider; Escape and Tab still reach the menu. */
function sliderMenuKey(e: KeyboardEvent) {
  if (e.key !== 'Escape' && e.key !== 'Tab') e.stopPropagation()
}
</script>

<template>
  <UIcon v-if="icon" :name="icon" class="shrink-0 size-5 text-dimmed" />
  <span class="shrink-0">{{ label }}</span>
  <!-- Keep the slider's own keys and drags from the menu's item navigation and focus.
       Menu items align their children to the top (items-start), so centre the slider on the label. -->
  <div class="flex-1 min-w-24 px-1 self-center flex items-center" @keydown="sliderMenuKey" @pointermove.stop @pointerdown.stop>
    <USlider
      :model-value="speed ?? AUTOPLAY_DEFAULT"
      :min="AUTOPLAY_MIN"
      :max="AUTOPLAY_MAX"
      :step="1"
      size="sm"
      :tooltip="true"
      :aria-label="label"
      @update:model-value="(v) => emit('update', typeof v === 'number' ? v : AUTOPLAY_DEFAULT)"
    />
  </div>
</template>
