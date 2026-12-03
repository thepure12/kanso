<script setup lang="ts">
import type { UiStyle } from '#shared/uiStyle'

// A small, static board drawn in one Look (/account), with the real UCard,
// UButton and UInput so it shows what the app will look like. It carries its own
// data-ui-style, so it follows the picked tile at once, even while the save runs.
// Nothing in it does anything (hidden from screen readers, out of the tab order;
// not inert, since hover and press show the look's effects).
defineProps<{ look: UiStyle }>()
const { t } = useI18n()
const backed = ref(false)

interface MockCard { title: string, tags: { name: string, color: string }[], due?: string, overdue?: boolean, checklist?: string, people: string[], done?: boolean }

const columns = computed<{ title: string, cards: MockCard[] }[]>(() => [
  {
    title: t('account.look.mock.todo'),
    cards: [
      { title: t('account.look.mock.card1'), tags: [{ name: t('account.look.mock.tagDesign'), color: '#a855f7' }], due: t('account.look.mock.due1'), people: ['A'] },
      { title: t('account.look.mock.card2'), tags: [{ name: t('account.look.mock.tagBug'), color: '#ef4444' }], due: t('account.look.mock.due2'), overdue: true, people: ['B', 'C'] },
    ],
  },
  {
    title: t('account.look.mock.doing'),
    cards: [
      { title: t('account.look.mock.card3'), tags: [{ name: t('account.look.mock.tagDesign'), color: '#a855f7' }, { name: t('account.look.mock.tagWeb'), color: '#0ea5e9' }], checklist: '2/5', people: ['A'] },
    ],
  },
  {
    title: t('account.look.mock.done'),
    cards: [
      { title: t('account.look.mock.card4'), tags: [], checklist: '4/4', people: ['C'], done: true },
    ],
  },
])
</script>

<template>
  <figure class="space-y-2">
    <div
      :data-ui-style="look"
      data-look-mock
      aria-hidden="true"
      class="rounded-lg overflow-hidden ring ring-default"
      :class="backed ? 'bg-linear-to-br from-primary/40 via-info/25 to-success/30' : 'bg-default'"
    >
      <div class="ui-header flex items-center gap-2 px-3 h-11 border-b border-default" :class="backed ? 'bg-default/80' : 'bg-default'">
        <UIcon name="i-lucide-kanban" class="size-4 text-primary shrink-0" />
        <span class="text-sm font-semibold truncate">{{ t('account.look.mock.board') }}</span>
        <UIcon name="i-lucide-star" class="size-4 text-warning shrink-0" />
        <UInput
          size="xs"
          icon="i-lucide-search"
          :placeholder="t('account.look.mock.search')"
          class="ml-auto w-28 sm:w-40"
          readonly
          tabindex="-1"
        />
        <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-filter" :label="t('account.look.mock.filter')" class="hidden sm:inline-flex" tabindex="-1" />
        <UButton size="xs" icon="i-lucide-plus" :label="t('account.look.mock.add')" tabindex="-1" />
      </div>
      <div class="grid grid-cols-2 sm:grid-cols-3 gap-3 p-3">
        <section
          v-for="(col, i) in columns"
          :key="i"
          class="ui-column rounded-lg ring ring-default p-2 flex flex-col gap-2"
          :class="[backed ? 'bg-elevated/95' : 'bg-elevated/60', i === 2 && 'hidden sm:flex']"
        >
          <div class="flex items-center gap-2 px-1">
            <span class="text-sm font-semibold truncate">{{ col.title }}</span>
            <UBadge :label="String(col.cards.length)" color="neutral" variant="subtle" size="sm" />
          </div>
          <UCard
            v-for="(card, j) in col.cards"
            :key="j"
            :ui="{ body: 'p-2.5 sm:p-2.5' }"
            class="ui-lift"
          >
            <div class="space-y-1.5">
              <div v-if="card.tags.length" class="flex flex-wrap gap-1">
                <span
                  v-for="tag in card.tags"
                  :key="tag.name"
                  class="inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium text-white"
                  :style="{ backgroundColor: tag.color }"
                >{{ tag.name }}</span>
              </div>
              <p class="flex items-start gap-1.5 text-sm leading-snug">
                <UIcon v-if="card.done" name="i-lucide-circle-check" class="size-4 mt-0.5 text-success shrink-0" />
                <span :class="card.done && 'text-muted line-through'">{{ card.title }}</span>
              </p>
              <div class="flex items-center gap-2 text-xs text-muted">
                <span v-if="card.due" class="inline-flex items-center gap-1" :class="card.overdue && 'text-error'">
                  <UIcon name="i-lucide-calendar" class="size-3.5" />{{ card.due }}
                </span>
                <span v-if="card.checklist" class="inline-flex items-center gap-1">
                  <UIcon name="i-lucide-list-checks" class="size-3.5" />{{ card.checklist }}
                </span>
                <span class="ml-auto flex -space-x-1">
                  <span
                    v-for="p in card.people"
                    :key="p"
                    class="size-5 rounded-full bg-primary/20 text-primary ring-2 ring-default grid place-items-center text-[10px] font-semibold"
                  >{{ p }}</span>
                </span>
              </div>
            </div>
          </UCard>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-plus"
            :label="t('account.look.mock.addCard')"
            class="justify-start"
            tabindex="-1"
          />
        </section>
      </div>
    </div>
    <figcaption class="flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
      <span>{{ t('account.look.mock.caption', { look: t(`account.look.${look}`) }) }}</span>
      <USwitch v-model="backed" size="sm" :label="t('account.look.mock.background')" />
    </figcaption>
  </figure>
</template>
