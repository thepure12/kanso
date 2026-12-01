import { and, eq, notInArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { priorities, type Card } from '#shared/types/board'
import { CARD_TITLE_MAX } from '#shared/cards'
import { STICKERS_MAX, stickerEmojis } from '#shared/stickers'

// Story points; the column is numeric(6, 2).
const estimate = z.number().min(0).max(9999)
const ids = z.array(z.uuid()).max(50).transform(ids => [...new Set(ids)])

const body = z.object({
  title: z.string().trim().min(1).max(CARD_TITLE_MAX).optional(),
  description: z.string().max(10_000).optional(),
  startDate: z.iso.date().nullable().optional(),
  dueDate: z.iso.date().nullable().optional(),
  priority: z.enum(priorities).nullable().optional(),
  estimate: estimate.nullable().optional(),
  // An image attachment of this card (checked by trigger), or null.
  coverAttachmentId: z.uuid().nullable().optional(),
  // Board and column automations leave the card alone.
  skipAutomations: z.boolean().optional(),
  // Hide the card from the board until this date (woken by the hourly task); null wakes it now.
  snoozedUntil: z.iso.date().nullable().optional(),
  // Emoji stickers on the card's front, in this order (replaces the whole list).
  stickers: z.array(z.enum(stickerEmojis)).max(STICKERS_MAX).transform(s => [...new Set(s)]).optional(),
  archived: z.boolean().optional(),
  // Mark the card complete (it stays in its column) or open again.
  completed: z.boolean().optional(),
  // Replace the card's whole tag / assignee set.
  tagIds: ids.optional(),
  assigneeIds: ids.optional(),
})

export default defineUserHandler(async (event, tx): Promise<Card> => {
  const { id } = await paramsValidated(event, uuidParam)
  const { tagIds, assigneeIds, archived, completed, ...patch } = await readValidated(event, body)
  const { cards, cardTags, cardAssignees } = schema
  // Always touches the row, so a tag-only change still proves edit rights (RLS) and bumps updated_at.
  const [row] = await tx.update(cards).set({
    ...patch,
    ...(archived !== undefined && { archivedAt: archived ? sql`coalesce(${cards.archivedAt}, now())` : null }),
    ...(completed !== undefined && { completedAt: completed ? sql`coalesce(${cards.completedAt}, now())` : null }),
    updatedAt: sql`now()`,
  }).where(eq(cards.id, id)).returning({ boardId: cards.boardId })
  if (!row) notFound('Card not found or not allowed')

  // Only the differences are written, so the activity log shows real changes.
  // Composite FKs reject tags from another board; the insert policy rejects non-members.
  // Adds go first: a limited person may swap the card tag that gives them
  // access for another one (the removal check sees the new tag).
  if (tagIds) {
    if (tagIds.length) await tx.insert(cardTags).values(tagIds.map(tagId => ({ cardId: id, tagId, boardId: row.boardId }))).onConflictDoNothing()
    await tx.delete(cardTags).where(and(eq(cardTags.cardId, id), tagIds.length ? notInArray(cardTags.tagId, tagIds) : undefined))
  }
  if (assigneeIds) {
    await tx.delete(cardAssignees).where(and(eq(cardAssignees.cardId, id), assigneeIds.length ? notInArray(cardAssignees.userId, assigneeIds) : undefined))
    if (assigneeIds.length) await tx.insert(cardAssignees).values(assigneeIds.map(userId => ({ cardId: id, userId, boardId: row.boardId }))).onConflictDoNothing()
  }

  const [card] = await loadCards(tx, sql`c.id = ${id}`)
  return card!
})
