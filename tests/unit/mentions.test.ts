import { describe, expect, it } from 'vitest'
import { mentionAround, mentionQuery, mentionTextAfterEdit, mentionToken, parseMentionText, replaceMentionText, serializeMentionText, widenToMentions } from '../../app/utils/mentions'

const id = '0b5b6c1e-6f43-4d0e-9a51-7d1f1c3c2a10'

describe('mentions', () => {
  it('builds tokens without characters that would break them', () => {
    expect(mentionToken({ userId: id, name: 'Ann [admin] (x)' })).toBe(`@[Ann admin x](user:${id})`)
  })

  it('finds the @query before the caret', () => {
    expect(mentionQuery('hi @an', 6)).toEqual({ start: 3, query: 'an' })
    expect(mentionQuery('@', 1)).toEqual({ start: 0, query: '' })
    expect(mentionQuery('mail a@b.c', 10)).toBeNull()
    expect(mentionQuery('hi @an more', 11)).toBeNull()
  })

  const stored = `Hi @[Ann](user:${id}), see @[Bo B](user:${id}).`

  it('shows tokens as @Name in the editor and stores them back', () => {
    const state = parseMentionText(stored)
    expect(state.text).toBe('Hi @Ann, see @Bo B.')
    expect(state.mentions.map(m => state.text.slice(m.start, m.end))).toEqual(['@Ann', '@Bo B'])
    expect(serializeMentionText(state)).toBe(stored)
    expect(parseMentionText('plain')).toEqual({ text: 'plain', mentions: [] })
  })

  it('keeps mentions around edits and drops ones edited inside', () => {
    const state = parseMentionText(stored)
    expect(serializeMentionText(replaceMentionText(state, 0, 2, 'Hello'))).toBe(stored.replace('Hi', 'Hello'))
    // Typing right at a mention's edges leaves it whole.
    expect(serializeMentionText(replaceMentionText(state, 3, 3, '+'))).toBe(stored.replace('Hi @', 'Hi +@'))
    expect(serializeMentionText(replaceMentionText(state, 7, 7, '!'))).toBe(stored.replace('), see', ')!, see'))
    // Typing inside one makes it plain text.
    expect(serializeMentionText(replaceMentionText(state, 5, 5, 'x'))).toBe(`Hi @Axnn, see @[Bo B](user:${id}).`)
  })

  it('finds the edit from the text before and after', () => {
    const state = parseMentionText(stored)
    // `@` typed before `@Ann`: without the caret it would look like an edit inside the mention.
    expect(serializeMentionText(mentionTextAfterEdit(state, 'Hi @@Ann, see @Bo B.', 3))).toBe(stored.replace('Hi @', 'Hi @@'))
    expect(serializeMentionText(mentionTextAfterEdit(state, 'Hi , see @Bo B.'))).toBe(`Hi , see @[Bo B](user:${id}).`)
    expect(serializeMentionText(mentionTextAfterEdit(state, 'Hi @Ann, see @Bo B. More'))).toBe(`${stored} More`)
  })

  it('treats mentions as one unit for the caret and deleting', () => {
    const { mentions } = parseMentionText(stored)
    expect(mentionAround(mentions, 5)?.name).toBe('Ann')
    expect(mentionAround(mentions, 3)).toBeUndefined()
    expect(mentionAround(mentions, 7)).toBeUndefined()
    expect(widenToMentions(mentions, 6, 7)).toEqual([3, 7])
    expect(widenToMentions(mentions, 7, 8)).toEqual([7, 8])
    expect(widenToMentions(mentions, 0, 14)).toEqual([0, 18])
  })
})
