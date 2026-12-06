-- The built-in assistant works only on boards whose owners turned it on
-- (boards.assistant_enabled, off by default). boards_update already admits
-- only effective owners of unarchived boards, so a column grant is enough.
-- Everyone who can see the board sees the setting.
GRANT UPDATE (assistant_enabled) ON boards TO kanban_app;
--> statement-breakpoint

-- Requests made by the assistant's tools (x-client-id 'assistant') call this
-- first: it limits the transaction to the visible boards with the assistant
-- on, through the same setting as a board-limited API token
-- (app.token_boards), so app.board_role, app.readable_board_ids and every
-- policy built on them follow. SECURITY INVOKER: the board list is read under
-- RLS, so it never widens an existing limit. No boards = an empty list, which
-- admits none. Sending the header only ever narrows what a person reaches.
CREATE FUNCTION app.limit_to_assistant_boards() RETURNS void
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public
AS $$
  SELECT set_config('app.token_boards', (SELECT coalesce(array_agg(id), '{}')::text FROM public.boards WHERE assistant_enabled), true);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.limit_to_assistant_boards() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.limit_to_assistant_boards() TO kanban_app;
