import { describe, expect, it } from 'vitest'
import { channelOn, hasOverrides, mergeNotificationPrefs, notificationEvent, notificationPrefsSchema, withChannel, withOverride } from '../../shared/notificationSettings'

describe('notificationEvent', () => {
  it('turns a comment mentioning the user into a mention', () => {
    expect(notificationEvent('commented', { mentions: ['u1'] }, 'u1')).toBe('mentioned')
    expect(notificationEvent('commented', { mentions: ['u2'] }, 'u1')).toBe('commented')
    expect(notificationEvent('mentioned', {}, 'u1')).toBe('mentioned')
    expect(notificationEvent('moved', null, 'u1')).toBe('moved')
    expect(notificationEvent('renamed', null, 'u1')).toBeNull()
  })
})

describe('channelOn', () => {
  it('defaults to on, and push/email need the inbox', () => {
    expect(channelOn({}, 'moved', 'push')).toBe(true)
    expect(channelOn({ moved: { push: false } }, 'moved', 'push')).toBe(false)
    expect(channelOn({ moved: { inbox: false, email: true } }, 'moved', 'email')).toBe(false)
    expect(channelOn({ moved: { inbox: false } }, 'moved', 'inbox')).toBe(false)
  })
})

describe('withChannel', () => {
  it('stores only what is off', () => {
    const off = withChannel({}, 'due', 'email', false)
    expect(off).toEqual({ due: { email: false } })
    expect(withChannel(off, 'due', 'email', true)).toEqual({})
    expect(withChannel(off, 'due', 'push', false)).toEqual({ due: { email: false, push: false } })
  })
})

describe('notificationPrefsSchema', () => {
  it('rejects unknown events and channels', () => {
    expect(notificationPrefsSchema.safeParse({ moved: { push: false } }).success).toBe(true)
    expect(notificationPrefsSchema.safeParse({ nope: {} }).success).toBe(false)
    expect(notificationPrefsSchema.safeParse({ moved: { sms: false } }).success).toBe(false)
  })
})

describe('board overrides', () => {
  it('mergeNotificationPrefs lays board cells over the account', () => {
    const account = { moved: { push: false }, commented: { inbox: false } }
    const merged = mergeNotificationPrefs(account, { moved: { email: false }, commented: { inbox: true } })
    expect(merged).toEqual({ moved: { push: false, email: false }, commented: { inbox: true } })
    expect(mergeNotificationPrefs(account, null)).toEqual(account)
  })

  it('withOverride stores only cells that differ from the account', () => {
    const account = { moved: { push: false } }
    expect(withOverride({}, account, 'moved', 'push', false)).toEqual({})
    expect(withOverride({}, account, 'moved', 'push', true)).toEqual({ moved: { push: true } })
    expect(withOverride({}, account, 'due', 'email', false)).toEqual({ due: { email: false } })
    expect(withOverride({ moved: { push: true, inbox: false } }, account, 'moved', 'push', null)).toEqual({ moved: { inbox: false } })
    expect(withOverride({ moved: { push: true } }, account, 'moved', 'push', false)).toEqual({})
  })

  it('hasOverrides', () => {
    expect(hasOverrides({})).toBe(false)
    expect(hasOverrides(null)).toBe(false)
    expect(hasOverrides({ moved: {} })).toBe(false)
    expect(hasOverrides({ moved: { push: true } })).toBe(true)
  })
})
