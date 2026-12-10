import { describe, expect, it } from 'vitest'
import { hideCompletedColumnsKey, hideCompletedKey, hidesCompleted } from '../../app/utils/hideCompleted'

describe('hidesCompleted', () => {
  const done = { completedAt: '2026-12-10T10:00:00Z', columnId: 'c1' }
  const open = { completedAt: null, columnId: 'c1' }

  it('hides completed cards for the whole board', () => {
    expect(hidesCompleted(done, true, new Set())).toBe(true)
    expect(hidesCompleted(open, true, new Set())).toBe(false)
  })

  it('hides completed cards only in the chosen columns', () => {
    expect(hidesCompleted(done, false, new Set(['c1']))).toBe(true)
    expect(hidesCompleted(done, false, new Set(['c2']))).toBe(false)
    expect(hidesCompleted(open, false, new Set(['c1']))).toBe(false)
  })

  it('shows everything while nothing is set', () => {
    expect(hidesCompleted(done, false, new Set())).toBe(false)
  })

  it('keys the settings per board', () => {
    expect(hideCompletedKey('b1')).toBe('kanban:hide-completed:b1')
    expect(hideCompletedColumnsKey('b1')).toBe('kanban:hide-completed-columns:b1')
  })
})
