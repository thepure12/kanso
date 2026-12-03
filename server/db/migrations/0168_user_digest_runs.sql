CREATE TABLE "user_digest_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"digest_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"emailed" boolean DEFAULT false NOT NULL,
	"content" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_digests" ADD COLUMN "send_email" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "user_digest_runs" ADD CONSTRAINT "user_digest_runs_digest_id_user_digests_id_fk" FOREIGN KEY ("digest_id") REFERENCES "public"."user_digests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_digest_runs" ADD CONSTRAINT "user_digest_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_digest_runs_digest_idx" ON "user_digest_runs" USING btree ("digest_id","created_at");--> statement-breakpoint
CREATE INDEX "user_digest_runs_user_idx" ON "user_digest_runs" USING btree ("user_id");