import { describe, expect, it } from 'vitest'
import { sumCardTokens } from '../../shared/tokenUsage'
import { columnTokensText, formatTokens } from '../../app/utils/tokenUsage'
import { serverI18n } from '../../server/utils/i18n'

describe('sumCardTokens', () => {
  it('is null when no card has tokens', () => {
    expect(sumCardTokens([])).toBeNull()
    expect(sumCardTokens([{ tokens: null }, {}])).toBeNull()
  })

  it('sums counts and the costs that were reported', () => {
    expect(sumCardTokens([
      { tokens: { count: 1000, costUsd: null } },
      { tokens: null },
      { tokens: { count: 250, costUsd: 0.5 } },
      { tokens: { count: 50, costUsd: 0.25 } },
    ])).toEqual({ count: 1300, costUsd: 0.75 })
    expect(sumCardTokens([{ tokens: { count: 7, costUsd: null } }])).toEqual({ count: 7, costUsd: null })
  })
})

describe('column token text', () => {
  const { t } = serverI18n('en')

  it('formats counts compactly from 10,000 on', () => {
    expect(formatTokens(9999, 'en')).toBe('9,999')
    expect(formatTokens(1_234_567, 'en')).toBe('1.2M')
  })

  it('names the full count, shown cards and the cost', () => {
    expect(columnTokensText({ count: 1_234_567, costUsd: null }, false, t, 'en')).toBe('1,234,567 tokens used by agents')
    expect(columnTokensText({ count: 1, costUsd: 0.5 }, true, t, 'en')).toBe('1 token used by agents in shown cards · $0.50')
    expect(columnTokensText({ count: 20, costUsd: 3.456 }, false, t, 'en')).toBe('20 tokens used by agents · $3.46')
  })
})
