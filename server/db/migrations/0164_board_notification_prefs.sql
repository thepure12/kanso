ALTER TABLE "board_notification_settings" ALTER COLUMN "level" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "board_notification_settings" ADD COLUMN "prefs" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "board_notification_settings" ADD COLUMN "notify_watching" boolean;