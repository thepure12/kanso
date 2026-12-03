-- Scheduled email digests (user_digests, shared/digests.ts). Personal rows:
-- each user reads, adds, changes and deletes only their own digests (owner
-- fixed: no UPDATE grant on user_id). The routes are cookie only. The
-- schedule (next_run_at) and the send state (last_sent_at) are kept by the
-- trigger and app.claim_user_digests, never by the user.
GRANT SELECT, INSERT, DELETE ON user_digests TO kanban_app;
--> statement-breakpoint
GRANT UPDATE (name, send_time, time_zone, weekdays, include_notifications, include_due, cards, active) ON user_digests TO kanban_app;
--> statement-breakpoint
-- GET /api/account reads whether email notifications go anywhere.
GRANT SELECT ON user_digests TO kanban_auth;
--> statement-breakpoint
ALTER TABLE user_digests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY user_digests_select ON user_digests FOR SELECT TO kanban_app
  USING (user_id = app.current_user_id());
--> statement-breakpoint
CREATE POLICY user_digests_insert ON user_digests FOR INSERT TO kanban_app
  WITH CHECK (user_id = app.current_user_id());
--> statement-breakpoint
CREATE POLICY user_digests_update ON user_digests FOR UPDATE TO kanban_app
  USING (user_id = app.current_user_id())
  WITH CHECK (user_id = app.current_user_id());
--> statement-breakpoint
CREATE POLICY user_digests_delete ON user_digests FOR DELETE TO kanban_app
  USING (user_id = app.current_user_id());
--> statement-breakpoint
CREATE POLICY user_digests_auth_select ON user_digests FOR SELECT TO kanban_auth
  USING (true);
--> statement-breakpoint

-- The first send time after `after`: send_time on one of `weekdays` (ISO,
-- 1 = Monday) in time zone `tz`. An unknown zone raises 22023.
CREATE OR REPLACE FUNCTION app.digest_next_run(send_time text, tz text, weekdays smallint[], after timestamptz)
RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT min(t) FROM (
    SELECT (d::date + send_time::time) AT TIME ZONE tz AS t
    FROM generate_series((after AT TIME ZONE tz)::date, (after AT TIME ZONE tz)::date + 7, interval '1 day') d
    WHERE extract(isodow FROM d)::smallint = ANY (weekdays)
  ) s
  WHERE t > after
$$;
--> statement-breakpoint

-- Keeps next_run_at in step with the schedule: set on insert, recomputed when
-- the time, zone, weekdays or active flag change (from now, so a change never
-- sends a missed digest). New rows start unsent.
CREATE OR REPLACE FUNCTION app.schedule_user_digest()
RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.last_sent_at := NULL;
  ELSIF NEW.send_time IS NOT DISTINCT FROM OLD.send_time AND NEW.time_zone IS NOT DISTINCT FROM OLD.time_zone
    AND NEW.weekdays IS NOT DISTINCT FROM OLD.weekdays AND NEW.active IS NOT DISTINCT FROM OLD.active THEN
    RETURN NEW;
  END IF;
  NEW.next_run_at := CASE WHEN NEW.active THEN app.digest_next_run(NEW.send_time, NEW.time_zone, NEW.weekdays, now()) END;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER user_digests_schedule BEFORE INSERT OR UPDATE ON user_digests
  FOR EACH ROW EXECUTE FUNCTION app.schedule_user_digest();
--> statement-breakpoint

-- Claims every digest that is due (only_user: one user's, for tests), moves it
-- to its next send time (missed runs collapse into one) and returns what to
-- mail: unread notifications since the digest's previous send (email channel
-- on, as before in app.claim_digests) and cards due soon, each only when the
-- digest asks for it. The card list (`cards`, a My work query) is loaded by the
-- task as the user, under RLS. Rows come back even when empty; the task skips
-- the mail then. SKIP LOCKED, so several instances never send one twice.
CREATE OR REPLACE FUNCTION app.claim_user_digests(only_user uuid DEFAULT NULL)
RETURNS TABLE(digest_id uuid, user_id uuid, email text, name text, locale text, digest_name text, time_zone text, cards jsonb, items jsonb, due jsonb)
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
    RETURNING d.id, d.user_id, d.name, d.time_zone, d.cards, d.include_notifications, d.include_due, p.prev
  )
  SELECT c.id, u.id, u.email::text, u.name, u.locale, c.name, c.time_zone, c.cards, i.items, dd.due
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
        AND app.notify_on(app.merge_notification_prefs(u.notification_prefs, s.prefs), app.notification_event(a.kind::text, a.data, u.id), 'email')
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
--> statement-breakpoint

-- The old on/off switch becomes one digest per user who had it on: 07:00
-- every day in the server's time zone, unread notifications and due soon, as
-- before. The previous send carries over so nothing is mailed twice.
-- users.digest_enabled / digest_sent_at and app.claim_digests() stay unused
-- for now and are dropped in a later migration.
INSERT INTO user_digests (user_id, name, send_time, time_zone, include_notifications, include_due)
SELECT u.id, CASE WHEN u.locale = 'de' THEN 'Benachrichtigungen' ELSE 'Notifications' END, '07:00', current_setting('TimeZone'), true, true
FROM users u
WHERE u.digest_enabled AND NOT u.is_bot;
--> statement-breakpoint
UPDATE user_digests d SET last_sent_at = u.digest_sent_at
FROM users u WHERE u.id = d.user_id AND u.digest_sent_at IS NOT NULL;
