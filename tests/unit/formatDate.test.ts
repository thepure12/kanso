import { describe, expect, it } from 'vitest'
import { formatDate } from '../../app/utils/format'

describe('formatDate', () => {
  const year = new Date().getFullYear()

  it('leaves the year out for this year and shows it otherwise', () => {
    expect(formatDate(`${year}-03-12`, 'en-GB')).toBe('12 Mar')
    expect(formatDate(`${year + 1}-03-12`, 'en-GB')).toBe(`12 Mar ${year + 1}`)
  })

  it('keeps the locales apart', () => {
    expect(formatDate(`${year}-03-12`, 'en-US')).toBe('Mar 12')
    expect(formatDate(`${year}-03-12`, 'de')).toBe('12. März')
    expect(formatDate(`${year}-03-12`, 'en-GB')).toBe('12 Mar')
  })
})
