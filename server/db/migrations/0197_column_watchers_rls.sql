-- Watched columns (0196, card 7a33cfaf): a person asks to be told when a card
-- lands in a column, i.e. is created in it or moved into it (also by rules,
-- automations, recurring cards and GitHub imports; never their own actions).
-- Personal rows like card watches: everyone on the board (viewers and bots
-- too) watches only for themselves, and only columns they can see (the
-- columns policies, so limited members only their visible columns).
-- No notify trigger: nothing on the board changes for others.
GRANT SELECT, INSERT, DELETE ON column_watchers TO kanban_app;
--> statement-breakpoint
ALTER TABLE column_watchers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY column_watchers_select ON column_watchers FOR SELECT TO kanban_app
  USING (user_id = app.current_user_id() AND board_id IN (SELECT app.readable_board_ids()));
--> statement-breakpoint
CREATE POLICY column_watchers_insert ON column_watchers FOR INSERT TO kanban_app
  WITH CHECK (
    user_id = app.current_user_id()
    AND EXISTS (SELECT 1 FROM columns c
      WHERE c.id = column_watchers.column_id AND c.board_id = column_watchers.board_id)
  );
--> statement-breakpoint
CREATE POLICY column_watchers_delete ON column_watchers FOR DELETE TO kanban_app
  USING (user_id = app.current_user_id());
--> statement-breakpoint

