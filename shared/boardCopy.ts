import { z } from 'zod'

/** Parts of a board a copy can take along (`app.copy_board_with`); columns always come. */
export const boardCopyParts = [
  'cards', 'templates', 'assignees', 'checklists',
  'tags', 'fields', 'columnGroups', 'assigneeGroups', 'buttons', 'columnRules',
  'appearance', 'members',
] as const
export type BoardCopyPart = typeof boardCopyParts[number]
export type BoardCopyInclude = Record<BoardCopyPart, boolean>

/** What a copy takes when nothing is said: everything but the members. */
export const defaultBoardCopyInclude: BoardCopyInclude = {
  cards: true, templates: true, assignees: true, checklists: true,
  tags: true, fields: true, columnGroups: true, assigneeGroups: true, buttons: true, columnRules: true,
  appearance: true, members: false,
}

/** Parts that only make sense with another one (the copy drops them along with it). */
export const boardCopyNeeds: Partial<Record<BoardCopyPart, BoardCopyPart[]>> = {
  assignees: ['cards', 'templates'],
  checklists: ['cards', 'templates'],
}

export const boardCopyIncludeSchema = z.object(
  Object.fromEntries(boardCopyParts.map(p => [p, z.boolean().optional()])) as Record<BoardCopyPart, z.ZodOptional<z.ZodBoolean>>,
).strict()
