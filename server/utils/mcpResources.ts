import { completable } from '@modelcontextprotocol/sdk/server/completable.js'
import { ResourceTemplate, type McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { ErrorCode, McpError, type GetPromptResult, type ReadResourceResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type { BoardDetail, CardDetail } from '#shared/types/board'
import type { MyWork } from '#shared/types/myWork'

/**
 * MCP resources and prompts of POST /api/mcp, next to the tools of
 * createMcpServer. They read the same REST routes as the tools, as the token's
 * user, so they see exactly what get_board, get_card and my_work see. The
 * endpoint is stateless, so there are no resource subscriptions.
 *
 * Resources:
 * - kanso://boards: the boards you can see (list_boards)
 * - kanso://boards/{boardId}: one board (get_board), listed per board
 * - kanso://boards/{boardId}/cards/{cardId}: one card (get_card)
 * - kanso://my-work: your cards (my_work)
 *
 * Prompts: triage_board {boardId, focus?} and standup {boardId?}; each embeds
 * the data it needs as a resource, so it also works for clients without tools.
 */

/** A GET of a REST route as the token's user (createMcpServer's `call`). */
export type McpGet = <T>(path: string) => Promise<T>

/** Spec code for an unknown resource (not in the SDK's ErrorCode). */
const RESOURCE_NOT_FOUND = -32002

const JSON_TYPE = 'application/json'

interface BoardSummary { id: string, name: string, role: string, teamId: string | null, archivedAt: string | null, starred: boolean }

export function boardsForAgent(boards: BoardSummary[]) {
  return boards.map(b => ({ id: b.id, name: b.name, role: b.role, teamId: b.teamId, archived: b.archivedAt !== null, starred: b.starred }))
}

/** get_card's view of a card, or null when it is not among the board's shown cards. */
export async function loadCardForAgent(get: McpGet, boardId: string, cardId: string) {
  const [board, detail] = await Promise.all([get<BoardDetail>(`/api/boards/${boardId}`), get<CardDetail>(`/api/cards/${cardId}`)])
  const card = board.cards.find(c => c.id === cardId)
  return card ? cardForAgent(board, card, detail) : null
}

/** API errors (ofetch) as JSON-RPC errors the client can show: 404 → resource not found. */
async function readOrThrow<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  }
  catch (err) {
    const { statusCode, statusMessage, data } = err as { statusCode?: number, statusMessage?: string, data?: { statusMessage?: string, message?: string } }
    if (!statusCode) throw err
    const message = `${statusCode} ${data?.statusMessage ?? data?.message ?? statusMessage ?? 'Request failed'}`
    throw new McpError(statusCode === 404 ? RESOURCE_NOT_FOUND : statusCode < 500 ? ErrorCode.InvalidParams : ErrorCode.InternalError, message)
  }
}

function jsonResource(uri: string, value: unknown): ReadResourceResult {
  return { contents: [{ uri, mimeType: JSON_TYPE, text: JSON.stringify(value) }] }
}

/** One variable of a URI template match (always a single value for these templates). */
function variable(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? ''
}

export const boardUri = (boardId: string) => `kanso://boards/${boardId}`
export const cardUri = (boardId: string, cardId: string) => `kanso://boards/${boardId}/cards/${cardId}`

