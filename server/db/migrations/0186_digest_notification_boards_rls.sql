-- Unread notifications in a digest only from some boards
-- (user_digests.notification_board_ids, 0185; null = every board). The user
-- changes it like the other settings. app.digest_sections gains a sixth
-- argument; the five-argument form stays (every board) for other branches on
-- the shared dev database. The claim and app.my_digest_now pass the column.
GRANT UPDATE (notification_board_ids) ON user_digests TO kanban_app;
--> statement-breakpoint

-- As in 0179, plus the board filter on the notifications.
CREATE OR REPLACE FUNCTION app.digest_sections(uid uuid, prev timestamptz, include_notifications boolean, include_due boolean, send_email boolean, notification_board_ids uuid[])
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
        AND (notification_board_ids IS NULL OR n.board_id = ANY (notification_board_ids))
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
        AND ca.user_id = u.id AND k.archived_at IS NULL AND k.completed_at IS NULL AND k.deleted_at IS NULL AND NOT k.is_template AND b.archived_at IS NULL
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
        AND k.archived_at IS NULL AND k.completed_at IS NULL AND k.deleted_at IS NULL AND NOT k.is_template AND b.archived_at IS NULL
        AND ci.due_date <= current_date + 1
        AND app.is_member(k.board_id, u.id)
        AND app.user_access(k.board_id, u.id, k.column_id, k.id) <> 'none'
    ) x
  ) dd
  WHERE u.id = uid
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.digest_sections(uuid, timestamptz, boolean, boolean, boolean, uuid[]) FROM PUBLIC;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.digest_sections(uid uuid, prev timestamptz, include_notifications boolean, include_due boolean, send_email boolean)
RETURNS TABLE(items jsonb, due jsonb)
LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT * FROM app.digest_sections(uid, prev, include_notifications, include_due, send_email, NULL::uuid[])
$$;
--> statement-breakpoint

-- As in 0174, passing notification_board_ids.
CREATE OR REPLACE FUNCTION app.claim_user_digests(only_user uuid DEFAULT NULL)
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
    RETURNING d.id, d.user_id, d.name, d.time_zone, d.cards, d.activity, d.include_notifications, d.include_due, d.send_email, d.notification_board_ids, p.prev
  )
  SELECT c.id, u.id, u.email::text, u.name, u.locale, c.name, c.time_zone, c.send_email, c.include_notifications, c.include_due, c.cards, c.activity, c.prev, s.items, s.due
  FROM claimed c
  JOIN public.users u ON u.id = c.user_id
  CROSS JOIN LATERAL app.digest_sections(u.id, c.prev, c.include_notifications, c.include_due, c.send_email, c.notification_board_ids) s
$$;
--> statement-breakpoint

-- As in 0174, passing notification_board_ids.
CREATE OR REPLACE FUNCTION app.my_digest_now(digest uuid)
RETURNS TABLE(digest_id uuid, user_id uuid, email text, name text, locale text, digest_name text, time_zone text, send_email boolean, include_notifications boolean, include_due boolean, cards jsonb, activity jsonb, since timestamptz, items jsonb, due jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  SELECT d.id, u.id, u.email::text, u.name, u.locale, d.name, d.time_zone, d.send_email, d.include_notifications, d.include_due, d.cards, d.activity, d.last_sent_at, s.items, s.due
  FROM public.user_digests d
  JOIN public.users u ON u.id = d.user_id
  CROSS JOIN LATERAL app.digest_sections(u.id, d.last_sent_at, d.include_notifications, d.include_due, d.send_email, d.notification_board_ids) s
  WHERE d.id = digest AND d.user_id = app.current_user_id();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'digest not found' USING ERRCODE = 'P0002';
  END IF;
END
$$;
