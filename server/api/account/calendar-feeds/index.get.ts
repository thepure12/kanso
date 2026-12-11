import type { CalendarFeed } from '#shared/types/account'

/** The signed-in user's calendar feeds (calendar_feeds_select: own rows only). */
export default defineUserHandler(async (_event, tx): Promise<CalendarFeed[]> => loadCalendarFeeds(tx))
