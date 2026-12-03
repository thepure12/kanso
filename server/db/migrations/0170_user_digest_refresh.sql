-- Updating a digest by hand (/digests "Update now"): the sections of
-- app.claim_user_digests move into app.digest_sections, shared by the
-- scheduled claim and app.my_digest_now, which builds the caller's own
-- digest as it would be right now without touching its schedule.
CREATE FUNCTION app.digest_sections(uid uuid, prev timestamptz, include_notifications boolean, include_due boolean, send_email boolean)
RETURNS TABLE(items jsonb, due jsonb)
LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT i.items, dd.due
  FROM public.users u
  CROSS JOIN LATERAL (
    SELECT coalesce(jsonb_agg(x ORDER BY x ->> 'createdAt' DESC), '[]') AS items FROM (
      SELECT jsonb_build_object(
        'boardId', n.board_id, 'boardName', b.name, 'cardId', n.card_id, 'cardTitle', k.title,
        'actorName', au.name, 'kind', a.kind, 'data', a.data, 'createdAt', a.created_at) AS x
      FROM public.notifications n
      JOIN public.card_activity a ON a.id = n.activity_id
      JOIN public.cards k ON k.id = n.card_id AND k.deleted_at IS NULL
      JOIN public.boards b ON b.id = n.board_id
      LEFT JOIN public.users au ON au.id = a.actor_id
      LEFT JOIN public.board_notification_settings s ON s.board_id = n.board_id AND s.user_id = u.id
      WHERE include_notifications
        AND n.user_id = u.id AND n.read_at IS NULL
        AND n.created_at > coalesce(prev, '-infinity')
        AND b.archived_at IS NULL
        AND app.is_member(n.board_id, u.id)
        AND app.user_access(k.board_id, u.id, k.column_id, k.id) <> 'none'
        AND app.notify_on(app.merge_notification_prefs(u.notification_prefs, s.prefs), app.notification_event(a.kind::text, a.data, u.id), CASE WHEN send_email THEN 'email' ELSE 'inbox' END)
      ORDER BY n.created_at DESC LIMIT 50
    ) s
  ) i
  CROSS JOIN LATERAL (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'boardId', x.board_id, 'boardName', x.board_name, 'cardId', x.card_id, 'cardTitle', x.title, 'dueDate', x.due_date)
      ORDER BY x.due_date), '[]') AS due
    FROM (
      SELECT k.board_id, b.name AS board_name, k.id AS card_id, k.title, k.due_date
      FROM public.card_assignees ca
      JOIN public.cards k ON k.id = ca.card_id
      JOIN public.boards b ON b.id = k.board_id
      WHERE include_due
        AND ca.user_id = u.id AND k.archived_at IS NULL AND k.deleted_at IS NULL AND NOT k.is_template AND b.archived_at IS NULL
        AND k.due_date <= current_date + 1
        AND app.is_member(k.board_id, u.id)
        AND app.user_access(k.board_id, u.id, k.column_id, k.id) <> 'none'
      UNION ALL
      SELECT k.board_id, b.name, k.id, k.title || ' › ' || ci.text, ci.due_date
      FROM public.checklist_items ci
      JOIN public.cards k ON k.id = ci.card_id
      JOIN public.boards b ON b.id = k.board_id
      WHERE include_due
        AND ci.assignee_id = u.id AND NOT ci.done
        AND k.archived_at IS NULL AND k.deleted_at IS NULL AND NOT k.is_template AND b.archived_at IS NULL
        AND ci.due_date <= current_date + 1
        AND app.is_member(k.board_id, u.id)
        AND app.user_access(k.board_id, u.id, k.column_id, k.id) <> 'none'
    ) x
  ) dd
  WHERE u.id = uid
$$;
--> statement-breakpoint
-- Only for the two functions below (they run as the owner).
REVOKE ALL ON FUNCTION app.digest_sections(uuid, timestamptz, boolean, boolean, boolean) FROM PUBLIC;
--> statement-breakpoint

-- As in 0169, with the sections from app.digest_sections.
CREATE OR REPLACE FUNCTION app.claim_user_digests(only_user uuid DEFAULT NULL)
RETURNS TABLE(digest_id uuid, user_id uuid, email text, name text, locale text, digest_name text, time_zone text, send_email boolean, include_notifications boolean, include_due boolean, cards jsonb, items jsonb, due jsonb)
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
    RETURNING d.id, d.user_id, d.name, d.time_zone, d.cards, d.include_notifications, d.include_due, d.send_email, p.prev
  )
  SELECT c.id, u.id, u.email::text, u.name, u.locale, c.name, c.time_zone, c.send_email, c.include_notifications, c.include_due, c.cards, s.items, s.due
  FROM claimed c
  JOIN public.users u ON u.id = c.user_id
  CROSS JOIN LATERAL app.digest_sections(u.id, c.prev, c.include_notifications, c.include_due, c.send_email) s
$$;
--> statement-breakpoint

-- The caller's own digest as it would run now: the same sections as the
-- scheduled run (notifications since its last scheduled run, so that run
-- still brings them), but neither its next run nor last_sent_at move.
-- Another user's or an unknown digest: P0002. The app records the result
-- with app.record_user_digest_run and never mails it.
CREATE FUNCTION app.my_digest_now(digest uuid)
RETURNS TABLE(digest_id uuid, user_id uuid, email text, name text, locale text, digest_name text, time_zone text, send_email boolean, include_notifications boolean, include_due boolean, cards jsonb, items jsonb, due jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  SELECT d.id, u.id, u.email::text, u.name, u.locale, d.name, d.time_zone, d.send_email, d.include_notifications, d.include_due, d.cards, s.items, s.due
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
