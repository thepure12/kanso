ALTER TABLE "user_digests" ADD COLUMN IF NOT EXISTS "notification_board_ids" uuid[];--> statement-breakpoint
ALTER TABLE "user_digests" DROP CONSTRAINT IF EXISTS "user_digests_notification_boards";--> statement-breakpoint
ALTER TABLE "user_digests" ADD CONSTRAINT "user_digests_notification_boards" CHECK ("user_digests"."notification_board_ids" is null or cardinality("user_digests"."notification_board_ids") between 1 and 200);