export function registerResourcesAndPrompts(server: McpServer, get: McpGet) {
  const listBoards = async () => boardsForAgent(await get<BoardSummary[]>('/api/boards'))

  /** Board ids whose id or name starts with (or name contains) what was typed, for prompt argument completion. */
  async function completeBoardId(value: string | undefined) {
    const needle = (value ?? '').trim().toLowerCase()
    const boards = (await listBoards().catch(() => [])).filter(b => !b.archived)
    return boards
      .filter(b => !needle || b.id.startsWith(needle) || b.name.toLowerCase().includes(needle))
      .slice(0, 100)
      .map(b => b.id)
  }

  server.registerResource('boards', 'kanso://boards', {
    title: 'Boards',
    description: 'The boards you can see, with your role and whether they are archived or starred.',
    mimeType: JSON_TYPE,
  }, uri => readOrThrow(async () => jsonResource(uri.href, await listBoards())))

  server.registerResource('board', new ResourceTemplate('kanso://boards/{boardId}', {
    list: () => readOrThrow(async () => ({
      resources: (await listBoards()).map(b => ({
        uri: boardUri(b.id),
        name: b.name,
        title: b.name,
        description: `Board "${b.name}" (${b.role}${b.archived ? ', archived' : ''}): columns with their cards, tags, members, fields and rules`,
        mimeType: JSON_TYPE,
      })),
    })),
    complete: { boardId: completeBoardId },
  }), {
    title: 'Board',
    description: 'A board with its columns in order (cards in each), tags, members, fields, templates, buttons, views, automations and rules, as get_board returns it.',
    mimeType: JSON_TYPE,
  }, (uri, vars) => readOrThrow(async () => jsonResource(uri.href, boardForAgent(await get<BoardDetail>(`/api/boards/${variable(vars.boardId)}`)))))

  server.registerResource('card', new ResourceTemplate('kanso://boards/{boardId}/cards/{cardId}', { list: undefined }), {
    title: 'Card',
    description: 'One card with description, checklists, comments, links, attachments, time and recent activity, as get_card returns it.',
    mimeType: JSON_TYPE,
  }, (uri, vars) => readOrThrow(async () => {
    const card = await loadCardForAgent(get, variable(vars.boardId), variable(vars.cardId))
    if (!card) throw new McpError(RESOURCE_NOT_FOUND, '404 Card not found on this board (archived, snoozed and template cards are not shown)')
    return jsonResource(uri.href, card)
  }))

  server.registerResource('my-work', 'kanso://my-work', {
    title: 'My work',
    description: 'Open cards on all boards assigned to you or watched by you, soonest due first, with assigned/watching/done flags.',
    mimeType: JSON_TYPE,
  }, uri => readOrThrow(async () => jsonResource(uri.href, await get<MyWork>('/api/my-work'))))

  server.registerPrompt('triage_board', {
    title: 'Triage a board',
    description: 'Review a board and propose what to fix: cards missing an owner, date or priority, overdue, blocked or stale cards, full columns and duplicates.',
    argsSchema: {
      boardId: completable(z.string().describe('Board id (see list_boards or the kanso://boards resource)'), completeBoardId),
      focus: z.string().optional().describe('Optional: what to look at in particular, e.g. a column, a person or "bugs"'),
    },
  }, ({ boardId, focus }) => readOrThrow(async (): Promise<GetPromptResult> => {
    const board = boardForAgent(await get<BoardDetail>(`/api/boards/${boardId.trim()}`))
    return {
      description: `Triage of the board "${board.name}"`,
      messages: [
        { role: 'user', content: { type: 'resource', resource: { uri: boardUri(board.id), mimeType: JSON_TYPE, text: JSON.stringify(board) } } },
        { role: 'user', content: { type: 'text', text: triageText(board.name, focus) } },
      ],
    }
  }))

  server.registerPrompt('standup', {
    title: 'Write a standup',
    description: 'Write a short standup update from your cards: what is done, what you are working on, what is next and what blocks you.',
    argsSchema: {
      boardId: completable(z.string().optional().describe('Optional: only cards of this board'), completeBoardId),
    },
  }, ({ boardId }) => readOrThrow(async (): Promise<GetPromptResult> => {
    const work = await get<MyWork>('/api/my-work')
    const only = boardId?.trim()
    const cards = only ? work.cards.filter(c => c.boardId === only) : work.cards
    const boardName = only ? (cards[0]?.boardName ?? (await get<BoardDetail>(`/api/boards/${only}`)).name) : null
    return {
      description: boardName ? `Standup from your cards on "${boardName}"` : 'Standup from your cards',
      messages: [
        { role: 'user', content: { type: 'resource', resource: { uri: 'kanso://my-work', mimeType: JSON_TYPE, text: JSON.stringify({ cards }) } } },
        { role: 'user', content: { type: 'text', text: standupText(boardName) } },
      ],
    }
  }))
}

const today = () => new Date().toISOString().slice(0, 10)

export function triageText(boardName: string, focus?: string): string {
  return [
    `Triage the Kanso board "${boardName}" (attached as JSON; the last column counts as done). Today is ${today()}.`,
    focus?.trim() ? `Focus on: ${focus.trim()}.` : '',
    '',
    'Look for:',
    '- open cards without an assignee, a due date or a priority',
    '- overdue cards and cards due within the next 3 days',
    '- blocked cards (`blocked`) and what blocks them',
    '- columns over their WIP limit',
    '- cards that look like duplicates of each other, or too big and worth splitting',
    '- cards with unclear titles or no description',
    '',
    'Answer with a short summary, then a numbered list of proposed changes (card title, what to change and why), most important first.',
    'Use get_card when a card needs a closer look. Do not change anything until I confirm; then use the write tools (update_card, move_card, bulk_update_cards, link_cards, add_comment).',
  ].filter((line, i, all) => line !== '' || all[i - 1] !== '').join('\n')
}

export function standupText(boardName: string | null): string {
  return [
    `Write my standup update from my cards${boardName ? ` on the board "${boardName}"` : ''} (attached as JSON). Today is ${today()}.`,
    '`assigned` cards are mine, `watching` ones I only follow; `done` means complete or in the board\'s last column.',
    '',
    'Use these sections, one line per card (title and board), and leave out empty ones:',
    '- Done: done cards',
    '- Doing: open cards assigned to me that have started (a start date in the past, or a column that looks like work in progress)',
    '- Next: open cards assigned to me due soonest, at most 5',
    '- Blockers: overdue cards, and cards that look blocked (use get_card for their links and latest comments when unsure)',
    '',
    'Mention open checklist items assigned to me under their card. Keep it short enough to read aloud in a minute.',
  ].join('\n')
}
