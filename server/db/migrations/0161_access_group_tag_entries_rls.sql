-- Access groups (0154) learn the card tag (0157) and column tag (0159) entries
-- of member limits: board_access_group_entries may name a tag or a column group
-- (0160), and the sync copies those entries into the members' limits as well.
-- Without this, every group sync dropped a grouped member's tag entries.
-- Grants and policies of board_access_group_entries are table-wide, so the new
-- columns need nothing else.

CREATE OR REPLACE FUNCTION app.resync_access_groups(ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  DELETE FROM public.board_member_access a
  USING public.board_member_limits l
  WHERE l.group_id = ANY (ids) AND a.board_id = l.board_id AND a.user_id = l.user_id
    AND EXISTS (SELECT 1 FROM public.board_access_groups g WHERE g.id = l.group_id);
  INSERT INTO public.board_member_access (board_id, user_id, column_id, card_id, tag_id, column_group_id, access)
  SELECT l.board_id, l.user_id, e.column_id, e.card_id, e.tag_id, e.column_group_id, e.access
  FROM public.board_member_limits l
  JOIN public.board_access_group_entries e ON e.group_id = l.group_id
  WHERE l.group_id = ANY (ids);
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.limits_group_joined() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  DELETE FROM public.board_member_access a WHERE a.board_id = NEW.board_id AND a.user_id = NEW.user_id;
  INSERT INTO public.board_member_access (board_id, user_id, column_id, card_id, tag_id, column_group_id, access)
  SELECT NEW.board_id, NEW.user_id, e.column_id, e.card_id, e.tag_id, e.column_group_id, e.access
  FROM public.board_access_group_entries e WHERE e.group_id = NEW.group_id;
  RETURN NULL;
END
$$;
