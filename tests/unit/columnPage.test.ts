import { describe, expect, it } from 'vitest'
import { descriptionExcerpt, parseColumnPageLayout } from '../../app/utils/columnPage'

describe('descriptionExcerpt', () => {
  it('turns Markdown into one line of plain text', () => {
    expect(descriptionExcerpt('# Title\n\nSome **bold** and _italic_ text.\n\n- one\n- [x] two\n1. three\n> quoted'))
      .toBe('Title Some bold and italic text. one two three quoted')
  })

  it('keeps names of mentions, images and links', () => {
    expect(descriptionExcerpt('Ask @[Ann Lee](user:1234) about ![shot.png](attachment:abc) on [the site](https://x.test)'))
      .toBe('Ask @Ann Lee about [shot.png] on the site')
  })

  it('leaves underscores inside words and drops code fences', () => {
    expect(descriptionExcerpt('Rename `snake_case` here\n```ts\nconst a_b = 1\n```')).toBe('Rename snake_case here const a_b = 1')
  })

  it('cuts long text with an ellipsis', () => {
    const text = descriptionExcerpt('word '.repeat(100), 20)
    expect(text.length).toBeLessThanOrEqual(20)
    expect(text.endsWith('…')).toBe(true)
  })
})

describe('parseColumnPageLayout', () => {
  it('accepts the known layouts and falls back to list', () => {
    expect(parseColumnPageLayout('grid')).toBe('grid')
    expect(parseColumnPageLayout('table')).toBe('table')
    expect(parseColumnPageLayout('cards')).toBe('list')
    expect(parseColumnPageLayout(null)).toBe('list')
  })
})
