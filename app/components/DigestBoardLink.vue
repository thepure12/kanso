<script setup lang="ts">
// The arrow at the end of a digest row: goes to the card on its board page
// (a plain click on the row opens the card in place instead).
defineProps<{ to: string }>()
const { t } = useI18n()
</script>

<template>
  <UTooltip :text="t('digests.openOnBoard')">
    <UButton
      :to="to" icon="i-lucide-square-arrow-out-up-right" color="neutral" variant="ghost" size="sm"
      class="mx-1 shrink-0 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 focus-visible:opacity-100" :aria-label="t('digests.openOnBoard')" data-open-board
    />
  </UTooltip>
</template>
