-- Repeating cards. card_recurrences, so far only for templates, now also
-- holds the schedule of a normal card with a due date (template_card_id is
-- then that card). Such a schedule never runs on its own: when the card is
-- marked complete, a copy is made in the schedule's column with the next due
-- date by the rule, and the schedule moves to the copy, so only the newest
-- open card repeats. Clearing the card's due date deletes its schedule.

-- The next due date of a repeating card due on `due`: the next date by the
-- rule after it, or the first one from today on when that has passed.
CREATE OR REPLACE FUNCTION app.repeat_next_due(rule public.recurrence_rule, step integer, weekdays smallint[], dom smallint, due date)
RETURNS date
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public
AS $$
DECLARE
  next_due date := app.recurrence_next(rule, step, weekdays, dom, due, false);
BEGIN
  WHILE next_due < current_date LOOP
    next_due := app.recurrence_next(rule, step, weekdays, dom, next_due, false);
  END LOOP;
  RETURN next_due;
END
$$;
--> statement-breakpoint

-- As in 0037, but a normal card may have a schedule too as long as it has a
-- due date (KB012). Its next_run_at is the next card's due date if the card
-- were completed today (only shown, never run), and due_in_days stays empty.
CREATE OR REPLACE FUNCTION app.schedule_card_recurrence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  c public.cards;
  for_card boolean;
BEGIN
  SELECT * INTO c FROM public.cards WHERE id = NEW.template_card_id;
  for_card := FOUND AND NOT c.is_template;
  IF TG_OP = 'INSERT' THEN
    IF for_card AND c.due_date IS NULL THEN
      RAISE EXCEPTION 'repeating cards need a due date' USING ERRCODE = 'KB012';
    END IF;
    NEW.last_run_at := NULL;
  END IF;
  IF app.current_user_id() IS NOT NULL THEN
    NEW.created_by := app.current_user_id();
  END IF;
  IF for_card THEN
    NEW.due_in_days := NULL;
    IF c.due_date IS NOT NULL THEN
      -- Null for invalid rule fields; the check constraint then reports them.
      NEW.next_run_at := coalesce(app.repeat_next_due(NEW.rule, NEW.interval, NEW.weekdays, NEW.day_of_month, c.due_date)::timestamptz, now());
    END IF;
  ELSIF TG_OP = 'INSERT'
     OR (NEW.rule, NEW.interval, NEW.weekdays, NEW.day_of_month) IS DISTINCT FROM (OLD.rule, OLD.interval, OLD.weekdays, OLD.day_of_month)
     OR (NEW.active AND NOT OLD.active) THEN
    NEW.next_run_at := coalesce(app.recurrence_next(NEW.rule, NEW.interval, NEW.weekdays, NEW.day_of_month,
      CASE WHEN NEW.last_run_at::date >= current_date THEN current_date + 1 ELSE current_date END, true)::timestamptz, now());
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- As in 0058, but only template schedules run on a timer.
CREATE OR REPLACE FUNCTION app.run_due_recurrences()
RETURNS TABLE (recurrence_id uuid, card_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  r public.card_recurrences;
  next_date date;
  new_card uuid;
BEGIN
  FOR r IN
    SELECT * FROM public.card_recurrences cr
    WHERE active AND next_run_at <= now()
      AND EXISTS (SELECT 1 FROM public.cards k WHERE k.id = cr.template_card_id AND k.is_template)
    ORDER BY next_run_at
    FOR UPDATE SKIP LOCKED
  LOOP
    next_date := app.recurrence_next(r.rule, r.interval, r.weekdays, r.day_of_month, r.next_run_at::date, false);
    WHILE next_date <= current_date LOOP
      next_date := app.recurrence_next(r.rule, r.interval, r.weekdays, r.day_of_month, next_date, false);
    END LOOP;
    PERFORM set_config('app.user_id', coalesce(r.created_by::text, ''), true);

    IF app.board_archived(r.board_id)
       OR EXISTS (SELECT 1 FROM public.cards WHERE id = r.template_card_id AND deleted_at IS NOT NULL) THEN
      UPDATE public.card_recurrences SET next_run_at = next_date WHERE id = r.id;
    ELSIF r.created_by IS NULL OR NOT app.can_edit(r.board_id) THEN
      UPDATE public.card_recurrences SET active = false WHERE id = r.id;
    ELSE
      BEGIN
        new_card := app.copy_card(r.template_card_id, r.column_id, false, true, r.due_in_days);
        recurrence_id := r.id;
        card_id := new_card;
        RETURN NEXT;
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'recurring card % failed: %', r.id, SQLERRM;
      END;
      UPDATE public.card_recurrences SET next_run_at = next_date, last_run_at = now() WHERE id = r.id;
    END IF;
  END LOOP;
  PERFORM set_config('app.user_id', '', true);
END
$$;
--> statement-breakpoint

-- When a repeating card is marked complete (by hand, a column's
-- mark_completed rule, a button or a board rule): copies it into the
-- schedule's column with the next due date (the start date moves by the same
-- number of days) and moves the schedule to the copy. Copied like a template
-- (app.copy_card: description, priority, estimate, card tags the column does
-- not remove, checklists unticked, field values) plus the assignees who are
-- still on the board; comments, attachments, time, links and stickers stay.
-- The copy is a normal insert, so column rules, activity and notifications
-- run; its creator is whoever completed the card (none for automations).
-- Paused schedules, archived or trashed cards and archived boards do nothing.
-- SECURITY DEFINER: whoever may complete the card makes the next one, even a
-- limited member who may not add cards to that column.
CREATE OR REPLACE FUNCTION app.repeat_completed_card() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  r public.card_recurrences;
  next_due date;
  new_id uuid;
  checklist_map jsonb;
