<script setup lang="ts">
import type { TokenUsage } from '#shared/types/board'
import { tokenUsageTotals } from '#shared/tokenUsage'

// Read-only: agents (bots) log usage through the API or MCP. Shown only once a card has some.
const props = defineProps<{ items: TokenUsage[] | null }>()
const { t, locale } = useI18n()

const totals = computed(() => tokenUsageTotals(props.items ?? []))
const rows = computed(() => totals.value.models.length > 1 ? [...totals.value.models, totals.value.total] : totals.value.models)
const hasCache = computed(() => totals.value.total.cacheReadTokens > 0 || totals.value.total.cacheWriteTokens > 0)
const hasCost = computed(() => totals.value.total.costUsd !== null)

const count = (n: number) => new Intl.NumberFormat(locale.value, { notation: n >= 10_000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(n)
const full = (n: number) => new Intl.NumberFormat(locale.value).format(n)
const cost = (n: number | null) => n === null ? '–' : new Intl.NumberFormat(locale.value, { style: 'currency', currency: 'USD', maximumFractionDigits: n < 1 ? 4 : 2 }).format(n)
const label = (row: typeof rows.value[number], i: number) =>
  i === totals.value.models.length ? t('tokenUsage.total') : row.model ?? t('tokenUsage.unknownModel')
</script>

<template>
  <section v-if="props.items?.length" class="space-y-2" data-testid="card-token-usage">
    <div class="flex items-center gap-2">
      <UIcon name="i-lucide-cpu" class="size-4 text-dimmed" />
      <h3 class="text-sm font-medium">
        {{ t('tokenUsage.title') }}
      </h3>
      <span class="text-xs text-muted">{{ t('tokenUsage.runs', { n: totals.total.entries }, totals.total.entries) }}</span>
    </div>
    <div class="overflow-x-auto">
      <table class="text-sm w-full">
        <thead class="text-xs text-muted">
          <tr>
            <th class="text-start font-normal pe-3">
              {{ t('tokenUsage.model') }}
            </th>
            <th class="text-end font-normal px-2">
              {{ t('tokenUsage.input') }}
            </th>
            <th class="text-end font-normal px-2">
              {{ t('tokenUsage.output') }}
            </th>
            <th v-if="hasCache" class="text-end font-normal px-2">
              {{ t('tokenUsage.cacheRead') }}
            </th>
            <th v-if="hasCache" class="text-end font-normal px-2">
              {{ t('tokenUsage.cacheWrite') }}
            </th>
            <th v-if="hasCost" class="text-end font-normal ps-2">
              {{ t('tokenUsage.cost') }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, i) in rows" :key="i" :class="i === totals.models.length ? 'font-medium border-t border-default' : ''">
            <td class="pe-3 truncate max-w-48">
              {{ label(row, i) }}
            </td>
            <td class="text-end px-2 tabular-nums" :title="full(row.inputTokens)">
              {{ count(row.inputTokens) }}
            </td>
            <td class="text-end px-2 tabular-nums" :title="full(row.outputTokens)">
              {{ count(row.outputTokens) }}
            </td>
            <td v-if="hasCache" class="text-end px-2 tabular-nums" :title="full(row.cacheReadTokens)">
              {{ count(row.cacheReadTokens) }}
            </td>
            <td v-if="hasCache" class="text-end px-2 tabular-nums" :title="full(row.cacheWriteTokens)">
              {{ count(row.cacheWriteTokens) }}
            </td>
            <td v-if="hasCost" class="text-end ps-2 tabular-nums">
              {{ cost(row.costUsd) }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
