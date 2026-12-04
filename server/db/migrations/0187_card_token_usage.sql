CREATE TABLE "card_token_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"card_id" uuid NOT NULL,
	"board_id" uuid NOT NULL,
	"user_id" uuid,
	"model" text,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL,
	"cost_usd" numeric(12, 6),
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "card_token_usage_tokens_range" CHECK ("card_token_usage"."input_tokens" >= 0 and "card_token_usage"."output_tokens" >= 0 and "card_token_usage"."cache_read_tokens" >= 0 and "card_token_usage"."cache_write_tokens" >= 0),
	CONSTRAINT "card_token_usage_cost_range" CHECK ("card_token_usage"."cost_usd" >= 0),
	CONSTRAINT "card_token_usage_model_length" CHECK (char_length("card_token_usage"."model") between 1 and 100),
	CONSTRAINT "card_token_usage_note_length" CHECK (char_length("card_token_usage"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "card_token_usage" ADD CONSTRAINT "card_token_usage_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_token_usage" ADD CONSTRAINT "card_token_usage_card_board_fk" FOREIGN KEY ("card_id","board_id") REFERENCES "public"."cards"("id","board_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "card_token_usage_card_idx" ON "card_token_usage" USING btree ("card_id");