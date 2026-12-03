import { sql } from 'drizzle-orm'
import type { DigestRunContent } from '#shared/digests'
import { type DigestRow, digestActivityMail } from '../../utils/digests'
import { actorLabel, describeNotification } from '../../../app/utils/activityText'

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
        content = await digestRunContent(r)
        const items = content.items ?? []
        const due = content.due ?? []
        const cards = content.cards ?? []
        const activity = content.activity ?? { entries: [], more: 0 }
        if (r.send_email && (items.length || due.length || cards.length || activity.entries.length)) {
          const i18n = serverI18n(r.locale)
          await sendDigestEmail(i18n, r.email, r.name, {
            digestName: r.digest_name,
            items: items.map(i => ({ ...i, text: `${actorLabel(i.actorName, i, i18n)} ${describeNotification(i, i18n, r.user_id)}` })),
            due,
            cards: cards.map(c => ({ ...c, detail: digestCardDetail(c, i18n) })),
            activity: digestActivityMail(activity, i18n),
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