BEGIN
  SELECT * INTO r FROM public.card_recurrences WHERE template_card_id = NEW.id AND active FOR UPDATE;
  IF NOT FOUND OR NEW.due_date IS NULL OR NEW.archived_at IS NOT NULL OR NEW.deleted_at IS NOT NULL
     OR app.board_archived(NEW.board_id) THEN
    RETURN NULL;
  END IF;
  next_due := app.repeat_next_due(r.rule, r.interval, r.weekdays, r.day_of_month, NEW.due_date);

  INSERT INTO public.cards (board_id, column_id, title, description, position, priority, estimate, start_date, due_date, created_by)
  VALUES (NEW.board_id, r.column_id, NEW.title, NEW.description,
          coalesce((SELECT max(position) FROM public.cards WHERE column_id = r.column_id), 0) + 1024,
          NEW.priority, NEW.estimate, NEW.start_date + (next_due - NEW.due_date), next_due, app.current_user_id())
  RETURNING id INTO new_id;

  INSERT INTO public.card_tags (card_id, tag_id, board_id)
  SELECT new_id, ct.tag_id, NEW.board_id
  FROM public.card_tags ct
  WHERE ct.card_id = NEW.id
    AND NOT EXISTS (
      SELECT 1 FROM public.column_rules cr
      WHERE cr.column_id = r.column_id AND cr.kind::text = 'remove_tag' AND cr.tag_id = ct.tag_id)
  ON CONFLICT DO NOTHING;

  INSERT INTO public.card_assignees (card_id, user_id, board_id)
  SELECT new_id, ca.user_id, NEW.board_id
  FROM public.card_assignees ca
  WHERE ca.card_id = NEW.id AND app.is_member(NEW.board_id, ca.user_id)
  ON CONFLICT DO NOTHING;

  WITH m AS (
    SELECT cl.id AS old_list, gen_random_uuid() AS new_list, cl.name AS list_name, cl.position AS list_position
    FROM public.checklists cl WHERE cl.card_id = NEW.id
  ), ins AS (
    INSERT INTO public.checklists (id, card_id, board_id, name, position)
    SELECT m.new_list, new_id, NEW.board_id, m.list_name, m.list_position FROM m
  )
  SELECT coalesce(jsonb_object_agg(m.old_list, m.new_list), '{}') INTO checklist_map FROM m;

  INSERT INTO public.checklist_items (card_id, board_id, checklist_id, text, done, position)
  SELECT new_id, NEW.board_id, (checklist_map ->> ci.checklist_id::text)::uuid, ci.text, false, ci.position
  FROM public.checklist_items ci WHERE ci.card_id = NEW.id;

  INSERT INTO public.card_field_values (card_id, board_id, field_id, value)
  SELECT new_id, NEW.board_id, v.field_id, v.value
  FROM public.card_field_values v WHERE v.card_id = NEW.id;

  -- The schedule trigger sets next_run_at from the copy's due date.
  UPDATE public.card_recurrences SET template_card_id = new_id, last_run_at = now() WHERE id = r.id;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.repeat_completed_card() FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER cards_repeat_on_complete AFTER UPDATE ON cards
FOR EACH ROW WHEN (OLD.completed_at IS NULL AND NEW.completed_at IS NOT NULL AND NOT NEW.is_template)
EXECUTE FUNCTION app.repeat_completed_card();
--> statement-breakpoint

-- A repeating card's due date changed: without one the schedule is deleted,
-- otherwise its shown next date follows (the schedule trigger recomputes it).
CREATE OR REPLACE FUNCTION app.repeat_due_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.due_date IS NULL THEN
    DELETE FROM public.card_recurrences WHERE template_card_id = NEW.id;
  ELSE
    UPDATE public.card_recurrences SET last_run_at = last_run_at WHERE template_card_id = NEW.id;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.repeat_due_changed() FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER cards_repeat_due_changed AFTER UPDATE ON cards
FOR EACH ROW WHEN (OLD.due_date IS DISTINCT FROM NEW.due_date AND NOT NEW.is_template)
EXECUTE FUNCTION app.repeat_due_changed();
