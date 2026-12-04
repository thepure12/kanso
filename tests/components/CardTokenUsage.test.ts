import { mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it } from 'vitest'
import CardTokenUsage from '~/components/CardTokenUsage.vue'
import type { TokenUsage } from '#shared/types/board'

const entry = (patch: Partial<TokenUsage>): TokenUsage => ({
  id: crypto.randomUUID(), userId: 'b1', userName: 'Claude', model: 'claude-opus-5-5',
  inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: null, note: '', createdAt: '2026-12-04T10:00:00Z',
  ...patch,
})

describe('CardTokenUsage', () => {
  it('shows nothing while the card has no usage', async () => {
    for (const items of [null, []]) {
      const w = await mountSuspended(CardTokenUsage, { props: { items } })
      expect(w.find('[data-testid="card-token-usage"]').exists()).toBe(false)
    }
  })

  it('sums per model with a total row, cache and cost columns only when used', async () => {
    const w = await mountSuspended(CardTokenUsage, { props: { items: [
      entry({ inputTokens: 1000, outputTokens: 200, costUsd: 0.5 }),
      entry({ inputTokens: 500, outputTokens: 100, costUsd: 0.25 }),
      entry({ model: null, inputTokens: 10, outputTokens: 5 }),
    ] } })
    const rows = w.findAll('tbody tr').map(r => r.findAll('td').map(td => td.text()))
    expect(rows).toEqual([
      ['claude-opus-5-5', '1,500', '300', '$0.75'],
      ['Unknown model', '10', '5', '–'],
      ['Total', '1,510', '305', '$0.75'],
    ])
    expect(w.text()).toContain('3 entries')
    expect(w.text()).not.toContain('Cache read')
  })

  it('has no total row for a single model and compacts big counts', async () => {
    const w = await mountSuspended(CardTokenUsage, { props: { items: [entry({ inputTokens: 1_234_567, outputTokens: 2, cacheReadTokens: 50_000 })] } })
    const rows = w.findAll('tbody tr').map(r => r.findAll('td').map(td => td.text()))
    expect(rows).toEqual([['claude-opus-5-5', '1.2M', '2', '50K', '0']])
  })
})
