-- Access groups (0153): named member limits that owners give to several people at once.
--   board_access_groups (board, name, default_access)
--   board_access_group_entries (group, column | card, access)   like board_member_access
--   board_member_limits.group_id   the member's limits come from that group
-- A member joins a group by getting a limits row with group_id = the group (owners,
-- through the limits policies, so only non-owners); triggers copy the group's
-- default access and entries into the member's limits and keep them in step when
-- the group changes. The access checks (app.user_access, app.limited_*_ids) still
-- read only the limit tables, so nothing on the hot path changes.
-- A grouped member's entries are written only by these triggers: direct writes by
-- kanban_app are refused (42501); setting the member's own limits first sets
-- group_id to null (leaves the group). Leaving a group or deleting it keeps the
-- current limits as the member's own, so no access opens up by accident.

-- Deleting a group keeps its members' limits (only group_id goes).
ALTER TABLE board_member_limits ADD CONSTRAINT board_member_limits_group_fk
  FOREIGN KEY (group_id, board_id) REFERENCES board_access_groups (id, board_id) ON DELETE SET NULL (group_id);
--> statement-breakpoint
CREATE INDEX board_member_limits_group_idx ON board_member_limits (group_id) WHERE group_id IS NOT NULL;
--> statement-breakpoint

-- ---------------------------------------------------------------- sync

-- Rewrites the entries of every member of the given groups from their group's entries.
-- Groups that are gone (deleted in this statement) are left alone: their members keep
-- what they had.
CREATE FUNCTION app.resync_access_groups(ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  DELETE FROM public.board_member_access a
  USING public.board_member_limits l
  WHERE l.group_id = ANY (ids) AND a.board_id = l.board_id AND a.user_id = l.user_id
    AND EXISTS (SELECT 1 FROM public.board_access_groups g WHERE g.id = l.group_id);
  INSERT INTO public.board_member_access (board_id, user_id, column_id, card_id, access)
  SELECT l.board_id, l.user_id, e.column_id, e.card_id, e.access
  FROM public.board_member_limits l
  JOIN public.board_access_group_entries e ON e.group_id = l.group_id
  WHERE l.group_id = ANY (ids);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.resync_access_groups(uuid[]) FROM PUBLIC;
--> statement-breakpoint

-- A grouped member's default access is the group's.
CREATE FUNCTION app.limits_group_default() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.group_id IS NOT NULL THEN
    SELECT g.default_access INTO NEW.default_access FROM public.board_access_groups g WHERE g.id = NEW.group_id;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER board_member_limits_group_default BEFORE INSERT OR UPDATE ON board_member_limits
FOR EACH ROW EXECUTE FUNCTION app.limits_group_default();
--> statement-breakpoint

-- Joining a group replaces the member's entries with the group's.
CREATE FUNCTION app.limits_group_joined() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  DELETE FROM public.board_member_access a WHERE a.board_id = NEW.board_id AND a.user_id = NEW.user_id;
  INSERT INTO public.board_member_access (board_id, user_id, column_id, card_id, access)
  SELECT NEW.board_id, NEW.user_id, e.column_id, e.card_id, e.access
  FROM public.board_access_group_entries e WHERE e.group_id = NEW.group_id;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER board_member_limits_group_joined_insert AFTER INSERT ON board_member_limits
FOR EACH ROW WHEN (NEW.group_id IS NOT NULL) EXECUTE FUNCTION app.limits_group_joined();
--> statement-breakpoint
CREATE TRIGGER board_member_limits_group_joined_update AFTER UPDATE OF group_id ON board_member_limits
FOR EACH ROW WHEN (NEW.group_id IS NOT NULL AND NEW.group_id IS DISTINCT FROM OLD.group_id)
EXECUTE FUNCTION app.limits_group_joined();
--> statement-breakpoint

-- The app may not change a grouped member's entries (only the group's triggers do,
-- running as the owner). SECURITY INVOKER on purpose: current_user is the caller.
CREATE FUNCTION app.guard_group_member_access() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $$
DECLARE
  r public.board_member_access := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
