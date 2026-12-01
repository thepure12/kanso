-- Per-member access by card tag (0156): board_member_access rows may name a
-- tag instead of a column or a card. A card's access for a limited person is
-- now its card entry, else the most generous entry among its card tags, else
-- its column's entry, else default_access, capped by the role as before.
-- New cards still follow their column (a card being created has no tags yet),
-- and moves still need an edit column.
-- A limited person may not remove a card tag when that leaves them without
-- edit access to the card, and may add only card tags whose own entry for
-- them is edit (or that have none). Rules and automations (nested triggers,
-- no user) are not checked.

CREATE OR REPLACE FUNCTION app.user_access(b uuid, u uuid, col uuid, card uuid)
RETURNS public.board_access
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  WITH r AS (SELECT app.user_board_role(b, u) AS role)
  SELECT CASE
    WHEN r.role IS NULL THEN 'none'::public.board_access
    WHEN r.role::text IN ('viewer', 'commenter') AND l.user_id IS NULL THEN 'read'::public.board_access
    WHEN r.role = 'owner' OR l.user_id IS NULL THEN 'edit'::public.board_access
    ELSE least(
      coalesce(
        (SELECT a.access FROM public.board_member_access a WHERE a.board_id = b AND a.user_id = u AND a.card_id = card),
        (SELECT max(a.access) FROM public.board_member_access a
         JOIN public.card_tags ct ON ct.tag_id = a.tag_id AND ct.card_id = card
         WHERE a.board_id = b AND a.user_id = u),
        (SELECT a.access FROM public.board_member_access a WHERE a.board_id = b AND a.user_id = u AND a.column_id = col),
        l.default_access),
      CASE WHEN r.role::text IN ('viewer', 'commenter') THEN 'read' ELSE 'edit' END::public.board_access)
  END
  FROM r LEFT JOIN public.board_member_limits l ON l.board_id = b AND l.user_id = u
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.limited_card_ids()
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT c.id
  FROM public.board_member_limits l
  JOIN public.cards c ON c.board_id = l.board_id
  LEFT JOIN public.board_member_access ka ON ka.board_id = l.board_id AND ka.user_id = l.user_id AND ka.card_id = c.id
  LEFT JOIN public.board_member_access co ON co.board_id = l.board_id AND co.user_id = l.user_id AND co.column_id = c.column_id
  LEFT JOIN LATERAL (
    SELECT max(ta.access) AS access
    FROM public.card_tags ct
    JOIN public.board_member_access ta ON ta.board_id = l.board_id AND ta.user_id = l.user_id AND ta.tag_id = ct.tag_id
    WHERE ct.card_id = c.id
  ) tg ON true
  WHERE l.user_id = app.current_user_id()
    AND app.user_board_role(l.board_id, l.user_id) IS DISTINCT FROM 'owner'
    AND coalesce(ka.access, tg.access, co.access, l.default_access) <> 'none'
$$;
--> statement-breakpoint
CREATE FUNCTION app.check_limited_tag_add() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF pg_trigger_depth() = 1 AND app.current_user_id() IS NOT NULL
     AND app.is_limited(NEW.board_id)
     AND NOT EXISTS (SELECT 1 FROM public.card_tags WHERE card_id = NEW.card_id AND tag_id = NEW.tag_id)
     AND EXISTS (SELECT 1 FROM public.board_member_access a
                 WHERE a.board_id = NEW.board_id AND a.user_id = app.current_user_id()
                   AND a.tag_id = NEW.tag_id AND a.access <> 'edit') THEN
    RAISE EXCEPTION 'cannot add that card tag' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER card_tags_check_limited_add BEFORE INSERT ON card_tags
FOR EACH ROW EXECUTE FUNCTION app.check_limited_tag_add();
--> statement-breakpoint
CREATE FUNCTION app.check_limited_tag_remove() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF pg_trigger_depth() = 1 AND app.current_user_id() IS NOT NULL
     AND app.is_limited(OLD.board_id)
     AND EXISTS (SELECT 1 FROM public.cards c
                 WHERE c.id = OLD.card_id AND c.deleted_at IS NULL
                   AND app.my_access(c.board_id, c.column_id, c.id) <> 'edit') THEN
    RAISE EXCEPTION 'cannot remove the card tag that gives you access' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER card_tags_check_limited_remove AFTER DELETE ON card_tags
FOR EACH ROW EXECUTE FUNCTION app.check_limited_tag_remove();
