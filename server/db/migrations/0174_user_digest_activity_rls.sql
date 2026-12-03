-- Board activity in digests (user_digests.activity, 0173): which boards and
-- activity kinds a digest lists (empty = all). The user changes it like the
-- other settings. The claim and app.my_digest_now return it with `since`
-- (the previous run, null before the first), and the app reads the entries
-- as the user under RLS through app.my_board_activity.
GRANT UPDATE (activity) ON user_digests TO kanban_app;
--> statement-breakpoint

-- What happened on the caller's boards since `since`: card activity they can
-- read (plain SELECTs under RLS, so trashed cards, limited columns/cards and
-- other people's reminders stay hidden), without their own actions (but with
-- automations and rules), on unarchived boards, optionally limited to
-- `board_ids` and `kinds` (empty or null = all). The newest `max_entries`
-- as `entries` (oldest first) and how many there were in all as `total`.
CREATE FUNCTION app.my_board_activity(since timestamptz, board_ids uuid[], kinds text[], max_entries int)
RETURNS TABLE(entries jsonb, total int)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public
AS $$
  WITH matched AS (
    SELECT a.id, a.board_id, b.name AS board_name, a.card_id, k.title, au.name AS actor_name, a.kind, a.data, a.created_at,
      count(*) OVER () AS total
    FROM public.card_activity a
    JOIN public.cards k ON k.id = a.card_id
    JOIN public.boards b ON b.id = a.board_id
    LEFT JOIN public.users au ON au.id = a.actor_id
    WHERE a.created_at > since
      AND b.archived_at IS NULL
      AND a.actor_id IS DISTINCT FROM app.current_user_id()
      AND (coalesce(cardinality(board_ids), 0) = 0 OR a.board_id = ANY (board_ids))
      AND (coalesce(cardinality(kinds), 0) = 0 OR a.kind::text = ANY (kinds))
      AND NOT (a.kind::text = 'reminder' AND a.data ? 'user_id')
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT greatest(max_entries, 0)
  )
  SELECT
    coalesce(jsonb_agg(jsonb_build_object(
      'boardId', m.board_id, 'boardName', m.board_name, 'cardId', m.card_id, 'cardTitle', m.title,
      'actorName', m.actor_name, 'kind', m.kind, 'data', m.data, 'createdAt', m.created_at) ORDER BY m.created_at, m.id), '[]'),
    coalesce(max(m.total), 0)::int
  FROM matched m
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.my_board_activity(timestamptz, uuid[], text[], int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.my_board_activity(timestamptz, uuid[], text[], int) TO kanban_app;
--> statement-breakpoint

-- As in 0170, also returning `activity` and `since` (last_sent_at before this run).
DROP FUNCTION app.claim_user_digests(uuid);
--> statement-breakpoint
CREATE FUNCTION app.claim_user_digests(only_user uuid DEFAULT NULL)
RETURNS TABLE(digest_id uuid, user_id uuid, email text, name text, locale text, digest_name text, time_zone text, send_email boolean, include_notifications boolean, include_due boolean, cards jsonb, activity jsonb, since timestamptz, items jsonb, due jsonb)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  WITH pending AS (
    SELECT d.id, d.last_sent_at AS prev FROM public.user_digests d
    JOIN public.users u ON u.id = d.user_id
    WHERE d.active AND d.next_run_at <= now()
      AND u.email_verified_at IS NOT NULL AND NOT u.is_bot
      AND (only_user IS NULL OR d.user_id = only_user)
    FOR UPDATE OF d SKIP LOCKED
  ), claimed AS (
    UPDATE public.user_digests d SET last_sent_at = now(),
      next_run_at = app.digest_next_run(d.send_time, d.time_zone, d.weekdays, now())
    FROM pending p WHERE d.id = p.id
    RETURNING d.id, d.user_id, d.name, d.time_zone, d.cards, d.activity, d.include_notifications, d.include_due, d.send_email, p.prev
  )
  SELECT c.id, u.id, u.email::text, u.name, u.locale, c.name, c.time_zone, c.send_email, c.include_notifications, c.include_due, c.cards, c.activity, c.prev, s.items, s.due
  FROM claimed c
  JOIN public.users u ON u.id = c.user_id
  CROSS JOIN LATERAL app.digest_sections(u.id, c.prev, c.include_notifications, c.include_due, c.send_email) s
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.claim_user_digests(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.claim_user_digests(uuid) TO kanban_auth;
--> statement-breakpoint

-- As in 0170, also returning `activity` and `since`.
DROP FUNCTION app.my_digest_now(uuid);
--> statement-breakpoint
CREATE FUNCTION app.my_digest_now(digest uuid)
RETURNS TABLE(digest_id uuid, user_id uuid, email text, name text, locale text, digest_name text, time_zone text, send_email boolean, include_notifications boolean, include_due boolean, cards jsonb, activity jsonb, since timestamptz, items jsonb, due jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  SELECT d.id, u.id, u.email::text, u.name, u.locale, d.name, d.time_zone, d.send_email, d.include_notifications, d.include_due, d.cards, d.activity, d.last_sent_at, s.items, s.due
  FROM public.user_digests d
  JOIN public.users u ON u.id = d.user_id
  CROSS JOIN LATERAL app.digest_sections(u.id, d.last_sent_at, d.include_notifications, d.include_due, d.send_email) s
  WHERE d.id = digest AND d.user_id = app.current_user_id();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'digest not found' USING ERRCODE = 'P0002';
  END IF;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.my_digest_now(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.my_digest_now(uuid) TO kanban_app;
