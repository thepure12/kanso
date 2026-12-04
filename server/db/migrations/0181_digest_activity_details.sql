-- Board activity of a digest with details (user_digests.activity.details):
-- as app.my_board_activity (0174), plus `detail` on entries when asked: the
-- comment's text for `commented` (the person's newest comment on the card made
-- at most a minute before the entry: the entry is stamped by clock_timestamp(),
-- the comment by now(), and the activity row carries no comment id) and the card's
-- current description for `described`, plain text cut to 300 characters
-- (mentions as @Name, images as their name). Read under RLS like the rest.
-- A new overload, so the 4-argument form keeps working for other branches.
CREATE OR REPLACE FUNCTION app.my_board_activity(since timestamptz, board_ids uuid[], kinds text[], max_entries int, with_details boolean)
RETURNS TABLE(entries jsonb, total int)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public
AS $$
  WITH matched AS (
    SELECT a.id, a.board_id, b.name AS board_name, a.card_id, k.title, au.name AS actor_name, a.kind, a.data, a.created_at,
      CASE WHEN with_details THEN
        CASE a.kind::text
          WHEN 'commented' THEN (
            SELECT c.body FROM public.card_comments c
            WHERE c.card_id = a.card_id AND c.author_id = a.actor_id
              AND c.created_at <= a.created_at AND c.created_at > a.created_at - interval '1 minute'
            ORDER BY c.created_at DESC, c.id DESC LIMIT 1)
          WHEN 'described' THEN k.description
        END
      END AS raw_detail,
      count(*) OVER () AS total
    FROM public.card_activity a
    JOIN public.cards k ON k.id = a.card_id
    JOIN public.boards b ON b.id = a.board_id
    LEFT JOIN public.users au ON au.id = a.actor_id
    WHERE a.created_at > since
      AND b.archived_at IS NULL
      AND a.actor_id IS DISTINCT FROM app.current_user_id()
      AND (coalesce(cardinality(board_ids), 0) = 0 OR a.board_id = ANY (board_ids))
      AND (coalesce(cardinality(kinds), 0) = 0 OR a.kind::text = ANY (kinds))
      AND NOT (a.kind::text = 'reminder' AND a.data ? 'user_id')
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT greatest(max_entries, 0)
  ), detailed AS (
    SELECT m.*, nullif(btrim(regexp_replace(regexp_replace(regexp_replace(m.raw_detail,
      '!\[([^\]]*)\]\([^)]*\)', '[\1]', 'g'),
      '@\[([^\]]*)\]\(user:[0-9a-f-]{36}\)', '@\1', 'gi'),
      '\s+', ' ', 'g')), '') AS plain
    FROM matched m
  )
  SELECT
    coalesce(jsonb_agg(jsonb_build_object(
      'boardId', d.board_id, 'boardName', d.board_name, 'cardId', d.card_id, 'cardTitle', d.title,
      'actorName', d.actor_name, 'kind', d.kind, 'data', d.data, 'createdAt', d.created_at)
      || CASE WHEN d.plain IS NULL THEN '{}'::jsonb
        ELSE jsonb_build_object('detail', CASE WHEN length(d.plain) > 300 THEN left(d.plain, 299) || '…' ELSE d.plain END) END
      ORDER BY d.created_at, d.id), '[]'),
    coalesce(max(d.total), 0)::int
  FROM detailed d
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.my_board_activity(timestamptz, uuid[], text[], int, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.my_board_activity(timestamptz, uuid[], text[], int, boolean) TO kanban_app;