-- A new notification event `column` (shared/notificationSettings.ts).
CREATE OR REPLACE FUNCTION app.notification_prefs_valid(p jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $$
  SELECT jsonb_typeof(p) = 'object' AND NOT EXISTS (
    SELECT 1 FROM jsonb_each(p) e
    WHERE e.key NOT IN ('assigned', 'mentioned', 'commented', 'moved', 'column', 'due', 'archived', 'stale', 'reminder')
       OR jsonb_typeof(e.value) <> 'object'
       OR EXISTS (
         SELECT 1 FROM jsonb_each(e.value) c
         WHERE c.key NOT IN ('inbox', 'push', 'email') OR jsonb_typeof(c.value) <> 'boolean'
       )
  )
$$;
--> statement-breakpoint

-- The event a stored notification counts as for its recipient: one that came
-- through a watched column is `column`, else as app.notification_event.
CREATE FUNCTION app.notification_event(kind text, data jsonb, u uuid, column_watch boolean) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN column_watch THEN 'column' ELSE app.notification_event(kind, data, u) END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.notification_event(text, jsonb, uuid, boolean) FROM PUBLIC;
--> statement-breakpoint

-- As in 0165, plus the watchers of the column a card lands in (`created`, and
-- `moved` into it). Still one notification per person and activity: someone
-- who is assigned to or watches the card and also watches the column gets one,
-- marked column_watch when the column path lets it through (event `column`
-- then picks push and email). Column watches count as direct, so boards set
-- to "only direct" still send them; "none" silences them.
CREATE OR REPLACE FUNCTION app.fan_out_notification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  mentioned uuid[];
  personal uuid := CASE WHEN NEW.kind IN ('reminder', 'checklist_assigned') THEN (NEW.data ->> 'user_id')::uuid END;
  arrived uuid;
BEGIN
  IF NEW.kind NOT IN ('assigned', 'commented', 'mentioned', 'moved', 'created', 'due', 'archived', 'stale', 'reminder', 'woke', 'checklist_assigned')
     OR EXISTS (SELECT 1 FROM public.boards WHERE id = NEW.board_id AND (created_at = now() OR archived_at IS NOT NULL)) THEN
    RETURN NULL;
  END IF;
  IF NEW.kind IN ('created', 'moved') THEN
    -- The activity is logged by the card's own AFTER trigger, so this is the
    -- column the card has just landed in.
    SELECT column_id INTO arrived FROM public.cards WHERE id = NEW.card_id;
  END IF;
  SELECT coalesce(array_agg(x::uuid), '{}') INTO mentioned
  FROM jsonb_array_elements_text(coalesce(NEW.data -> 'mentions', '[]')) x;

  INSERT INTO public.notifications (user_id, card_id, board_id, activity_id, column_watch, created_at)
  SELECT r.user_id, NEW.card_id, NEW.board_id, NEW.id, r.column_ok, NEW.created_at
  FROM (
    SELECT c.user_id, c.column_ok
    FROM (
      SELECT a.user_id,
        -- Through the card: assigned, watching, mentioned or a personal entry.
        (a.on_card
          AND (a.assignee OR a.mention OR a.direct OR NEW.kind = 'assigned' OR coalesce(s.notify_watching, u.notify_watching))
          AND (s.level IS NULL OR (s.level = 'direct' AND (a.mention OR a.direct OR NEW.kind = 'assigned')))
          AND app.notify_on(app.merge_notification_prefs(u.notification_prefs, s.prefs),
            app.notification_event(NEW.kind::text, NEW.data, a.user_id), 'inbox')) AS card_ok,
        -- Through a watched column.
        (a.column_watch
          AND (s.level IS NULL OR s.level = 'direct')
          AND app.notify_on(app.merge_notification_prefs(u.notification_prefs, s.prefs), 'column', 'inbox')) AS column_ok
      FROM (
        SELECT p.user_id, bool_or(p.src = 'assignee') AS assignee, bool_or(p.src = 'mention') AS mention,
          bool_or(p.src = 'direct') AS direct, bool_or(p.src <> 'column') AS on_card,
          bool_or(p.src = 'column') AS column_watch
        FROM (
          SELECT ca.user_id, 'assignee' AS src FROM public.card_assignees ca
          WHERE ca.card_id = NEW.card_id AND NEW.kind NOT IN ('mentioned', 'created') AND personal IS NULL
            AND (NEW.kind <> 'assigned' OR ca.user_id = (NEW.data ->> 'user_id')::uuid)
          UNION ALL
          SELECT w.user_id, 'watcher' FROM public.card_watchers w
          WHERE w.card_id = NEW.card_id AND NEW.kind NOT IN ('mentioned', 'created') AND personal IS NULL
            AND (NEW.kind <> 'assigned' OR w.user_id = (NEW.data ->> 'user_id')::uuid)
          UNION ALL
          SELECT unnest(mentioned), 'mention'
          UNION ALL
          SELECT personal, 'direct' WHERE personal IS NOT NULL
          UNION ALL
          SELECT cw.user_id, 'column' FROM public.column_watchers cw
          WHERE arrived IS NOT NULL AND cw.column_id = arrived
        ) p
        GROUP BY p.user_id
      ) a
      JOIN public.users u ON u.id = a.user_id
      LEFT JOIN public.board_notification_settings s ON s.board_id = NEW.board_id AND s.user_id = a.user_id
      WHERE a.user_id IS DISTINCT FROM NEW.actor_id
    ) c
    WHERE (c.card_ok OR c.column_ok)
      AND app.is_member(NEW.board_id, c.user_id)
      AND app.user_card_access(c.user_id, NEW.card_id) <> 'none'
  ) r;
  PERFORM pg_notify('user_notifications', json_build_object('u', user_id)::text)
  FROM public.notifications WHERE activity_id = NEW.id;
  RETURN NULL;
END
$$;
--> statement-breakpoint

-- As in 0165, with the stored column_watch flag.
CREATE OR REPLACE FUNCTION app.enqueue_push() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.push_subscriptions WHERE user_id = NEW.user_id)
     AND EXISTS (
       SELECT 1 FROM public.users u
       JOIN public.card_activity a ON a.id = NEW.activity_id
       LEFT JOIN public.board_notification_settings s ON s.board_id = NEW.board_id AND s.user_id = u.id
       WHERE u.id = NEW.user_id AND NOT u.is_bot
         AND app.notify_on(app.merge_notification_prefs(u.notification_prefs, s.prefs),
           app.notification_event(a.kind::text, a.data, u.id, NEW.column_watch), 'push')
     ) THEN
    INSERT INTO public.push_messages (notification_id) VALUES (NEW.id);
    PERFORM pg_notify('push_messages', '{}');
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint

-- As in 0186, with the stored column_watch flag.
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
        AND app.notify_on(app.merge_notification_prefs(u.notification_prefs, s.prefs), app.notification_event(a.kind::text, a.data, u.id, n.column_watch), CASE WHEN send_email THEN 'email' ELSE 'inbox' END)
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
