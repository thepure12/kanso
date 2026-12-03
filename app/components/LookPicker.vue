<script setup lang="ts">
import { uiStyles, type UiStyle } from '#shared/uiStyle'

// Picks the personal Look (/account) from small live previews: each tile sets
// its own data-ui-style, so main.css draws the mini board in that style
// whatever the page's own style is. Native radios keep keyboard use.
const props = defineProps<{ modelValue: UiStyle, disabled?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: UiStyle] }>()
const { t } = useI18n()
const name = useId()

function pick(value: UiStyle) {
  if (value !== props.modelValue) emit('update:modelValue', value)
}
</script>

<template>
  <div role="radiogroup" :aria-label="t('account.look.title')" class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
    <label
      v-for="style in uiStyles"
      :key="style"
      class="group flex flex-col gap-2 rounded-lg p-2 cursor-pointer ring ring-default hover:ring-accented has-checked:ring-2 has-checked:ring-primary has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-primary has-disabled:cursor-default has-disabled:opacity-60"
      :data-look="style"
    >
      <input
        type="radio"
        class="sr-only"
        :name="name"
        :value="style"
        :checked="modelValue === style"
        :disabled="disabled"
        @change="pick(style)"
      >
      <div
        :data-ui-style="style"
        aria-hidden="true"
        class="relative h-28 overflow-hidden rounded-md bg-linear-to-br from-primary/25 to-info/20"
      >
        <div class="ui-header flex items-center gap-1 px-2 h-5 bg-default/90 border-b border-default">
          <span class="size-2 rounded-full bg-primary" />
          <span class="h-1.5 w-1/4 rounded-full bg-accented" />
          <span class="ml-auto h-3 w-6 rounded-sm bg-primary ui-raised ui-raised-solid" />
        </div>
        <div class="grid grid-cols-2 gap-2 p-2">
          <div v-for="col in 2" :key="col" class="ui-column min-w-0 rounded-md bg-elevated p-1.5 space-y-1.5">
            <span class="block h-1.5 w-2/3 rounded-full bg-accented" />
            <div
              v-for="card in (col === 1 ? 2 : 1)"
              :key="card"
              class="ui-surface ui-lift block w-full rounded-sm bg-default ring ring-default px-1.5 py-1 space-y-1 overflow-hidden"
            >
              <span class="block h-1 w-10/12 rounded-full bg-accented" />
              <span class="block h-1 rounded-full" :class="card === 1 ? 'w-1/2 bg-primary/70' : 'w-2/3 bg-accented'" />
            </div>
            <span v-if="col === 2" class="ui-inset block h-3.5 rounded-sm bg-default ring ring-accented" />
          </div>
        </div>
      </div>
      <span class="px-0.5">
        <span class="block text-sm font-medium">{{ t(`account.look.${style}`) }}</span>
        <span class="block text-xs text-muted">{{ t(`account.look.${style}Help`) }}</span>
      </span>
    </label>
  </div>
</template>
