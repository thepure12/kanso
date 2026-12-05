-- Built-in AI assistant. Each person keeps their own credentials per provider:
-- own rows only, and kanban_app never reads the sealed secret, which
-- app.my_assistant_secret hands back to its owner for a chat request. Admins
-- turn the feature off for the instance (instance_settings.assistant_enabled),
-- which everyone reads through app.assistant_enabled.

GRANT SELECT (user_id, provider, kind, secret_hint, model, created_at, updated_at) ON user_assistant_credentials TO kanban_app;
--> statement-breakpoint
GRANT INSERT (user_id, provider, kind, secret_enc, secret_hint, model) ON user_assistant_credentials TO kanban_app;
--> statement-breakpoint
GRANT UPDATE (kind, secret_enc, secret_hint, model, updated_at) ON user_assistant_credentials TO kanban_app;
--> statement-breakpoint
GRANT DELETE ON user_assistant_credentials TO kanban_app;
--> statement-breakpoint
ALTER TABLE user_assistant_credentials ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY user_assistant_credentials_select ON user_assistant_credentials FOR SELECT TO kanban_app
  USING (user_id = app.current_user_id());
--> statement-breakpoint
-- Bots have no use for it (the assistant is cookie only) and never get a row.
CREATE POLICY user_assistant_credentials_insert ON user_assistant_credentials FOR INSERT TO kanban_app
  WITH CHECK (user_id = app.current_user_id() AND NOT app.current_user_is_bot());
--> statement-breakpoint
CREATE POLICY user_assistant_credentials_update ON user_assistant_credentials FOR UPDATE TO kanban_app
  USING (user_id = app.current_user_id())
  WITH CHECK (user_id = app.current_user_id());
--> statement-breakpoint
CREATE POLICY user_assistant_credentials_delete ON user_assistant_credentials FOR DELETE TO kanban_app
  USING (user_id = app.current_user_id());
--> statement-breakpoint

CREATE FUNCTION app.my_assistant_secret(p text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT c.secret_enc FROM public.user_assistant_credentials c
  WHERE c.user_id = app.current_user_id() AND c.provider = p
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.my_assistant_secret(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.my_assistant_secret(text) TO kanban_app;
--> statement-breakpoint

CREATE FUNCTION app.assistant_enabled() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT coalesce((SELECT assistant_enabled FROM public.instance_settings), true)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.assistant_enabled() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.assistant_enabled() TO kanban_app;
--> statement-breakpoint
GRANT UPDATE (assistant_enabled) ON instance_settings TO kanban_app;
