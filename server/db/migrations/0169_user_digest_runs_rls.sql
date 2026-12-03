-- Digests in the app (/digests): each scheduled run of a digest is kept in
-- user_digest_runs, so the page shows what the digest held at its last run
-- (and earlier ones); it changes only at the digest's times, like the mail.
-- user_digests.send_email off makes a digest "in the app only": it is still
-- claimed and recorded on schedule, but never mailed.
GRANT UPDATE (send_email) ON user_digests TO kanban_app;
--> statement-breakpoint
-- Personal: users read and delete their own runs; only
-- app.record_user_digest_run writes them.
GRANT SELECT, DELETE ON user_digest_runs TO kanban_app;
--> statement-breakpoint
ALTER TABLE user_digest_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY user_digest_runs_select ON user_digest_runs FOR SELECT TO kanban_app
  USING (user_id = app.current_user_id());
--> statement-breakpoint
CREATE POLICY user_digest_runs_delete ON user_digest_runs FOR DELETE TO kanban_app
  USING (user_id = app.current_user_id());
--> statement-breakpoint

-- Records one run of a digest (called by the digest task after
-- app.claim_user_digests) and keeps the newest 30 per digest. Returns the
-- run's id, or null when the digest is gone.
CREATE OR REPLACE FUNCTION app.record_user_digest_run(digest uuid, emailed boolean, content jsonb)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  run_id uuid;
BEGIN
  INSERT INTO public.user_digest_runs (digest_id, user_id, emailed, content)
  SELECT d.id, d.user_id, emailed, content FROM public.user_digests d WHERE d.id = digest
  RETURNING id INTO run_id;
  DELETE FROM public.user_digest_runs r
  WHERE r.digest_id = digest AND r.id NOT IN (
    SELECT k.id FROM public.user_digest_runs k WHERE k.digest_id = digest ORDER BY k.created_at DESC, k.id DESC LIMIT 30
  );
  RETURN run_id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.record_user_digest_run(uuid, boolean, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.record_user_digest_run(uuid, boolean, jsonb) TO kanban_auth;
--> statement-breakpoint

-- As in 0167, plus send_email and the sections asked for. Notifications of a
-- digest shown in the app only follow the inbox channel instead of email.
DROP FUNCTION app.claim_user_digests(uuid);
--> statement-breakpoint
CREATE FUNCTION app.claim_user_digests(only_user uuid DEFAULT NULL)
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
  SELECT c.id, u.id, u.email::text, u.name, u.locale, c.name, c.time_zone, c.send_email, c.include_notifications, c.include_due, c.cards, i.items, dd.due
  FROM claimed c
  JOIN public.users u ON u.id = c.user_id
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
      WHERE c.include_notifications
        AND n.user_id = u.id AND n.read_at IS NULL
        AND n.created_at > coalesce(c.prev, '-infinity')
        AND b.archived_at IS NULL
        AND app.is_member(n.board_id, u.id)
        AND app.user_access(k.board_id, u.id, k.column_id, k.id) <> 'none'
        AND app.notify_on(app.merge_notification_prefs(u.notification_prefs, s.prefs), app.notification_event(a.kind::text, a.data, u.id), CASE WHEN c.send_email THEN 'email' ELSE 'inbox' END)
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
      WHERE c.include_due
        AND ca.user_id = u.id AND k.archived_at IS NULL AND k.deleted_at IS NULL AND NOT k.is_template AND b.archived_at IS NULL
        AND k.due_date <= current_date + 1
        AND app.is_member(k.board_id, u.id)
        AND app.user_access(k.board_id, u.id, k.column_id, k.id) <> 'none'
      UNION ALL
      SELECT k.board_id, b.name, k.id, k.title || ' › ' || ci.text, ci.due_date
      FROM public.checklist_items ci
      JOIN public.cards k ON k.id = ci.card_id
      JOIN public.boards b ON b.id = k.board_id
      WHERE c.include_due
        AND ci.assignee_id = u.id AND NOT ci.done
        AND k.archived_at IS NULL AND k.deleted_at IS NULL AND NOT k.is_template AND b.archived_at IS NULL
        AND ci.due_date <= current_date + 1
        AND app.is_member(k.board_id, u.id)
        AND app.user_access(k.board_id, u.id, k.column_id, k.id) <> 'none'
    ) x
  ) dd
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.claim_user_digests(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.claim_user_digests(uuid) TO kanban_auth;
