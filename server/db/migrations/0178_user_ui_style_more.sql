-- Five more personal looks (shared/uiStyle.ts): embossed, outlined, floating, neon, retro.
ALTER TABLE users DROP CONSTRAINT users_ui_style_check;
--> statement-breakpoint
ALTER TABLE users ADD CONSTRAINT users_ui_style_check CHECK (ui_style IN ('flat', 'depth', 'raised', 'paper', 'glass', 'embossed', 'outlined', 'floating', 'neon', 'retro'));
