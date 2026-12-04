-- Token usage that agents log on cards. Readers of the card read it; only bots
-- log it, as themselves, on cards they may edit (no update: delete and log
-- again); the bot that logged it or a board owner deletes it.

CREATE FUNCTION app.current_user_is_bot() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT coalesce((SELECT is_bot FROM public.users WHERE id = app.current_user_id()), false)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.current_user_is_bot() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.current_user_is_bot() TO kanban_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON card_token_usage TO kanban_app;
--> statement-breakpoint
ALTER TABLE card_token_usage ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY card_token_usage_select ON card_token_usage FOR SELECT TO kanban_app
  USING (board_id IN (SELECT app.readable_board_ids())
    AND (board_id NOT IN (SELECT app.limited_board_ids()) OR card_id IN (SELECT app.limited_card_ids())));
--> statement-breakpoint
CREATE POLICY card_token_usage_insert ON card_token_usage FOR INSERT TO kanban_app
  WITH CHECK (user_id = app.current_user_id() AND app.current_user_is_bot() AND app.can_edit_card(card_id));
--> statement-breakpoint
CREATE POLICY card_token_usage_delete ON card_token_usage FOR DELETE TO kanban_app
  USING ((app.board_role(board_id) = 'owner' AND NOT app.board_archived(board_id))
    OR (user_id = app.current_user_id() AND app.can_edit_card(card_id)));
--> statement-breakpoint
CREATE TRIGGER card_token_usage_notify AFTER INSERT OR DELETE ON card_token_usage
FOR EACH ROW EXECUTE FUNCTION app.notify_board_change('board_id');
