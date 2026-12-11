-- Calendar (iCal) feeds: a person's secret URLs serving their dated cards as
-- text/calendar (server/routes/ical/[file].get.ts). Personal rows: people
-- list, create and delete (revoke) their own, never anyone else's. The token
-- is kept as its sha256 only and kanban_app cannot read it back.
-- (INSERT is table-wide: drizzle names every column, DEFAULT included.)
GRANT SELECT (id, user_id, name, board_id, prefix, created_at, last_used_at) ON calendar_feeds TO kanban_app;
--> statement-breakpoint
GRANT INSERT, DELETE ON calendar_feeds TO kanban_app;
--> statement-breakpoint
ALTER TABLE calendar_feeds ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY calendar_feeds_select ON calendar_feeds FOR SELECT TO kanban_app
  USING (user_id = app.current_user_id());
--> statement-breakpoint
-- A board feed only for a board the caller can see (also a board-limited
-- context's boards only). Bots read through tokens, never calendars.
CREATE POLICY calendar_feeds_insert ON calendar_feeds FOR INSERT TO kanban_app
  WITH CHECK (
    user_id = app.current_user_id() AND last_used_at IS NULL AND NOT app.current_user_is_bot()
    AND (board_id IS NULL OR board_id IN (SELECT app.readable_board_ids()))
  );
--> statement-breakpoint
CREATE POLICY calendar_feeds_delete ON calendar_feeds FOR DELETE TO kanban_app
  USING (user_id = app.current_user_id());
--> statement-breakpoint

-- Feed requests (kanban_auth, nobody signed in): the feed with this sha256,
-- its owner and the owner's locale. Bots' rows (none can be made) resolve to
-- nothing. last_used_at moves at most every 5 minutes. The cards themselves
-- are then read as the owner under RLS, so a board they lost drops out.
CREATE FUNCTION app.resolve_calendar_feed(hash text)
RETURNS TABLE (feed_id uuid, user_id uuid, board_id uuid, name text, locale text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  f record;
BEGIN
  SELECT k.id, k.user_id, k.board_id, k.name, k.last_used_at, u.locale INTO f
  FROM public.calendar_feeds k
  JOIN public.users u ON u.id = k.user_id
  WHERE k.token_hash = hash AND NOT u.is_bot;
  IF NOT FOUND THEN RETURN; END IF;
  IF f.last_used_at IS NULL OR f.last_used_at < now() - interval '5 minutes' THEN
    UPDATE public.calendar_feeds SET last_used_at = now() WHERE id = f.id;
  END IF;
  RETURN QUERY SELECT f.id, f.user_id, f.board_id, f.name, f.locale;
END
$$;
--> statement-breakpoint

-- A password reset (the account recovery path) drops every feed, as it
-- revokes API tokens (POST /api/auth/reset-password, kanban_auth).
CREATE FUNCTION app.delete_calendar_feeds(u uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$ DELETE FROM public.calendar_feeds WHERE user_id = u $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.resolve_calendar_feed(text), app.delete_calendar_feeds(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.resolve_calendar_feed(text), app.delete_calendar_feeds(uuid) TO kanban_auth;
