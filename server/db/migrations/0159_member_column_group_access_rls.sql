-- Per-member access by column tag (0158): board_member_access rows may name a
-- column group ("column tag" in the UI). A column without its own entry
-- follows the most generous entry among its column tags, else default_access.
-- So a card's access is: card entry, else the most generous of its card tags,
-- else its column's entry, else the most generous of its column's column
-- tags, else default_access, capped by the role as before. New cards and moves
-- follow the column the same way.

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
        (SELECT max(a.access) FROM public.board_member_access a
         JOIN public.column_group_members m ON m.group_id = a.column_group_id AND m.column_id = col
         WHERE a.board_id = b AND a.user_id = u),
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
  WITH lim AS (
    SELECT l.board_id, l.user_id, l.default_access
    FROM public.board_member_limits l
    WHERE l.user_id = app.current_user_id()
      AND app.user_board_role(l.board_id, l.user_id) IS DISTINCT FROM 'owner'
  ), col AS (
    -- Each column's access on those boards: own entry, else column tags, else default.
    SELECT k.id, coalesce(co.access, grp.access, lim.default_access) AS access
    FROM lim
    JOIN public.columns k ON k.board_id = lim.board_id
    LEFT JOIN public.board_member_access co ON co.board_id = lim.board_id AND co.user_id = lim.user_id AND co.column_id = k.id
    LEFT JOIN LATERAL (
      SELECT max(ga.access) AS access
      FROM public.column_group_members m
      JOIN public.board_member_access ga ON ga.board_id = lim.board_id AND ga.user_id = lim.user_id AND ga.column_group_id = m.group_id
      WHERE m.column_id = k.id
    ) grp ON true
  )
  SELECT c.id
  FROM lim
  JOIN public.cards c ON c.board_id = lim.board_id
  JOIN col ON col.id = c.column_id
  LEFT JOIN public.board_member_access ka ON ka.board_id = lim.board_id AND ka.user_id = lim.user_id AND ka.card_id = c.id
  LEFT JOIN LATERAL (
    SELECT max(ta.access) AS access
    FROM public.card_tags ct
    JOIN public.board_member_access ta ON ta.board_id = lim.board_id AND ta.user_id = lim.user_id AND ta.tag_id = ct.tag_id
    WHERE ct.card_id = c.id
  ) tg ON true
  WHERE coalesce(ka.access, tg.access, col.access) <> 'none'
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.limited_column_ids()
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT k.id
  FROM public.board_member_limits l
  JOIN public.columns k ON k.board_id = l.board_id
  LEFT JOIN public.board_member_access co ON co.board_id = l.board_id AND co.user_id = l.user_id AND co.column_id = k.id
  LEFT JOIN LATERAL (
    SELECT max(ga.access) AS access
    FROM public.column_group_members m
    JOIN public.board_member_access ga ON ga.board_id = l.board_id AND ga.user_id = l.user_id AND ga.column_group_id = m.group_id
    WHERE m.column_id = k.id
  ) grp ON true
  WHERE l.user_id = app.current_user_id()
    AND app.user_board_role(l.board_id, l.user_id) IS DISTINCT FROM 'owner'
    AND coalesce(co.access, grp.access, l.default_access) <> 'none'
  UNION
  SELECT c.column_id FROM public.cards c
  WHERE c.deleted_at IS NULL AND c.id IN (SELECT app.limited_card_ids())
$$;
