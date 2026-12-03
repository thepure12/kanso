import { sql } from 'drizzle-orm'
import type { MyWorkCard } from '#shared/types/myWork'
import { DIGEST_CARDS_MAX, type DigestRunContent, todayIn } from '#shared/digests'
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
  send_email: boolean
  include_notifications: boolean
  include_due: boolean
  cards: MyWorkPanelConfig | null
  items: NonNullable<DigestRunContent['items']>
  due: { boardId: string, boardName: string, cardId: string, cardTitle: string, dueDate: string }[]
}

type RunCard = NonNullable<DigestRunContent['cards']>[number]

/** One line under a listed card: column, due date, priority. */
function cardDetail(c: RunCard, i18n: I18nContext): string {
  return [
    c.columnTitle,
    c.dueDate ? i18n.t('mail.digest.due', { date: formatDate(c.dueDate, i18n.locale) }) : null,
    c.priority ? i18n.t(`priority.${c.priority}`) : null,
  ].filter(Boolean).join(' · ')
}

/**
 * The card list of a digest: its My work query run as the user under RLS
 * (loadMyWork), then the due buckets and done cards in the digest's time zone.
 */
async function digestCards(r: DigestRow): Promise<RunCard[] | null> {
  if (!r.cards) return null
  const config = r.cards
  const q = myWorkQuerySchema.parse(myWorkQuery(config))
  const { cards } = await asUserInBackground(r.user_id, tx => loadMyWork(tx, r.user_id, q))
  return filterPanelCards(cards, config, todayIn(r.time_zone)).slice(0, DIGEST_CARDS_MAX).map((c: MyWorkCard) => ({
    boardId: c.boardId, boardName: c.boardName, cardId: c.id, cardTitle: c.title,
    columnTitle: c.columnTitle, dueDate: myWorkDueDate(c), priority: c.priority,
  }))
}

/**
 * Digests (user_digests), checked every 15 minutes (nuxt.config.ts).
 * app.claim_user_digests moves each due digest to its next send time and
 * returns what to tell, so running it again, or on several instances, sends
 * nothing twice. Every run is recorded for the app (/digests,
 * app.record_user_digest_run), even an empty one; the mail goes out only
 * when the digest sends email and has something to report.
 */
export default defineTask({
  meta: { name: 'notifications:digest', description: 'Run the scheduled digests that are due: record them and mail them' },
  async run() {
    const db = useAuthDb()
    const rows = await db.execute<DigestRow>(sql`select * from app.claim_user_digests()`)
    let sent = 0
    let recorded = 0
    let failed = 0
    for (const r of rows) {
      let content: DigestRunContent | null = null
      let emailed = false
      try {
        content = {
          items: r.include_notifications ? r.items : null,
          due: r.include_due ? r.due : null,
          cards: await digestCards(r),
        }
        const items = content.items ?? []
        const due = content.due ?? []
        const cards = content.cards ?? []
        if (r.send_email && (items.length || due.length || cards.length)) {
          const i18n = serverI18n(r.locale)
          await sendDigestEmail(i18n, r.email, r.name, {
            digestName: r.digest_name,
            items: items.map(i => ({ ...i, text: `${actorLabel(i.actorName, i, i18n)} ${describeNotification(i, i18n, r.user_id)}` })),
            due,
            cards: cards.map(c => ({ ...c, detail: cardDetail(c, i18n) })),
          })
          emailed = true
          sent++
        }
      }
      catch (err) {
        failed++
        console.error(`[digest] Could not run digest ${r.digest_id} for ${r.email}:`, err)
      }
      if (!content) continue
      try {
        await db.execute(sql`select app.record_user_digest_run(${r.digest_id}, ${emailed}, ${JSON.stringify(content)}::jsonb)`)
        recorded++
      }
      catch (err) {
        console.error(`[digest] Could not record digest ${r.digest_id}:`, err)
      }
    }
    return { result: { sent, recorded, failed } }
  },
})
