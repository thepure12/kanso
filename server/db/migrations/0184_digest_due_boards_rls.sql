-- Due soon in digests limited to some boards (user_digests.due_board_ids,
-- 0183; empty = every board). The user changes it like the other settings;
-- the run filters the due list by it (digestRunContent, server/utils/digests.ts).
ALTER TABLE user_digests ADD CONSTRAINT user_digests_due_board_ids_size CHECK (cardinality(due_board_ids) <= 200);
--> statement-breakpoint
GRANT UPDATE (due_board_ids) ON user_digests TO kanban_app;
