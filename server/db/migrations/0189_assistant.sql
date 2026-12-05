CREATE TABLE "user_assistant_credentials" (
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"kind" text DEFAULT 'api_key' NOT NULL,
	"secret_enc" text NOT NULL,
	"secret_hint" text DEFAULT '' NOT NULL,
	"model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_assistant_credentials_user_id_provider_pk" PRIMARY KEY("user_id","provider"),
	CONSTRAINT "user_assistant_credentials_provider_known" CHECK ("user_assistant_credentials"."provider" in ('anthropic')),
	CONSTRAINT "user_assistant_credentials_kind_known" CHECK ("user_assistant_credentials"."kind" in ('api_key')),
	CONSTRAINT "user_assistant_credentials_model_length" CHECK (char_length("user_assistant_credentials"."model") between 1 and 100),
	CONSTRAINT "user_assistant_credentials_hint_length" CHECK (char_length("user_assistant_credentials"."secret_hint") <= 8)
);
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "assistant_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "user_assistant_credentials" ADD CONSTRAINT "user_assistant_credentials_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;