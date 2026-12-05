<script setup lang="ts">
// Chevron before a home page section heading that folds the section.
const props = defineProps<{ collapsed: boolean, label: string, controls: string }>()
defineEmits<{ toggle: [] }>()
const { t } = useI18n()
const aria = computed(() => t(props.collapsed ? 'home.expandSection' : 'home.collapseSection', { section: props.label }))
</script>

<template>
  <UButton
    :icon="collapsed ? 'i-lucide-chevron-right' : 'i-lucide-chevron-down'"
    color="neutral"
    variant="ghost"
    size="sm"
    class="-ms-2"
    :aria-label="aria"
    :aria-expanded="!collapsed"
    :aria-controls="controls"
    data-testid="section-toggle"
    @click="$emit('toggle')"
  />
</template>
