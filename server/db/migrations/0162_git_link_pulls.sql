ALTER TABLE "board_git_links" ADD COLUMN "import_pulls" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "board_git_links" ADD COLUMN "pull_column_id" uuid;--> statement-breakpoint
ALTER TABLE "card_git_issues" ADD COLUMN "is_pull" boolean DEFAULT false NOT NULL;