-- More personal looks (shared/uiStyle.ts): depth (shown as "Soft"), raised, paper, glass.
ALTER TABLE users DROP CONSTRAINT users_ui_style_check;
--> statement-breakpoint
ALTER TABLE users ADD CONSTRAINT users_ui_style_check CHECK (ui_style IN ('flat', 'depth', 'raised', 'paper', 'glass'));
