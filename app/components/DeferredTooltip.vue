<script setup lang="ts">
// A UTooltip that mounts only once `armed` is true; until then the slot renders alone.
// Each UTooltip sets up a Reka tooltip on mount, so a big board with tooltips on every card
// pays for hundreds of them; BoardCard arms its tooltips on the first hover or focus.
// Other attributes (text, content, disabled, ...) go to UTooltip.
defineOptions({ inheritAttrs: false })
const props = withDefaults(defineProps<{ armed?: boolean }>(), { armed: true })
</script>

<template>
  <UTooltip v-if="props.armed" v-bind="$attrs">
    <slot />
  </UTooltip>
  <slot v-else />
</template>
