-- A completed card has met its due date (cards.completed_at, 0134):
-- * raise_priority automations leave completed cards alone.
--   As in 0086, plus `x.completed_at IS NULL` in raise_priority.
-- * Reminders set relative to the due date are not sent for completed cards.
--   As in 0090, plus the completed check; fixed-time reminders still go out.
CREATE OR REPLACE FUNCTION app.run_board_automations(only_board uuid DEFAULT NULL)
RETURNS TABLE (automation_id uuid, card_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  a public.board_automations;
  c record;
BEGIN
  PERFORM set_config('app.user_id', '', true);
  PERFORM set_config('app.automation', 'on', true);
  FOR a IN
    SELECT ba.* FROM public.board_automations ba
    JOIN public.boards b ON b.id = ba.board_id
    WHERE ba.active AND b.archived_at IS NULL AND (only_board IS NULL OR ba.board_id = only_board)
    ORDER BY ba.created_at
    FOR UPDATE OF ba SKIP LOCKED
  LOOP
    BEGIN
      IF a.kind::text = 'archive_done' THEN
        FOR c IN
          UPDATE public.cards SET archived_at = now()
          WHERE id IN (
            SELECT x.id FROM app.automation_targets(a) x
            WHERE app.card_entered_column(x) <= now() - make_interval(days => a.days))
          RETURNING id
        LOOP
          automation_id := a.id; card_id := c.id; RETURN NEXT;
        END LOOP;
      ELSIF a.kind::text = 'tag_stale' THEN
        FOR c IN
          INSERT INTO public.card_tags (card_id, tag_id, board_id)
          SELECT x.id, a.tag_id, a.board_id FROM app.automation_targets(a) x
          WHERE app.card_last_activity(x) <= now() - make_interval(days => a.days)
          ON CONFLICT DO NOTHING
          RETURNING card_tags.card_id AS id
        LOOP
          automation_id := a.id; card_id := c.id; RETURN NEXT;
        END LOOP;
      ELSIF a.kind::text = 'notify_stale' THEN
        FOR c IN
          SELECT x.id FROM app.automation_targets(a) x
          WHERE app.card_last_activity(x) <= now() - make_interval(days => a.days)
            AND NOT EXISTS (SELECT 1 FROM public.card_activity s
              WHERE s.card_id = x.id AND s.kind = 'stale' AND s.created_at > now() - make_interval(days => a.days))
        LOOP
          PERFORM app.log_activity(c.id, a.board_id, 'stale', jsonb_build_object('days', a.days));
          automation_id := a.id; card_id := c.id; RETURN NEXT;
        END LOOP;
      ELSIF a.kind::text = 'raise_priority' THEN
        FOR c IN
          UPDATE public.cards SET priority = a.priority
          WHERE id IN (
            SELECT x.id FROM app.automation_targets(a) x
            WHERE x.due_date <= current_date + a.days AND x.completed_at IS NULL
              AND (x.priority IS NULL OR x.priority < a.priority))
          RETURNING id
        LOOP
          automation_id := a.id; card_id := c.id; RETURN NEXT;
        END LOOP;
      ELSIF a.kind::text = 'move_card' THEN
        FOR c IN
          SELECT x.id FROM app.automation_targets(a) x
          WHERE app.card_entered_column(x) <= now() - make_interval(days => a.days)
            AND x.column_id <> a.target_column_id
          ORDER BY app.card_entered_column(x), x.position
        LOOP
          UPDATE public.cards SET column_id = a.target_column_id,
            position = coalesce((SELECT max(position) FROM public.cards WHERE column_id = a.target_column_id), 0) + 1024
          WHERE id = c.id;
          automation_id := a.id; card_id := c.id; RETURN NEXT;
        END LOOP;
      END IF;
      UPDATE public.board_automations SET last_run_at = now() WHERE id = a.id;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'board automation % failed: %', a.id, SQLERRM;
    END;
  END LOOP;
  PERFORM set_config('app.automation', '', true);
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.run_card_reminders(only_board uuid DEFAULT NULL)
RETURNS TABLE (reminder_id uuid, card_id uuid, user_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  r public.card_reminders;
  done boolean;
BEGIN
  PERFORM set_config('app.user_id', '', true);
  PERFORM set_config('app.automation', 'on', true);
  FOR r IN
    SELECT cr.* FROM public.card_reminders cr
    JOIN public.boards b ON b.id = cr.board_id
    JOIN public.cards c ON c.id = cr.card_id
    WHERE cr.sent_at IS NULL AND cr.remind_at <= now() AND b.archived_at IS NULL AND c.deleted_at IS NULL
      AND (only_board IS NULL OR cr.board_id = only_board)
    ORDER BY cr.remind_at
    FOR UPDATE OF cr SKIP LOCKED
  LOOP
    -- A completed card has met its due date: a reminder before it is dropped
    -- quietly (sent_at set, so it comes back only when the due date moves).
    SELECT c.completed_at IS NOT NULL INTO done FROM public.cards c WHERE c.id = r.card_id;
    IF r.before_due_days IS NOT NULL AND done THEN
      UPDATE public.card_reminders SET sent_at = now() WHERE id = r.id;
      CONTINUE;
    END IF;
    BEGIN
      PERFORM app.log_activity(r.card_id, r.board_id, 'reminder', jsonb_build_object('user_id', r.user_id)
        || CASE WHEN coalesce(r.note, '') = '' THEN '{}'::jsonb ELSE jsonb_build_object('note', r.note) END);
      reminder_id := r.id; card_id := r.card_id; user_id := r.user_id; RETURN NEXT;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'card reminder % failed: %', r.id, SQLERRM;
    END;
    IF r.before_due_days IS NULL THEN
      DELETE FROM public.card_reminders WHERE id = r.id;
    ELSE
      UPDATE public.card_reminders SET sent_at = now() WHERE id = r.id;
    END IF;
  END LOOP;
  PERFORM set_config('app.automation', '', true);
END
$$;
