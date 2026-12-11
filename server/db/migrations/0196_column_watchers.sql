CREATE TABLE "column_watchers" (
	"column_id" uuid NOT NULL,
	"board_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "column_watchers_column_id_user_id_pk" PRIMARY KEY("column_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "column_watch" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "column_watchers" ADD CONSTRAINT "column_watchers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "column_watchers" ADD CONSTRAINT "column_watchers_column_fk" FOREIGN KEY ("column_id","board_id") REFERENCES "public"."columns"("id","board_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "column_watchers_user_idx" ON "column_watchers" USING btree ("user_id","board_id");