-- Pull requests in the GitHub import (0162). A link with import_pulls also
-- imports the repo's open pull requests as cards, into pull_column_id when set,
-- else into the link's column; closed or merged ones follow close_action like
-- issues. GitHub's issues list already holds the pull requests, so the sync
-- fetches nothing more: the server passes them with `pull: true` and
-- app.import_git_issues skips them unless the link imports them.
-- card_git_issues.is_pull marks imported pull requests.

-- Deleting the pull request column keeps the link (pull requests then go into column_id).
ALTER TABLE board_git_links ADD CONSTRAINT board_git_links_pull_column_fk
  FOREIGN KEY (pull_column_id, board_id) REFERENCES columns (id, board_id) ON DELETE SET NULL (pull_column_id);
--> statement-breakpoint
GRANT SELECT (import_pulls, pull_column_id) ON board_git_links TO kanban_app;
--> statement-breakpoint
GRANT UPDATE (import_pulls, pull_column_id) ON board_git_links TO kanban_app;
--> statement-breakpoint

-- Turning pull requests on also starts over, so the open ones come in.
CREATE OR REPLACE FUNCTION app.reset_git_link_sync() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.last_synced_at := NULL;
    NEW.last_attempt_at := NULL;
    NEW.last_error := NULL;
  ELSIF NEW.label IS DISTINCT FROM OLD.label OR NEW.token IS DISTINCT FROM OLD.token
     OR (NEW.active AND NOT OLD.active) OR (NEW.import_pulls AND NOT OLD.import_pulls) THEN
    NEW.last_synced_at := NULL;
    NEW.last_error := NULL;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- As in 0150, plus `pull` (boolean) per item: pull requests are imported only
-- when the link has import_pulls, into pull_column_id when set.
CREATE OR REPLACE FUNCTION app.import_git_issues(link uuid, issues jsonb, synced_at timestamptz)
RETURNS TABLE (imported integer, completed integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  l public.board_git_links;
  i jsonb;
  is_pull boolean;
  target uuid;
  new_card uuid;
  n_imported integer := 0;
  n_completed integer := 0;
  prev_user text := coalesce(current_setting('app.user_id', true), '');
  prev_automation text := coalesce(current_setting('app.automation', true), '');
  prev_client text := coalesce(current_setting('app.client_id', true), '');
BEGIN
  SELECT * INTO l FROM public.board_git_links g WHERE g.id = link FOR UPDATE;
  IF NOT FOUND OR NOT l.active OR EXISTS (SELECT 1 FROM public.boards WHERE id = l.board_id AND archived_at IS NOT NULL) THEN
    RETURN QUERY SELECT 0, 0;
    RETURN;
  END IF;
  PERFORM set_config('app.user_id', '', true);
  PERFORM set_config('app.automation', 'on', true);
  PERFORM set_config('app.client_id', '', true);
  FOR i IN SELECT * FROM jsonb_array_elements(issues) LOOP
    is_pull := coalesce((i->>'pull')::boolean, false);
    CONTINUE WHEN is_pull AND NOT l.import_pulls;
    IF i->>'state' = 'open' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.card_git_issues x
        WHERE x.board_id = l.board_id AND x.provider = l.provider AND x.repo = l.repo AND x.number = (i->>'number')::integer
      ) THEN
        target := CASE WHEN is_pull THEN coalesce(l.pull_column_id, l.column_id) ELSE l.column_id END;
        INSERT INTO public.cards (board_id, column_id, title, description, position)
        VALUES (l.board_id, target, left(i->>'title', 1000), left(coalesce(i->>'description', ''), 10000),
          coalesce((SELECT max(position) FROM public.cards WHERE column_id = target), 0) + 1024)
        RETURNING id INTO new_card;
        INSERT INTO public.card_tags (card_id, tag_id, board_id)
        SELECT new_card, t.id, l.board_id
        FROM public.tags t
        WHERE t.board_id = l.board_id
          AND lower(t.name) IN (SELECT lower(x) FROM jsonb_array_elements_text(coalesce(i->'labels', '[]'::jsonb)) x)
        ON CONFLICT DO NOTHING;
        INSERT INTO public.card_git_issues (board_id, card_id, link_id, provider, repo, number, url, is_pull)
        VALUES (l.board_id, new_card, l.id, l.provider, l.repo, (i->>'number')::integer, i->>'url', is_pull);
        n_imported := n_imported + 1;
      END IF;
    ELSIF i->>'state' = 'closed' AND l.close_action = 'complete' THEN
      UPDATE public.cards c SET completed_at = now()
      FROM public.card_git_issues x
      WHERE x.board_id = l.board_id AND x.provider = l.provider AND x.repo = l.repo
        AND x.number = (i->>'number')::integer AND c.id = x.card_id
        AND c.completed_at IS NULL AND c.deleted_at IS NULL AND NOT c.is_template;
      IF FOUND THEN
        n_completed := n_completed + 1;
      END IF;
    END IF;
  END LOOP;
  UPDATE public.board_git_links SET last_synced_at = synced_at, last_error = NULL WHERE id = link;
  PERFORM set_config('app.user_id', prev_user, true);
  PERFORM set_config('app.automation', prev_automation, true);
  PERFORM set_config('app.client_id', prev_client, true);
  RETURN QUERY SELECT n_imported, n_completed;
END
$$;