BEGIN
  IF current_user = 'kanban_app' AND EXISTS (
    SELECT 1 FROM public.board_member_limits l
    WHERE l.board_id = r.board_id AND l.user_id = r.user_id AND l.group_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'access of a group member is set by the group' USING ERRCODE = '42501';
  END IF;
  RETURN r;
END
$$;
--> statement-breakpoint
CREATE TRIGGER board_member_access_guard_group BEFORE INSERT OR DELETE ON board_member_access
FOR EACH ROW EXECUTE FUNCTION app.guard_group_member_access();
--> statement-breakpoint

-- Group changes reach its members.
CREATE FUNCTION app.access_group_default_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.board_member_limits SET default_access = NEW.default_access WHERE group_id = NEW.id;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER board_access_groups_default_changed AFTER UPDATE OF default_access ON board_access_groups
FOR EACH ROW WHEN (NEW.default_access IS DISTINCT FROM OLD.default_access)
EXECUTE FUNCTION app.access_group_default_changed();
--> statement-breakpoint
CREATE FUNCTION app.access_group_entries_inserted() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM app.resync_access_groups(ARRAY(SELECT DISTINCT group_id FROM new_entries));
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE FUNCTION app.access_group_entries_deleted() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM app.resync_access_groups(ARRAY(SELECT DISTINCT group_id FROM old_entries));
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER board_access_group_entries_inserted AFTER INSERT ON board_access_group_entries
REFERENCING NEW TABLE AS new_entries FOR EACH STATEMENT EXECUTE FUNCTION app.access_group_entries_inserted();
--> statement-breakpoint
CREATE TRIGGER board_access_group_entries_deleted AFTER DELETE ON board_access_group_entries
REFERENCING OLD TABLE AS old_entries FOR EACH STATEMENT EXECUTE FUNCTION app.access_group_entries_deleted();
--> statement-breakpoint

-- ---------------------------------------------------------------- grants and policies

GRANT SELECT, INSERT, DELETE ON board_access_groups TO kanban_app;
--> statement-breakpoint
GRANT UPDATE (name, default_access) ON board_access_groups TO kanban_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON board_access_group_entries TO kanban_app;
--> statement-breakpoint
GRANT UPDATE (group_id) ON board_member_limits TO kanban_app;
--> statement-breakpoint
ALTER TABLE board_access_groups ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE board_access_group_entries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Owners only, like everyone's limits.
CREATE POLICY board_access_groups_select ON board_access_groups FOR SELECT TO kanban_app
  USING (app.board_role(board_id) = 'owner');
--> statement-breakpoint
CREATE POLICY board_access_groups_insert ON board_access_groups FOR INSERT TO kanban_app
  WITH CHECK (app.board_role(board_id) = 'owner');
--> statement-breakpoint
CREATE POLICY board_access_groups_update ON board_access_groups FOR UPDATE TO kanban_app
  USING (app.board_role(board_id) = 'owner') WITH CHECK (app.board_role(board_id) = 'owner');
--> statement-breakpoint
CREATE POLICY board_access_groups_delete ON board_access_groups FOR DELETE TO kanban_app
  USING (app.board_role(board_id) = 'owner');
--> statement-breakpoint
CREATE POLICY board_access_group_entries_select ON board_access_group_entries FOR SELECT TO kanban_app
  USING (app.board_role(board_id) = 'owner');
--> statement-breakpoint
CREATE POLICY board_access_group_entries_insert ON board_access_group_entries FOR INSERT TO kanban_app
  WITH CHECK (app.board_role(board_id) = 'owner');
--> statement-breakpoint
CREATE POLICY board_access_group_entries_delete ON board_access_group_entries FOR DELETE TO kanban_app
  USING (app.board_role(board_id) = 'owner');
--> statement-breakpoint
CREATE TRIGGER board_access_groups_notify AFTER INSERT OR UPDATE OR DELETE ON board_access_groups
FOR EACH ROW EXECUTE FUNCTION app.notify_board_change('board_id');
--> statement-breakpoint
CREATE TRIGGER board_access_group_entries_notify AFTER INSERT OR DELETE ON board_access_group_entries
FOR EACH ROW EXECUTE FUNCTION app.notify_board_change('board_id');
