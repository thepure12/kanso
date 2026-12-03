-- users.ui_style: personal look of the app (shared/uiStyle.ts; null = flat).
-- Self-service like locale: the users_update policy limits writes to one's own row.
GRANT SELECT (ui_style), UPDATE (ui_style) ON users TO kanban_app;
--> statement-breakpoint
ALTER TABLE users ADD CONSTRAINT users_ui_style_check CHECK (ui_style IN ('flat', 'depth'));
