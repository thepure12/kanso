import { sql } from 'drizzle-orm'

/**
 * A calendar feed (GET /ical/<token>.ics): the feed owner's dated cards as
 * text/calendar for Google Calendar, Outlook, Apple Calendar and the like.
 * The secret token in the URL is the only credential (calendar apps send no
 * cookies or headers); app.resolve_calendar_feed finds its feed by sha256.
 * The cards are then read as the owner under RLS: My work (assigned,
 * watching, own checklist items) or every dated card of the feed's board.
 * Not a token route: an API token never opens a feed and a feed token
 * nothing else.
 */
export default defineEventHandler(async (event) => {
  const file = getRouterParam(event, 'file') ?? ''
  const token = file.endsWith('.ics') ? file.slice(0, -4) : file
  const rows = /^kc_[\w-]{43}$/.test(token)
    ? await useAuthDb().execute<{ feed_id: string, user_id: string, board_id: string | null, name: string, locale: string | null }>(
        sql`select * from app.resolve_calendar_feed(${hashApiToken(token)})`)
    : []
  const feed = rows[0]
  if (!feed) {
    await rateLimit(`calendar:${getRequestIP(event, { xForwardedFor: true }) ?? ''}`, 20)
    throw createError({ statusCode: 404, statusMessage: 'Unknown calendar feed' })
  }
  const query = feed.board_id
    ? myWorkQuerySchema.parse({ people: 'anyone', board: feed.board_id })
    : myWorkQuerySchema.parse({})
  const { cards } = await asUserInBackground(feed.user_id, tx => loadMyWork(tx, feed.user_id, query, { dated: true }))
  const body = buildCalendar(feed.name, cardEvents(cards, requestSiteUrl(event), serverI18n(feed.locale)))
  setResponseHeaders(event, {
    'content-type': 'text/calendar; charset=utf-8',
    'content-disposition': 'inline; filename="kanso.ics"',
    'cache-control': 'private, no-cache',
    'x-content-type-options': 'nosniff',
    'x-robots-tag': 'noindex',
    'referrer-policy': 'no-referrer',
  })
  return body
})
