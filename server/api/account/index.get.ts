import { and, eq } from 'drizzle-orm'
import { isLocale } from '#shared/i18n'
import { isUiStyle } from '#shared/uiStyle'
import type { Account } from '#shared/types/account'

/**
 * The signed-in user's account settings. Read through kanban_auth, because
 * kanban_app cannot see password hashes or linked OAuth accounts.
 */
export default defineEventHandler(async (event): Promise<Account> => {
  const userId = await requireLiveSession(event)
  const db = useAuthDb()
  const d = schema.userDigests
  const [[user], providers, twoFactor, codesLeft, [digest]] = await Promise.all([
    db.select().from(schema.users).where(eq(schema.users.id, userId)),
    db.select({ provider: schema.oauthAccounts.provider }).from(schema.oauthAccounts).where(eq(schema.oauthAccounts.userId, userId)),
    twoFactorEnabled(userId),
    recoveryCodesLeft(userId),
    db.select({ id: d.id }).from(d).where(and(eq(d.userId, userId), eq(d.active, true), eq(d.sendEmail, true), eq(d.includeNotifications, true))).limit(1),
  ])
  if (!user) {
    await clearUserSession(event)
    throw createError({ statusCode: 401, statusMessage: 'This account no longer exists' })
  }
  return {
    name: user.name,
    email: user.email,
    avatarUrl: user.avatarUrl,
    hasPassword: !!user.passwordHash,
    providers: providers.map(p => p.provider).sort(),
    digestEnabled: !!digest,
    notificationPrefs: user.notificationPrefs,
    notifyWatching: user.notifyWatching,
    locale: isLocale(user.locale) ? user.locale : null,
    uiStyle: isUiStyle(user.uiStyle) ? user.uiStyle : null,
    twoFactorEnabled: twoFactor,
    recoveryCodesLeft: twoFactor ? codesLeft : 0,
  }
})
