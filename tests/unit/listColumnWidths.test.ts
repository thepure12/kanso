import { describe, expect, it } from 'vitest'
import { LIST_COLUMN_MAX, LIST_COLUMN_MIN, clampListColumnWidth, defaultListColumnWidth, fixedListColumnWidths, parseListColumnWidths, pruneListColumnWidths } from '../../app/utils/listColumnWidths'

describe('list column widths', () => {
  it('clamps and rounds widths', () => {
    expect(clampListColumnWidth(10)).toBe(LIST_COLUMN_MIN)
    expect(clampListColumnWidth(5000)).toBe(LIST_COLUMN_MAX)
    expect(clampListColumnWidth(150.4)).toBe(150)
    expect(clampListColumnWidth(Number.NaN, 'title')).toBe(defaultListColumnWidth('title'))
  })

  it('parses stored widths, ignoring bad data', () => {
    expect(parseListColumnWidths(null)).toEqual({})
    expect(parseListColumnWidths('nope')).toEqual({})
    expect(parseListColumnWidths('[1]')).toEqual({})
    expect(parseListColumnWidths('{"title":400,"due":"x","tags":9999}')).toEqual({ title: 400, tags: LIST_COLUMN_MAX })
  })

  it('prunes gone columns and fills defaults for fixed layout', () => {
    expect(pruneListColumnWidths({ title: 300, 'field:gone': 200 }, ['title', 'due'])).toEqual({ title: 300 })
    expect(fixedListColumnWidths({ title: 300 }, ['title', 'due', 'field:x'])).toEqual({
      title: 300, due: defaultListColumnWidth('due'), 'field:x': defaultListColumnWidth('field:x'),
    })
  })
})
