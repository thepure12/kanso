ALTER TABLE "board_automations" DROP CONSTRAINT "board_automations_scope";--> statement-breakpoint
ALTER TABLE "board_automations" ADD COLUMN "reopen" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "board_automations" ADD CONSTRAINT "board_automations_reopen" CHECK (not "board_automations"."reopen" or "board_automations"."kind"::text = 'move_card');