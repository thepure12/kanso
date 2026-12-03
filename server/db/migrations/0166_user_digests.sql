CREATE TABLE "user_digests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"send_time" text DEFAULT '07:00' NOT NULL,
	"time_zone" text NOT NULL,
	"weekdays" smallint[] DEFAULT '{1,2,3,4,5,6,7}' NOT NULL,
	"include_notifications" boolean DEFAULT true NOT NULL,
	"include_due" boolean DEFAULT true NOT NULL,
	"cards" jsonb,
	"active" boolean DEFAULT true NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_digests_name_length" CHECK (char_length("user_digests"."name") between 1 and 50),
	CONSTRAINT "user_digests_send_time" CHECK ("user_digests"."send_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "user_digests_weekdays" CHECK (cardinality("user_digests"."weekdays") between 1 and 7 and "user_digests"."weekdays" <@ '{1,2,3,4,5,6,7}'::smallint[]),
	CONSTRAINT "user_digests_cards_shape" CHECK ("user_digests"."cards" is null or (jsonb_typeof("user_digests"."cards") = 'object' and pg_column_size("user_digests"."cards") < 16384)),
	CONSTRAINT "user_digests_has_content" CHECK ("user_digests"."include_notifications" or "user_digests"."include_due" or "user_digests"."cards" is not null)
);
--> statement-breakpoint
ALTER TABLE "user_digests" ADD CONSTRAINT "user_digests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_digests_user_idx" ON "user_digests" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "user_digests_next_run_idx" ON "user_digests" USING btree ("next_run_at") WHERE "user_digests"."active";--> statement-breakpoint
CREATE UNIQUE INDEX "user_digests_name_unique" ON "user_digests" USING btree ("user_id",lower("name"));