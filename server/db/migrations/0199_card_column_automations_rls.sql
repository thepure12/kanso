-- Card automations limited to a column (0198 dropped board_automations_scope),
-- and move_card automations that mark the card open again (board_automations.reopen).
--
-- A card's automation with column_id looks at the card only while it is in that
-- column: app.automation_targets (0094) already reads automation_cards(board,
-- column_id) and keeps x.id = card_id, so nothing changes there. That gives a
-- card a cycle of its own, e.g. "after 5 days in Done, move back to To do": the
-- automation stays, and each move logs `moved`, so the days count again from
-- the next arrival.
--
-- As in 0180, plus: move_card clears completed_at when the automation has
-- reopen (logged as `reopened` by the usual trigger).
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
            position = coalesce((SELECT max(position) FROM public.cards WHERE column_id = a.target_column_id), 0) + 1024,
            completed_at = CASE WHEN a.reopen THEN NULL ELSE completed_at END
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
