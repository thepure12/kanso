-- Due soon in digests leaves out completed cards (cards.completed_at, 0134)
-- and the checklist items on them, as the bell's due soon list does.
-- As in 0170, plus `k.completed_at IS NULL` in both due queries.
CREATE OR REPLACE FUNCTION app.digest_sections(uid uuid, prev timestamptz, include_notifications boolean, include_due boolean, send_email boolean)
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
        AND b.archived_at IS NULL
        AND app.is_member(n.board_id, u.id)
        AND app.user_access(k.board_id, u.id, k.column_id, k.id) <> 'none'
        AND app.notify_on(app.merge_notification_prefs(u.notification_prefs, s.prefs), app.notification_event(a.kind::text, a.data, u.id), CASE WHEN send_email THEN 'email' ELSE 'inbox' END)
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
