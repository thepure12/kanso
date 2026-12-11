<script setup lang="ts">
// Small "i" button with a tooltip for help text next to a label. A button so
// keyboard users reach it; the tooltip opens on hover and focus.
defineProps<{ text: string }>()
</script>

<template>
  <UTooltip :text="text" :content="{ side: 'top' }" :ui="{ content: 'max-w-64 h-auto', text: 'whitespace-normal' }">
    <UButton
      size="xs"
      color="neutral"
      variant="link"
      icon="i-lucide-info"
      class="p-0.5 align-middle"
      :aria-label="text"
      data-testid="info-tip"
    />
  </UTooltip>
</template>
