CREATE TABLE "board_access_group_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"board_id" uuid NOT NULL,
	"column_id" uuid,
	"card_id" uuid,
	"access" "board_access" NOT NULL,
	CONSTRAINT "board_access_group_entries_target" CHECK (num_nonnulls("board_access_group_entries"."column_id", "board_access_group_entries"."card_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "board_access_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"board_id" uuid NOT NULL,
	"name" text NOT NULL,
	"default_access" "board_access" DEFAULT 'none' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "board_access_groups_id_board_id_unique" UNIQUE("id","board_id"),
	CONSTRAINT "board_access_groups_name_length" CHECK (char_length("board_access_groups"."name") between 1 and 50)
);
--> statement-breakpoint
ALTER TABLE "board_member_limits" ADD COLUMN "group_id" uuid;--> statement-breakpoint
ALTER TABLE "board_access_group_entries" ADD CONSTRAINT "board_access_group_entries_group_fk" FOREIGN KEY ("group_id","board_id") REFERENCES "public"."board_access_groups"("id","board_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_access_group_entries" ADD CONSTRAINT "board_access_group_entries_column_fk" FOREIGN KEY ("column_id","board_id") REFERENCES "public"."columns"("id","board_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_access_group_entries" ADD CONSTRAINT "board_access_group_entries_card_fk" FOREIGN KEY ("card_id","board_id") REFERENCES "public"."cards"("id","board_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_access_groups" ADD CONSTRAINT "board_access_groups_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "board_access_group_entries_column_unique" ON "board_access_group_entries" USING btree ("group_id","column_id") WHERE "board_access_group_entries"."column_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "board_access_group_entries_card_unique" ON "board_access_group_entries" USING btree ("group_id","card_id") WHERE "board_access_group_entries"."card_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "board_access_groups_name_unique" ON "board_access_groups" USING btree ("board_id",lower("name"));