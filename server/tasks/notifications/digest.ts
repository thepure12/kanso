import { sql } from 'drizzle-orm'
import type { Activity } from '#shared/types/board'
import type { MyWorkCard } from '#shared/types/myWork'
import { DIGEST_CARDS_MAX, todayIn } from '#shared/digests'
import { myWorkQuery, type MyWorkPanelConfig } from '#shared/myWork'
import type { I18nContext } from '#shared/i18n'
import { actorLabel, describeNotification } from '../../../app/utils/activityText'
import { filterPanelCards, myWorkDueDate } from '../../../app/utils/myWork'
import { formatDate } from '../../../app/utils/format'

type DigestRow = {
  digest_id: string
  user_id: string
  email: string
  name: string
  locale: string | null
  digest_name: string
  time_zone: string
  cards: MyWorkPanelConfig | null
  items: { boardId: string, boardName: string, cardId: string, cardTitle: string, actorName: string | null, kind: Activity['kind'], data: Activity['data'] }[]
  due: { boardId: string, boardName: string, cardId: string, cardTitle: string, dueDate: string }[]
}

/** One line under a listed card: column, due date, priority. */
function cardDetail(c: MyWorkCard, i18n: I18nContext): string {
  const due = myWorkDueDate(c)
  return [
    c.columnTitle,
    due ? i18n.t('mail.digest.due', { date: formatDate(due, i18n.locale) }) : null,
    c.priority ? i18n.t(`priority.${c.priority}`) : null,
  ].filter(Boolean).join(' · ')
}

/**
 * The card list of a digest: its My work query run as the user under RLS
 * (loadMyWork), then the due buckets and done cards in the digest's time zone.
 */
async function digestCards(r: DigestRow, i18n: I18nContext) {
  if (!r.cards) return []
  const config = r.cards
  const q = myWorkQuerySchema.parse(myWorkQuery(config))
  const { cards } = await asUserInBackground(r.user_id, tx => loadMyWork(tx, r.user_id, q))
  return filterPanelCards(cards, config, todayIn(r.time_zone)).slice(0, DIGEST_CARDS_MAX).map(c => ({
    boardId: c.boardId, boardName: c.boardName, cardId: c.id, cardTitle: c.title, detail: cardDetail(c, i18n),
  }))
}

/**
 * Email digests (user_digests), checked every 15 minutes (nuxt.config.ts).
 * app.claim_user_digests moves each due digest to its next send time and
 * returns what to tell, so running it again, or on several instances, sends
 * nothing twice. A digest with nothing to report sends no mail.
 */
export default defineTask({
  meta: { name: 'notifications:digest', description: 'Email the scheduled digests that are due' },
  async run() {
    const rows = await useAuthDb().execute<DigestRow>(sql`select * from app.claim_user_digests()`)
    let sent = 0
    let failed = 0
    for (const r of rows) {
      try {
        const i18n = serverI18n(r.locale)
        const cards = await digestCards(r, i18n)
        if (!cards.length && !r.items.length && !r.due.length) continue
        await sendDigestEmail(i18n, r.email, r.name, {
          digestName: r.digest_name,
          items: r.items.map(i => ({ ...i, text: `${actorLabel(i.actorName, i, i18n)} ${describeNotification(i, i18n, r.user_id)}` })),
          due: r.due,
          cards,
        })
        sent++
      }
      catch (err) {
        failed++
        console.error(`[digest] Could not mail ${r.email}:`, err)
      }
    }
    return { result: { sent, failed } }
  },
})
