import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import {
  AGENT_RULE_INSTRUCTIONS_MAX, AGENT_RULE_NAME_MAX, AGENT_RULE_SETTLE_MAX, agentRuleComments, agentRuleEvents, boardAutomationKinds, boardRuleEvents,
  cardLinkKinds, columnRuleKinds, fieldKinds, priorities, recurrenceRules, scheduledCardActionKinds, type AgentRule, type Attachment, type BoardActivity, type BoardActivityPage, type BoardDetail, type ColumnRule, type FieldOption, type SavedView,
  type TeamDetail, type TeamMember, type TeamSummary,
} from '#shared/types/board'
import { boardViews, dueFilters, savedViewName, type BoardView, type SavedViewConfig } from '#shared/savedViews'
import { boardAccents } from '#shared/boardAccents'
import { boardCopyIncludeSchema, boardCopyParts } from '#shared/boardCopy'
import { importFormats } from '#shared/import'
import { boardTemplates } from '#shared/boardTemplates'
import { CARD_TITLE_MAX } from '#shared/cards'
import { COLUMN_DESCRIPTION_MAX } from '#shared/columns'
import { reactionEmojis } from '#shared/reactions'
import { STICKERS_MAX, stickerEmojis } from '#shared/stickers'

/**
 * The MCP server behind POST /api/mcp. Every tool is a call to an existing REST
 * route as the token's user (same Authorization header), so validation, the
 * token route allowlist and scope check, RLS, activity, notifications,
 * webhooks and live board updates all apply unchanged. No permission logic
 * here: a new tool wraps a route that tokens may already call.
 */

export interface McpCaller {
  /** Authorization header of the MCP request (a Bearer API token). */
  authorization?: string
  /** Or the session cookie: the built-in assistant calls the tools as the signed-in person. */
  cookie?: string
  /** x-client-id of the calls (default `mcp`). */
  clientId?: string
  /** Client IP, forwarded so per-IP rate limits see the agent and not the server. */
  ip: string
  /** Whether the token has the write scope; write tools are only listed then. */
  canWrite: boolean
}

type Query = Record<string, string | undefined>

const instructions = `Kanso is a kanban app. Typical flow: list_boards, then get_board for its columns, cards, tags,
members and fields (ids needed by the write tools), then get_card for one card's description, checklist, comments
and links. Use search to find cards by text across boards and my_work for cards assigned to or watched by you.
Board structure: columns, card tags (labels on cards), column tags (named sets of columns that filter the board view),
saved views (named view + filter presets people pick in the toolbar), buttons (workflows the board's people defined;
run_button runs one instead of chaining its steps by hand),
time-based automations, event rules and agent rules (which bot works on which cards, list_agent_rules for their
instructions); get_board lists them with their ids and colours.
Everything runs as the token's user: you only see and change what they can. Dates are YYYY-MM-DD.
To do many things at once (e.g. create dozens of cards with checklists), send them as one batch call instead of one call each.
Boards, cards and your work are also resources (kanso://boards, kanso://boards/{boardId}, kanso://boards/{boardId}/cards/{cardId},
kanso://my-work), and the prompts triage_board and standup start those tasks.`

const id = z.uuid()
/** Most board_activity entries per call (several route pages). */
const ACTIVITY_FEED_MAX = 500
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/).describe('#rrggbb')
/** Default for a new card tag when the agent picks no colour (slate). */
const DEFAULT_TAG_COLOR = '#64748b'

const agentRuleHelp = 'Agent rules are followed by `kanso agent run --board <id>` started with the bot\'s token; the database only stores them. '
  + 'Events: card_created, card_moved, tag_added, assigned (the bot was assigned), mentioned (the bot was mentioned in a comment).'

/** Upload limit of POST /api/cards/:id/attachments. */
const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024
/** Largest image get_attachment returns as image content (the Claude API's limit per image). */
const IMAGE_MAX_BYTES = 5 * 1024 * 1024
/** Text get_attachment returns per call by default, and at most. */
const TEXT_DEFAULT_CHARS = 100_000
const TEXT_MAX_CHARS = 1_000_000
/** Export text export_board returns per call by default (more is paged with offset). */
const EXPORT_DEFAULT_CHARS = 200_000

const limitedNote = 'Board, team and bot tokens cannot create boards (403); this needs a person\'s own token without a board limit.'

/** A tool result with its own content parts (e.g. an image), returned by run as it is. */
class RawResult {
  constructor(readonly result: CallToolResult) {}
}

/** A failure the agent should read, e.g. a lookup that came back empty. */
class ToolError extends Error {}

interface ApiError { statusCode?: number, statusMessage?: string, data?: { statusMessage?: string, message?: string, data?: unknown } }

export function createMcpServer(caller: McpCaller): McpServer {
  return buildMcpServer(caller).server
}

function buildMcpServer(caller: McpCaller): { server: McpServer, registry: Registry } {
  const server = new McpServer({ name: 'kanso', version: '1.0.0' }, { instructions })
  const callerHeaders: Record<string, string> = {
    ...(caller.authorization ? { authorization: caller.authorization } : {}),
    ...(caller.cookie ? { cookie: caller.cookie } : {}),
    'x-forwarded-for': caller.ip,
    'x-client-id': caller.clientId ?? 'mcp',
  }

  async function call<T>(path: string, init: { method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', body?: unknown, query?: Query } = {}): Promise<T> {
    return await $fetch<T>(path, {
      method: init.method ?? 'GET',
      body: init.body as Record<string, unknown> | undefined,
      query: init.query,
      headers: callerHeaders,
    })
  }

  /** Runs a tool body; API errors become tool errors the agent can read and recover from. */
  async function run(fn: () => Promise<unknown>): Promise<CallToolResult> {
    try {
      const result = await fn()
      if (result instanceof RawResult) return result.result
      return { content: [{ type: 'text', text: result === undefined ? 'OK' : JSON.stringify(result) }] }
    }
    catch (err) {
      if (err instanceof ToolError) return { isError: true, content: [{ type: 'text', text: err.message }] }
      // ofetch errors of the inner API call: status and message (and zod issues) for the agent.
      const { statusCode, statusMessage, data } = err as ApiError
      if (!statusCode) throw err
      const message = data?.statusMessage ?? data?.message ?? statusMessage ?? 'Request failed'
      const details = data?.data ? ` ${JSON.stringify(data.data)}` : ''
      return { isError: true, content: [{ type: 'text', text: `${statusCode} ${message}${details}` }] }
    }
  }

  /** Every registered tool's input shape and callback, so batch can run them in-process. */
  const registry: Registry = new Map()
  const registerTool = server.registerTool.bind(server)
  server.registerTool = ((name: string, config: { inputSchema?: z.ZodRawShape, description?: string, annotations?: ToolAnnotations }, callback: (...args: unknown[]) => Promise<CallToolResult>) => {
    registry.set(name, { shape: config.inputSchema, description: config.description, annotations: config.annotations, callback })
    return registerTool(name, config as never, callback as never)
  }) as typeof server.registerTool

  const read = { readOnlyHint: true, openWorldHint: false } as const
  const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const

  server.registerTool('list_boards', {
    description: 'Boards you can see, with your role (viewer, commenter, editor, owner) and whether they are archived.',
    annotations: read,
  }, () => run(async () => boardsForAgent(await call('/api/boards'))))

  server.registerTool('export_board', {
    description: 'Export a board as the app\'s JSON export (columns with rules, card tags, column tags, assignee groups, fields, cards with checklists, '
      + 'comments, assignees by email and field values, card links; no attachment contents) or as a CSV of its cards. import_board takes the JSON back. '
      + `Returns the export itself when it fits in maxChars; larger ones come as text pages (\`text\`, \`length\`, \`nextOffset\` while there is more).`,
    inputSchema: {
      boardId: id,
      format: z.enum(['json', 'csv']).optional().describe('Default json'),
      offset: z.number().int().min(0).optional(),
      maxChars: z.number().int().min(1).max(TEXT_MAX_CHARS).optional().describe(`Default ${EXPORT_DEFAULT_CHARS}`),
    },
    annotations: read,
  }, ({ boardId, format, offset, maxChars }) => run(async () => {
    const raw = await $fetch<string>(`/api/boards/${boardId}/export`, {
      query: { format: format ?? 'json' },
      responseType: 'text',
      headers: callerHeaders,
    })
    return exportPage(format === 'csv' ? raw : JSON.stringify(JSON.parse(raw)), format ?? 'json', offset ?? 0, maxChars ?? EXPORT_DEFAULT_CHARS)
  }))

  server.registerTool('get_board', {
    description: 'A board with its columns in order (cards in each, in order), tags, members, custom fields, card templates, buttons, saved views, automations, rules and agent rules (without instructions). The last column counts as done.',
    inputSchema: { boardId: id },
    annotations: read,
  }, ({ boardId }) => run(async () => boardForAgent(await call<BoardDetail>(`/api/boards/${boardId}`))))

  server.registerTool('get_card', {
    description: 'One card with description, checklist, comments, links, attachments, time entries (with their total in minutes), your own reminders and recent activity.',
    inputSchema: { boardId: id, cardId: id },
    annotations: read,
  }, ({ boardId, cardId }) => run(async () => {
    const card = await loadCardForAgent(call, boardId, cardId)
    if (!card) throw new ToolError('404 Card not found on this board (archived, snoozed and template cards are not shown; see list_archived and list_snoozed)')
    return card
  }))

  /** Adds the column title to each card of a snoozed or archived list (those cards are not in get_board). */
  async function withColumns<T extends { columnId: string }>(boardId: string, path: string) {
    const [board, cards] = await Promise.all([call<BoardDetail>(`/api/boards/${boardId}`), call<T[]>(path)])
    const titles = new Map(board.columns.map(c => [c.id, c.title]))
    return cards.map(c => ({ ...c, column: titles.get(c.columnId) ?? null }))
  }

  server.registerTool('list_snoozed', {
    description: 'A board\'s snoozed cards (hidden from get_board until their snoozedUntil date), the next to wake first. '
      + 'To wake one now, call update_card with snoozedUntil: null.',
    inputSchema: { boardId: id },
    annotations: read,
  }, ({ boardId }) => run(() => withColumns(boardId, `/api/boards/${boardId}/snoozed`)))

  server.registerTool('list_archived', {
    description: 'A board\'s archived cards (not in get_board), most recently archived first. '
      + 'To unarchive one, call update_card with archived: false; it goes back to its column.',
    inputSchema: { boardId: id },
    annotations: read,
  }, ({ boardId }) => run(() => withColumns(boardId, `/api/boards/${boardId}/archived`)))

  server.registerTool('board_activity', {
    description: 'A board\'s card activity, newest first: when, who, which card and what happened as one sentence '
      + '(e.g. "moved this card from To do to Done"). Pass since (a date or ISO time) for everything after it, '
      + 'e.g. "what changed since yesterday"; up to limit entries. nextCursor, when not null, is the before for the next page.',
    inputSchema: {
      boardId: id,
      since: z.union([z.iso.date(), z.iso.datetime({ offset: true })]).optional().describe('YYYY-MM-DD (start of that day, UTC) or an ISO time'),
      before: z.string().min(1).max(200).optional().describe('nextCursor of an earlier call'),
      limit: z.number().int().min(1).max(ACTIVITY_FEED_MAX).optional().describe(`default 50, at most ${ACTIVITY_FEED_MAX}`),
    },
    annotations: read,
  }, ({ boardId, since, before, limit = 50 }) => run(async () => {
    const after = since ? Date.parse(since.length === 10 ? `${since}T00:00:00Z` : since) : null
    const items: BoardActivity[] = []
    let cursor = before
    // The route pages by 100 at most; follow its cursor until limit or since is reached.
    while (items.length < limit) {
      const page = await call<BoardActivityPage>(`/api/boards/${boardId}/activity`, { query: { before: cursor, limit: String(Math.min(100, limit - items.length)) } })
      const fresh = after === null ? page.items : page.items.filter(a => Date.parse(a.createdAt) > after)
      items.push(...fresh)
      cursor = page.nextCursor ?? undefined
      if (!cursor || fresh.length < page.items.length) {
        cursor = undefined
        break
      }
    }
    return { items: items.map(activityForAgent), nextCursor: cursor ?? null }
  }))

  server.registerTool('search', {
    description: 'Full-text search (prefix match on words) over card titles, descriptions, comments, board names and column titles on every board you can see.',
    inputSchema: { query: z.string().min(1).max(200), includeArchived: z.boolean().optional() },
    annotations: read,
  }, ({ query, includeArchived }) => run(() => call('/api/search', { query: { q: query, archived: includeArchived ? '1' : '0' } })))

  server.registerTool('my_work', {
    description: 'Open cards on all boards that are assigned to you or that you watch, soonest due first, with assigned/watching/done flags.',
    annotations: read,
  }, () => run(() => call('/api/my-work')))

  server.registerTool('list_agent_rules', {
    description: 'The board\'s agent rules in full, with their instructions (get_board lists them without). ' + agentRuleHelp,
    inputSchema: { boardId: id },
    annotations: read,
  }, ({ boardId }) => run(() => call<AgentRule[]>(`/api/boards/${boardId}/agent-rules`)))

  server.registerTool('list_notifications', {
    description: 'Your notifications (newest first, with unread count) and your cards due by tomorrow.',
    annotations: read,
  }, () => run(() => call('/api/notifications')))

  server.registerTool('list_trash', {
    description: 'Cards (and templates) deleted from a board in the last 30 days, newest first, with their column id and who deleted them. Editors only. restore_card brings one back.',
    inputSchema: { boardId: id },
    annotations: read,
  }, ({ boardId }) => run(() => call(`/api/boards/${boardId}/trash`)))

  /** A team member as agents see it: bots without their placeholder email. */
  const teamMember = (m: TeamMember) => ({ userId: m.userId, name: m.name, ...(m.isBot ? { bot: true } : { email: m.email }), role: m.role })

  server.registerTool('list_teams', {
    description: 'Teams you belong to, with your role and their members (a team\'s members reach every board of the team). A board created, copied or imported into a team (teamId) is shared with its members.',
    annotations: read,
  }, () => run(async () => (await call<TeamSummary[]>('/api/teams'))
    .map(t => ({ id: t.id, name: t.name, role: t.role, members: t.members.map(teamMember), invites: t.invites.length }))))

  server.registerTool('get_team', {
    description: 'One team with your role, its members, pending invites and its boards.',
    inputSchema: { teamId: id },
    annotations: read,
  }, ({ teamId }) => run(async () => {
    const t = await call<TeamDetail>(`/api/teams/${teamId}`)
    return {
      id: t.id, name: t.name, role: t.role,
      members: t.members.map(teamMember),
      invites: t.invites.map(i => ({ email: i.email, role: i.role })),
      boards: t.boards.map(b => ({ id: b.id, name: b.name, role: b.role, archived: b.archivedAt !== null })),
    }
  }))

  server.registerTool('get_attachment', {
    description: 'Read one card attachment (ids from get_card). Text files come back as text (from character `offset`, at most `maxChars`; '
      + `\`truncated\` and \`nextOffset\` tell you when there is more), PNG/JPEG/GIF/WebP images up to ${IMAGE_MAX_BYTES / 1024 / 1024} MB as image content; `
      + 'other files (PDF, archives, ...) only as name and size.',
    inputSchema: {
      attachmentId: id,
      offset: z.number().int().min(0).optional(),
      maxChars: z.number().int().min(1).max(TEXT_MAX_CHARS).optional().describe(`Default ${TEXT_DEFAULT_CHARS}`),
    },
    annotations: read,
  }, ({ attachmentId, offset, maxChars }) => run(async () => {
    const res = await $fetch.raw<ArrayBuffer>(`/api/attachments/${attachmentId}`, {
      responseType: 'arrayBuffer',
      headers: callerHeaders,
    })
    const data = Buffer.from(res._data ?? new ArrayBuffer(0))
    return new RawResult(attachmentContent(attachmentId, attachmentName(res.headers.get('content-disposition')), data, offset ?? 0, maxChars ?? TEXT_DEFAULT_CHARS))
  }))

  // Read-only views for every token: boards, cards and my work as resources, plus prompts.
  registerResourcesAndPrompts(server, path => call(path))

  if (!caller.canWrite) {
    registerBatch(server, registry, false)
    return { server, registry }
  }

  server.registerTool('mark_notifications_read', {
    description: 'Mark notifications read once handled (ids from list_notifications), so the next poll shows only new ones. Without ids, marks all read.',
    inputSchema: { notificationIds: z.array(id).min(1).max(50).optional() },
    annotations: { ...write, idempotentHint: true },
  }, ({ notificationIds }) => run(async () => {
    if (!notificationIds) return await call('/api/notifications/read-all', { method: 'POST' })
    for (const n of notificationIds) await call(`/api/notifications/${n}`, { method: 'PATCH', body: { read: true } })
    return { updated: notificationIds.length }
  }))

  server.registerTool('create_card', {
    description: 'Add a card at the end of a column. Column rules may add tags, assignees or a due date. Pass templateId (from get_board) to copy a card template; title then overrides its title.',
    inputSchema: {
      boardId: id,
      columnId: id,
      title: z.string().min(1).max(CARD_TITLE_MAX).optional(),
      description: z.string().max(10_000).optional().describe('Markdown'),
      templateId: id.optional(),
    },
    annotations: write,
  }, ({ boardId, ...body }) => run(() => call(`/api/boards/${boardId}/cards`, { method: 'POST', body })))

  server.registerTool('save_as_template', {
    description: 'Save a copy of a card as a card template in the same column (description, priority, estimate, tags, checklists unticked, field values; no dates). Templates are listed by get_board and used by create_card templateId or set_recurrence. Returns the template.',
    inputSchema: {
      cardId: id,
      title: z.string().min(1).max(CARD_TITLE_MAX).optional().describe('Title of the template; default the card\'s'),
      withAssignees: z.boolean().optional().describe('Keep the card\'s assignees on the template (and so on cards made from it)'),
    },
    annotations: write,
  }, ({ cardId, ...body }) => run(() => call(`/api/cards/${cardId}/template`, { method: 'POST', body })))

  server.registerTool('set_recurrence', {
    description: 'Create or replace the recurring schedule of a card template (templateId from get_board templates): a copy of it is added at the end of columnId on each run, at midnight. '
      + 'Also for a normal card with a due date (its id as templateId): when it is marked complete, a copy due on the next date by the rule (from today on) is added at the end of columnId and takes the schedule over; dueInDays is ignored then and nextRunAt is that next due date. '
      + 'rule daily | weekly (needs weekdays) | monthly (needs dayOfMonth, clamped to short months), every interval days/weeks/months. Returns the schedule with nextRunAt.',
    inputSchema: {
      templateId: id.describe('A card template, or a card with a due date'),
      columnId: id.describe('Column the new cards go to'),
      rule: z.enum(recurrenceRules),
      interval: z.number().int().min(1).max(365).optional().describe('Every n days/weeks/months, default 1'),
      weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional().describe('ISO weekdays, 1 = Monday (weekly only)'),
      dayOfMonth: z.number().int().min(1).max(31).optional().describe('Monthly only'),
      dueInDays: z.number().int().min(0).max(365).nullable().optional().describe('New cards are due this many days after they are created'),
      active: z.boolean().optional().describe('false pauses the schedule (default true)'),
    },
    annotations: { ...write, idempotentHint: true },
  }, ({ templateId, ...body }) => run(() => call(`/api/cards/${templateId}/recurrence`, { method: 'PUT', body })))

  server.registerTool('remove_recurrence', {
    description: 'Delete the recurring schedule of a card template or a repeating card (the card stays). Cards already made stay.',
    inputSchema: { templateId: id.describe('A card template or a repeating card') },
    annotations: { ...write, destructiveHint: true },
  }, ({ templateId }) => run(() => call(`/api/cards/${templateId}/recurrence`, { method: 'DELETE' })))

  server.registerTool('update_card', {
    description: 'Change a card. Only the given fields change; tagIds and assigneeIds replace the whole set (ids from get_board). null clears a value. archived: true archives the card, false unarchives it (list_archived finds them); snoozedUntil: null wakes a snoozed card (list_snoozed).',
    inputSchema: {
      cardId: id,
      title: z.string().min(1).max(CARD_TITLE_MAX).optional(),
      description: z.string().max(10_000).optional().describe('Markdown'),
      startDate: z.iso.date().nullable().optional(),
      dueDate: z.iso.date().nullable().optional(),
      priority: z.enum(priorities).nullable().optional(),
      estimate: z.number().min(0).nullable().optional().describe('Story points'),
      tagIds: z.array(id).optional(),
      assigneeIds: z.array(id).optional(),
      archived: z.boolean().optional(),
      completed: z.boolean().optional().describe('true: mark the card complete (it stays in its column); false: open again'),
      skipAutomations: z.boolean().optional().describe('true: board and column automations leave the card alone (its own still run)'),
      stickers: z.array(z.enum(stickerEmojis)).max(STICKERS_MAX).optional().describe(`Emoji stickers on the card's front; replaces the whole list. One of: ${stickerEmojis.join(' ')}`),
      snoozedUntil: z.iso.date().nullable().optional().describe('Hide the card from the board until this date (it comes back that day, watchers are notified); null brings it back now'),
    },
    annotations: write,
  }, ({ cardId, ...body }) => run(() => call(`/api/cards/${cardId}`, { method: 'PATCH', body })))

  server.registerTool('move_card', {
    description: 'Move a card to a column of the same board. Without aboveId/belowId it goes to the end; otherwise give the neighbouring card ids in the target column after the move. Column rules run.',
    inputSchema: { cardId: id, columnId: id, aboveId: id.nullable().optional(), belowId: id.nullable().optional() },
    annotations: write,
  }, ({ cardId, columnId, aboveId, belowId }) => run(() =>
    call(`/api/cards/${cardId}/move`, { method: 'POST', body: { columnId, aboveId: aboveId ?? null, belowId: belowId ?? null } })))

  server.registerTool('bulk_update_cards', {
    description: 'Apply one change to up to 200 cards of a board, all or none. columnId moves them to the end of that column; tags and assignees are added or removed, not replaced.',
    inputSchema: {
      boardId: id,
      cardIds: z.array(id).min(1).max(200),
      columnId: id.optional(),
      archived: z.boolean().optional(),
      priority: z.enum(priorities).nullable().optional(),
      dueDate: z.iso.date().nullable().optional(),
      addTagIds: z.array(id).optional(),
      removeTagIds: z.array(id).optional(),
      addAssigneeIds: z.array(id).optional(),
      removeAssigneeIds: z.array(id).optional(),
    },
    annotations: write,
  }, ({ boardId, ...body }) => run(() => call(`/api/boards/${boardId}/cards/bulk`, { method: 'POST', body })))

  server.registerTool('delete_card', {
    description: 'Move a card (or template) to the board\'s trash. It can be brought back with restore_card for 30 days, then it is deleted for good. To only take a card off the board, update_card {archived: true} keeps it searchable.',
    inputSchema: { cardId: id },
    annotations: { ...write, destructiveHint: true },
  }, ({ cardId }) => run(() => call(`/api/cards/${cardId}`, { method: 'DELETE' })))

  server.registerTool('restore_card', {
    description: 'Bring a card back from the trash (ids from list_trash) to its old column and position.',
    inputSchema: { cardId: id },
    annotations: write,
  }, ({ cardId }) => run(() => call(`/api/cards/${cardId}/restore`, { method: 'POST' })))

  server.registerTool('run_button', {
    description: 'Run one of the board\'s buttons (get_board lists them with their steps) as you, all steps or none. '
      + 'Card buttons need cardId, a card in one of the button\'s columnIds (null = every column) or among its cardIds; '
      + 'board buttons take none. Moves go to the end of the column, so column rules run. '
      + 'Returns how many steps were skipped because their column, tag or person is gone.',
    inputSchema: { buttonId: id, cardId: id.optional() },
    annotations: write,
  }, ({ buttonId, cardId }) => run(() => call(`/api/buttons/${buttonId}/run`, { method: 'POST', body: { cardId } })))

  server.registerTool('add_comment', {
    description: 'Comment on a card (Markdown). Assignees and watchers are notified.',
    inputSchema: { cardId: id, body: z.string().min(1).max(10_000) },
    annotations: write,
  }, ({ cardId, body }) => run(() => call(`/api/cards/${cardId}/comments`, { method: 'POST', body: { body } })))

  server.registerTool('add_attachment', {
    description: 'Attach a file to a card (at most 10 MB), e.g. a log or a screenshot. Give `text` for text files or `contentBase64` for any file. '
      + 'The content type is detected for images, else taken from `contentType` (default text/plain for text, application/octet-stream otherwise).',
    inputSchema: {
      cardId: id,
      name: z.string().trim().min(1).max(255).describe('File name, e.g. build.log or screenshot.png'),
      text: z.string().max(ATTACHMENT_MAX_BYTES).optional(),
      contentBase64: z.base64().max(Math.ceil(ATTACHMENT_MAX_BYTES / 3) * 4).optional(),
      contentType: z.string().regex(/^[\w.+-]+\/[\w.+-]+(;\s*[\w.+-]+=[\w.+-]+)*$/).max(255).optional(),
    },
    annotations: write,
  }, ({ cardId, name, text, contentBase64, contentType }) => run(async () => {
    if ((text === undefined) === (contentBase64 === undefined)) throw new ToolError('400 Give either text or contentBase64')
    const data = text !== undefined ? Buffer.from(text, 'utf8') : Buffer.from(contentBase64!, 'base64')
    if (!data.length) throw new ToolError('400 The file is empty')
    if (data.length > ATTACHMENT_MAX_BYTES) throw new ToolError('413 The file is larger than 10 MB')
    const type = imageType(data) ?? contentType ?? (text !== undefined ? 'text/plain; charset=utf-8' : 'application/octet-stream')
    const { body, boundary } = multipartFile(name, type, data)
    const [attachment] = await $fetch<Attachment[]>(`/api/cards/${cardId}/attachments`, {
      method: 'POST',
      body,
      headers: {
        ...callerHeaders,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
    })
    return { id: attachment!.id, name: attachment!.name, contentType: attachment!.contentType, size: attachment!.size }
  }))

  server.registerTool('update_comment', {
    description: 'Replace the text of one of your own comments (Markdown; comment ids from get_card). Newly mentioned people are notified.',
    inputSchema: { commentId: id, body: z.string().min(1).max(10_000) },
    annotations: write,
  }, ({ commentId, body }) => run(() => call(`/api/comments/${commentId}`, { method: 'PATCH', body: { body } })))

  server.registerTool('delete_comment', {
    description: 'Delete a comment: your own, or any on a board you own (comment ids from get_card). Cannot be undone.',
    inputSchema: { commentId: id },
    annotations: { ...write, destructiveHint: true },
  }, ({ commentId }) => run(() => call(`/api/comments/${commentId}`, { method: 'DELETE' })))

  server.registerTool('react_to_comment', {
    description: 'Add your emoji reaction to a comment, e.g. 👀 as a "seen" marker; remove: true takes it off again. Nobody is notified. Returns the comment\'s reactions.',
    inputSchema: { commentId: id, emoji: z.enum(reactionEmojis), remove: z.boolean().optional() },
    annotations: write,
  }, ({ commentId, emoji, remove }) => run(() => call(`/api/comments/${commentId}/reactions`, { method: remove ? 'DELETE' : 'PUT', body: { emoji } })))

  server.registerTool('link_cards', {
    description: 'Link two cards of the same board. kind "blocks": fromCardId blocks toCardId (toCardId is blocked by fromCardId until fromCardId reaches the last column); "relates" and "duplicates" (fromCardId duplicates toCardId) likewise. Blocking cycles and duplicate links are refused (409). Existing links are in get_card.',
    inputSchema: { fromCardId: id, toCardId: id, kind: z.enum(cardLinkKinds) },
    annotations: write,
  }, ({ fromCardId, toCardId, kind }) => run(() => call(`/api/cards/${fromCardId}/links`, { method: 'POST', body: { toCardId, kind } })))

  server.registerTool('unlink_cards', {
    description: 'Remove a link between two cards (the link id from get_card\'s links, listed on both cards). Returns 404 when the link is gone or you may not edit the board.',
    inputSchema: { linkId: id },
    annotations: { ...write, destructiveHint: true },
  }, ({ linkId }) => run(() => call(`/api/card-links/${linkId}`, { method: 'DELETE' })))

  server.registerTool('watch_card', {
    description: 'Watch a card: you get notifications for its comments, moves, due dates and archiving like its assignees (bots never start watching on their own). Already watching is fine. get_card lists watchers.',
    inputSchema: { cardId: id },
    annotations: { ...write, idempotentHint: true },
  }, ({ cardId }) => run(() => call(`/api/cards/${cardId}/watch`, { method: 'PUT' })))

  server.registerTool('unwatch_card', {
    description: 'Stop watching a card (assigned cards still notify you). Not watching is fine.',
    inputSchema: { cardId: id },
    annotations: { ...write, idempotentHint: true },
  }, ({ cardId }) => run(() => call(`/api/cards/${cardId}/watch`, { method: 'DELETE' })))

  server.registerTool('watch_column', {
    description: 'Watch a column: you get a notification whenever a card is created in it or moved into it (not for your own changes; event "Cards arriving in columns I watch" in the notification settings). Personal; get_board marks watched columns with watching: true. Already watching is fine.',
    inputSchema: { columnId: id },
    annotations: { ...write, idempotentHint: true },
  }, ({ columnId }) => run(() => call(`/api/columns/${columnId}/watch`, { method: 'PUT' })))

  server.registerTool('unwatch_column', {
    description: 'Stop watching a column. Not watching is fine.',
    inputSchema: { columnId: id },
    annotations: { ...write, idempotentHint: true },
  }, ({ columnId }) => run(() => call(`/api/columns/${columnId}/watch`, { method: 'DELETE' })))

  server.registerTool('create_checklist', {
    description: 'Add an empty named checklist at the end of a card\'s checklists. Returns its id for add_checklist_item.',
    inputSchema: { cardId: id, name: z.string().min(1).max(100) },
    annotations: write,
  }, ({ cardId, name }) => run(() => call(`/api/cards/${cardId}/checklists`, { method: 'POST', body: { name } })))

  server.registerTool('add_checklist_item', {
    description: 'Add an item at the end of one of a card\'s checklists (checklistId from get_card or create_checklist); without checklistId, the card\'s first checklist (created as "Checklist" when it has none). Optionally with an assignee (a board member, user id from get_board) and a due date.',
    inputSchema: { cardId: id, text: z.string().min(1).max(500), checklistId: id.optional(), assigneeId: id.optional(), dueDate: z.iso.date().optional() },
    annotations: write,
  }, ({ cardId, ...body }) => run(() => call(`/api/cards/${cardId}/checklist`, { method: 'POST', body })))

  server.registerTool('update_checklist_item', {
    description: 'Tick or untick a checklist item, change its text, or set its assignee (a board member, user id from get_board) or due date; null clears them (item ids from get_card). The assignee is notified.',
    inputSchema: {
      itemId: id, done: z.boolean().optional(), text: z.string().min(1).max(500).optional(),
      assigneeId: id.nullable().optional(), dueDate: z.iso.date().nullable().optional(),
    },
    annotations: write,
  }, ({ itemId, ...body }) => run(() => call(`/api/checklist-items/${itemId}`, { method: 'PATCH', body })))

  server.registerTool('delete_checklist_item', {
    description: 'Delete a checklist item (item ids from get_card). Cannot be undone.',
    inputSchema: { itemId: id },
    annotations: { ...write, destructiveHint: true },
  }, ({ itemId }) => run(() => call(`/api/checklist-items/${itemId}`, { method: 'DELETE' })))

  server.registerTool('update_checklist', {
    description: 'Rename one of a card\'s checklists (checklist ids from get_card).',
    inputSchema: { checklistId: id, name: z.string().min(1).max(100) },
    annotations: write,
  }, ({ checklistId, name }) => run(() => call(`/api/checklists/${checklistId}`, { method: 'PATCH', body: { name } })))

  server.registerTool('delete_checklist', {
    description: 'Delete one of a card\'s checklists together with all its items (checklist ids from get_card). Cannot be undone.',
    inputSchema: { checklistId: id },
    annotations: { ...write, destructiveHint: true },
  }, ({ checklistId }) => run(() => call(`/api/checklists/${checklistId}`, { method: 'DELETE' })))

  server.registerTool('log_time', {
    description: 'Log time spent on a card as you (editors; commenters too). minutes 1-10080; spentOn defaults to today. get_card lists the card\'s time entries and total.',
    inputSchema: { cardId: id, minutes: z.number().int().min(1).max(7 * 24 * 60), spentOn: z.iso.date().optional(), note: z.string().max(500).optional() },
    annotations: write,
  }, ({ cardId, ...body }) => run(() => call(`/api/cards/${cardId}/time`, { method: 'POST', body })))

  server.registerTool('update_time_entry', {
    description: 'Change minutes, day or note of a time entry you logged (entry ids from get_card).',
    inputSchema: { entryId: id, minutes: z.number().int().min(1).max(7 * 24 * 60).optional(), spentOn: z.iso.date().optional(), note: z.string().max(500).optional() },
    annotations: write,
  }, ({ entryId, ...body }) => run(() => call(`/api/time-entries/${entryId}`, { method: 'PATCH', body })))

  server.registerTool('delete_time_entry', {
    description: 'Delete a time entry: your own, or anyone\'s on a board you own (entry ids from get_card).',
    inputSchema: { entryId: id },
    annotations: { ...write, destructiveHint: true },
  }, ({ entryId }) => run(() => call(`/api/time-entries/${entryId}`, { method: 'DELETE' })))

  const tokenCount = z.number().int().min(0).max(2_000_000_000)
  server.registerTool('log_token_usage', {
    description: 'Log the tokens you (an agent) used working on a card. Only bot tokens may log usage; log once per run with the run\'s totals. model e.g. "claude-opus-5-5"; costUsd as your client reports it. get_card lists the card\'s entries and totals per model.',
    inputSchema: {
      cardId: id,
      model: z.string().min(1).max(100).optional(),
      inputTokens: tokenCount.optional(),
      outputTokens: tokenCount.optional(),
      cacheReadTokens: tokenCount.optional(),
      cacheWriteTokens: tokenCount.optional(),
      costUsd: z.number().min(0).max(1_000_000).optional(),
      note: z.string().max(500).optional(),
    },
    annotations: write,
  }, ({ cardId, ...body }) => run(() => call(`/api/cards/${cardId}/token-usage`, { method: 'POST', body })))

  server.registerTool('delete_token_usage', {
    description: 'Delete a token usage entry: one you logged, or any on a board you own (entry ids from get_card).',
    inputSchema: { entryId: id },
    annotations: { ...write, destructiveHint: true },
  }, ({ entryId }) => run(() => call(`/api/token-usage/${entryId}`, { method: 'DELETE' })))

  server.registerTool('add_reminder', {
    description: 'Set a personal reminder on a card for yourself only (e.g. "check this again in 2 days"); it arrives as an inbox notification '
      + '(event "reminder", see list_notifications) within a minute of its time. Give exactly one of: inMinutes (from now), at (ISO time with offset), '
      + 'or beforeDueDays with time (HH:MM) and timeZone (IANA, default UTC): that many days before the card\'s due date, following due date changes '
      + '(waits while the card has no due date). A time that has passed is refused (400). get_card lists your reminders with their ids.',
    inputSchema: {
      cardId: id,
      inMinutes: z.number().int().min(1).max(366 * 24 * 60).optional(),
      at: z.iso.datetime({ offset: true }).optional(),
      beforeDueDays: z.number().int().min(0).max(365).optional(),
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional().describe('HH:MM, with beforeDueDays'),
      timeZone: z.string().min(1).max(64).optional().describe('IANA zone, with beforeDueDays; default UTC'),
      note: z.string().max(500).optional(),
    },
    annotations: write,
  }, ({ cardId, inMinutes, at, beforeDueDays, time, timeZone, note }) => run(() => {
    const given = [inMinutes, at, beforeDueDays].filter(v => v !== undefined).length
    if (given !== 1) throw new ToolError('400 Give exactly one of inMinutes, at or beforeDueDays')
    if (beforeDueDays !== undefined && !time) throw new ToolError('400 beforeDueDays needs time (HH:MM)')
    const when = beforeDueDays !== undefined
      ? { beforeDueDays, time, timeZone: timeZone ?? 'UTC' }
      : { at: at ?? new Date(Date.now() + inMinutes! * 60_000).toISOString() }
    return call(`/api/cards/${cardId}/reminders`, { method: 'POST', body: { ...when, note } })
  }))

  server.registerTool('delete_reminder', {
    description: 'Delete one of your reminders (ids from get_card or add_reminder).',
    inputSchema: { reminderId: id },
    annotations: { ...write, destructiveHint: true },
  }, ({ reminderId }) => run(() => call(`/api/reminders/${reminderId}`, { method: 'DELETE' })))

  server.registerTool('create_column', {
    description: 'Add a column at the right end of a board. columnTagId also puts it in that column tag.',
    inputSchema: { boardId: id, title: z.string().min(1).max(100), columnTagId: id.optional() },
    annotations: write,
  }, ({ boardId, title, columnTagId }) => run(() => call(`/api/boards/${boardId}/columns`, { method: 'POST', body: { title, groupId: columnTagId } })))

  server.registerTool('update_column', {
    description: 'Rename a column, set its description (Markdown, null or blank clears), heading colour or WIP limit (null clears), or move it: aboveId/belowId are the neighbouring column ids after the move (left/right; null = start/end).',
    inputSchema: {
      columnId: id,
      title: z.string().min(1).max(100).optional(),
      description: z.string().max(COLUMN_DESCRIPTION_MAX).nullable().optional(),
      color: color.nullable().optional(),
      wipLimit: z.number().int().min(1).max(999).nullable().optional(),
      aboveId: id.nullable().optional(),
      belowId: id.nullable().optional(),
    },
    annotations: write,
  }, ({ columnId, ...body }) => run(() => call(`/api/columns/${columnId}`, { method: 'PATCH', body })))

  server.registerTool('sort_column', {
    description: 'Reorder all cards of a column at once (by priority, due date or your own ranking). cardIds = every card shown in the column (get_board; not archived, snoozed or templates), each exactly once, top first; otherwise 409 (reload and retry). Column rules do not run.',
    inputSchema: { columnId: id, cardIds: z.array(id).max(5000) },
    annotations: write,
  }, ({ columnId, cardIds }) => run(() => call(`/api/columns/${columnId}/order`, { method: 'PUT', body: { cardIds } })))

  const columnRuleHelp = 'Column rules run when a card is created in the column or moved into it (not on reorder within it): '
    + 'apply_tag / remove_tag (tagId), assign_to (userId, a board member), assign_mover (whoever creates or moves the card in; one per column), '
    + 'mark_completed (one per column), set_due (due date = today + dueDays; one per column), '
    + 'add_button / remove_button (buttonId, a shared card button). get_board lists each column\'s rules.'

  server.registerTool('create_column_rule', {
    description: 'Add a rule to a column. ' + columnRuleHelp
      + ' A new tag, assignee, button or mark_completed rule also applies to the cards already in the column unless applyToExisting is false. '
      + 'Adding a rule the column already has returns it unchanged.',
    inputSchema: {
      columnId: id,
      kind: z.enum(columnRuleKinds),
      tagId: id.optional().describe('apply_tag, remove_tag'),
      userId: id.optional().describe('assign_to'),
      dueDays: z.number().int().min(0).max(365).optional().describe('set_due'),
      buttonId: id.optional().describe('add_button, remove_button'),
      applyToExisting: z.boolean().optional().describe('Default true'),
    },
    annotations: write,
  }, ({ columnId, ...body }) => run(() => call<ColumnRule>(`/api/columns/${columnId}/rules`, { method: 'POST', body })))

  server.registerTool('delete_column_rule', {
    description: 'Remove a column rule (rule ids from get_board columns[].rules). Cards keep what it already changed.',
    inputSchema: { ruleId: id },
    annotations: { ...write, destructiveHint: true },
  }, ({ ruleId }) => run(() => call(`/api/column-rules/${ruleId}`, { method: 'DELETE' })))

  server.registerTool('create_tag', {
    description: 'Add a card tag (label) to a board. Put it on cards with update_card tagIds or bulk_update_cards addTagIds.',
    inputSchema: { boardId: id, name: z.string().min(1).max(50), color: color.optional() },
    annotations: write,
  }, ({ boardId, name, color }) => run(() => call(`/api/boards/${boardId}/tags`, { method: 'POST', body: { name, color: color ?? DEFAULT_TAG_COLOR } })))

  server.registerTool('update_tag', {
    description: 'Rename a card tag or change its colour.',
    inputSchema: { tagId: id, name: z.string().min(1).max(50).optional(), color: color.optional() },
    annotations: write,
  }, ({ tagId, ...body }) => run(() => call(`/api/tags/${tagId}`, { method: 'PATCH', body })))

  server.registerTool('create_column_tag', {
    description: 'Add a column tag: a named set of columns (a column can be in several) that people pick to show only those columns. Name unique per board.',
    inputSchema: { boardId: id, name: z.string().min(1).max(50), color: color.nullable().optional(), columnIds: z.array(id).max(200).optional() },
    annotations: write,
  }, ({ boardId, ...body }) => run(() => call(`/api/boards/${boardId}/column-groups`, { method: 'POST', body })))

  server.registerTool('update_column_tag', {
    description: 'Rename a column tag, change its colour (null = default), or set its columns: columnIds replaces the whole set (current ids from get_board columnTags).',
    inputSchema: { columnTagId: id, name: z.string().min(1).max(50).optional(), color: color.nullable().optional(), columnIds: z.array(id).max(200).optional() },
    annotations: write,
  }, ({ columnTagId, ...body }) => run(() => call(`/api/column-groups/${columnTagId}`, { method: 'PATCH', body })))

  server.registerTool('create_assignee_group', {
    description: 'Add an assignee group: a named set of board members (user ids from get_board members). Assigning a group means adding its members as assignees (update_card assigneeIds, bulk_update_cards addAssigneeIds). Name unique per board.',
    inputSchema: { boardId: id, name: z.string().min(1).max(50), userIds: z.array(id).max(200).optional() },
    annotations: write,
  }, ({ boardId, ...body }) => run(() => call(`/api/boards/${boardId}/assignee-groups`, { method: 'POST', body })))

  server.registerTool('update_assignee_group', {
    description: 'Rename an assignee group or set its members: userIds replaces the whole set (current ids from get_board assigneeGroups). Cards keep their assignees.',
    inputSchema: { assigneeGroupId: id, name: z.string().min(1).max(50).optional(), userIds: z.array(id).max(200).optional() },
    annotations: write,
  }, ({ assigneeGroupId, ...body }) => run(() => call(`/api/assignee-groups/${assigneeGroupId}`, { method: 'PATCH', body })))

  const fieldValueHelp = 'Values by kind: text a non-empty string, number a number, date YYYY-MM-DD, '
    + 'select the id of one of the field\'s options (not its label; get_board fields lists options with ids), checkbox true/false, url an http(s) URL.'

  server.registerTool('set_field_value', {
    description: 'Set a card\'s value for one of the board\'s custom fields (ids from get_board fields), or clear it with null. ' + fieldValueHelp,
    inputSchema: { cardId: id, fieldId: id, value: z.union([z.string(), z.number(), z.boolean()]).nullable() },
    annotations: { ...write, idempotentHint: true },
  }, ({ cardId, fieldId, value }) => run(() => call(`/api/cards/${cardId}/fields/${fieldId}`, { method: 'PUT', body: { value } })))

  const fieldOption = z.object({
    id: z.string().min(1).max(36).optional().describe('An existing option\'s id, to keep it (cards using it keep their value)'),
    label: z.string().min(1).max(50),
    color: color.optional().describe('Default: the existing option\'s colour, else slate'),
  })

  server.registerTool('create_field', {
    description: 'Add a custom field at the end of the board\'s fields. kind is fixed once created. '
      + 'options are the choices of a select field (ignored for other kinds); set values with set_field_value. Name unique per board.',
    inputSchema: {
      boardId: id,
      name: z.string().min(1).max(50),
      kind: z.enum(fieldKinds),
      options: z.array(fieldOption.omit({ id: true })).max(100).optional(),
      showOnCard: z.boolean().optional().describe('Show the value on the card\'s front'),
    },
    annotations: write,
  }, ({ boardId, options, ...body }) => run(() => call(`/api/boards/${boardId}/fields`, {
    method: 'POST', body: { ...body, options: options?.map(o => ({ ...o, color: o.color ?? DEFAULT_TAG_COLOR })) },
  })))

  server.registerTool('update_field', {
    description: 'Rename a custom field, show it on cards or not, replace a select field\'s options, or move it: '
      + 'aboveId/belowId are the neighbouring field ids after the move (null = start/end). '
      + 'options replaces the whole list: pass the ids of options to keep (current ones from get_board fields); '
      + 'options left out are removed and cards lose values that used them.',
    inputSchema: {
      boardId: id,
      fieldId: id,
      name: z.string().min(1).max(50).optional(),
      options: z.array(fieldOption).max(100).optional(),
      showOnCard: z.boolean().optional(),
      aboveId: id.nullable().optional(),
      belowId: id.nullable().optional(),
    },
    annotations: write,
  }, ({ boardId, fieldId, options, ...body }) => run(async () => {
    let current: FieldOption[] = []
    if (options?.some(o => o.id && !o.color)) {
      const field = (await call<BoardDetail>(`/api/boards/${boardId}`)).fields.find(f => f.id === fieldId)
      if (!field) throw new ToolError('404 Field not found on this board')
      current = field.options
    }
    const withColors = options?.map(o => ({ ...o, color: o.color ?? current.find(c => c.id === o.id)?.color ?? DEFAULT_TAG_COLOR }))
    return await call(`/api/fields/${fieldId}`, { method: 'PATCH', body: { ...body, ...(withColors && { options: withColors }) } })
  }))

  const accessLevel = z.enum(['none', 'read', 'edit'])
  const accessShape = z.object({
    defaultAccess: accessLevel.describe('Access to everything without an entry below'),
    columns: z.record(id, accessLevel).optional().describe('Column id -> access; wins over column tags'),
    cards: z.record(id, accessLevel).optional().describe('Card id -> access; wins over everything else'),
    tags: z.record(id, accessLevel).optional().describe('Card tag id -> access; the most generous of a card\'s tags wins over its column'),
    columnTags: z.record(id, accessLevel).optional().describe('Column tag id -> access; for columns without their own entry, the most generous of their column tags'),
  })
  /** The route calls column tags column groups. */
  const toMemberAccess = ({ columnTags, ...access }: z.infer<typeof accessShape>) => ({ ...access, columnGroups: columnTags })
  const accessHelp = 'An access group gives several non-owner members the same limits (none, read or edit per column, card, card tag or column tag; '
    + 'roles still cap it: viewers at most read). Members\' limits follow the group while they are in it; people taken out keep their current limits. '
    + 'Board owners only; get_board lists them as accessGroups.'

  server.registerTool('create_access_group', {
    description: 'Add an access group (name unique per board) with its access and members (non-owner user ids from get_board members). ' + accessHelp,
    inputSchema: { boardId: id, name: z.string().min(1).max(50), access: accessShape, userIds: z.array(id).max(200).optional() },
    annotations: write,
  }, ({ boardId, access, ...body }) => run(() => call(`/api/boards/${boardId}/access-groups`, { method: 'POST', body: { ...body, access: toMemberAccess(access) } })))

  server.registerTool('update_access_group', {
    description: 'Rename an access group, replace its access (default and every entry) or its members (userIds replaces the whole set). ' + accessHelp,
    inputSchema: { accessGroupId: id, name: z.string().min(1).max(50).optional(), access: accessShape.optional(), userIds: z.array(id).max(200).optional() },
    annotations: write,
  }, ({ accessGroupId, access, ...body }) => run(() => call(`/api/access-groups/${accessGroupId}`, {
    method: 'PATCH', body: { ...body, ...(access && { access: toMemberAccess(access) }) },
  })))

  const viewShape = {
    view: z.enum(boardViews).optional().describe('Which view opens (default board)'),
    groupBy: z.string().max(80).optional()
      .describe('Board view swimlanes: none (default), assignee, priority, tag, or field:<select field id>'),
    columnTagId: id.nullable().optional().describe('Show only the columns of this column tag (board view); null = all columns'),
    filter: z.object({
      text: z.string().max(200).optional().describe('Text in title or description'),
      tagIds: z.array(id).max(200).optional().describe('Cards with any of these card tags'),
      assigneeIds: z.array(z.string().max(64)).max(200).optional()
        .describe('Cards assigned to any of these: user ids, "group:<assignee group id>" (anyone in it), "none" (unassigned)'),
      priorities: z.array(z.enum([...priorities, 'none'])).max(5).optional().describe('"none" = no priority'),
      due: z.enum(dueFilters).optional()
        .describe('any (default), overdue, today, week (due within 7 days), none (no due date), started (start date reached), upcoming (start date later)'),
      fields: z.record(id, z.array(z.string().max(64)).max(200)).optional()
        .describe('Field id -> values it must have: select option ids, "true" (checkbox ticked), "none" (empty / unticked)'),
    }).optional().describe('Cards shown; given parts replace those of the view, the rest stay'),
  }
  const viewHelp = 'A saved view is a named board view (board/list/calendar/timeline), swimlane grouping, column tag and card filter that people pick in the board toolbar. '
    + 'Personal views only you see; shared ones everyone on the board sees and editors manage. Names are unique per person and among shared views. '
    + 'get_board lists savedViews (shared ones and your own).'
  type ViewInput = { view?: BoardView, groupBy?: string, columnTagId?: string | null, filter?: Partial<SavedViewConfig['filter']> }
  const viewConfig = (base: SavedViewConfig, input: ViewInput): SavedViewConfig => ({
    view: input.view ?? base.view,
    groupBy: input.groupBy ?? base.groupBy,
    columnGroupId: input.columnTagId === undefined ? base.columnGroupId : input.columnTagId,
    filter: { ...base.filter, ...Object.fromEntries(Object.entries(input.filter ?? {}).filter(([, v]) => v !== undefined)) },
  })
  const emptyView: SavedViewConfig = {
    view: 'board', groupBy: 'none', columnGroupId: null,
    filter: { text: '', tagIds: [], assigneeIds: [], priorities: [], due: 'any', fields: {} },
  }

  server.registerTool('create_saved_view', {
    description: 'Save a view on a board. ' + viewHelp,
    inputSchema: { boardId: id, name: savedViewName, shared: z.boolean().optional().describe('Shared on the board (editors only); default personal'), ...viewShape },
    annotations: write,
  }, ({ boardId, name, shared, ...input }) => run(async () =>
    savedViewForAgent(await call<SavedView>(`/api/boards/${boardId}/saved-views`, { method: 'POST', body: { name, shared: shared ?? false, config: viewConfig(emptyView, input) } }))))

  server.registerTool('update_saved_view', {
    description: 'Rename a saved view or change its settings: only the given fields change (filter parts too). Whether it is shared is fixed. ' + viewHelp,
    inputSchema: { boardId: id, savedViewId: id, name: savedViewName.optional(), ...viewShape },
    annotations: write,
  }, ({ boardId, savedViewId, name, ...input }) => run(async () => {
    const changesConfig = Object.values(input).some(v => v !== undefined)
    let config: SavedViewConfig | undefined
    if (changesConfig) {
      // The route replaces the whole config, so merge the changes into the current one.
      const current = (await call<BoardDetail>(`/api/boards/${boardId}`)).savedViews.find(v => v.id === savedViewId)
      if (!current) throw new ToolError('404 Saved view not found on this board')
      config = viewConfig(current.config, input)
    }
    return savedViewForAgent(await call<SavedView>(`/api/saved-views/${savedViewId}`, { method: 'PATCH', body: { name, config } }))
  }))

  server.registerTool('create_automation', {
    description: 'Add a time-based automation (runs hourly on open cards: not archived, not in the last column; '
      + 'with columnId only on the cards in that column, the last column included; with cardId only on that card, '
      + 'also when it skips automations; with both, only while that card is in that column, so the card can cycle, '
      + 'e.g. after 5 days in Done back to To do). '
      + 'archive_done: archive cards in the last column (or columnId) for `days` days. tag_stale: add tagId to cards without activity for `days` days. '
      + 'notify_stale: notify assignees and watchers of cards without activity for `days` days. '
      + 'raise_priority: set `priority` on cards due within `days` days (0 = today) or overdue. '
      + 'move_card: move cards that have been in columnId (or cardId\'s current column) for `days` days to the end of targetColumnId '
      + '(column rules run; one per column or card); reopen marks the moved card open again. '
      + 'days is 1-365 (raise_priority 0-365).',
    inputSchema: {
      boardId: id,
      kind: z.enum(boardAutomationKinds),
      days: z.number().int().min(0).max(365),
      tagId: id.optional().describe('tag_stale only'),
      priority: z.enum(priorities).optional().describe('raise_priority only'),
      columnId: id.optional().describe('Limit to the cards in this column; move_card needs it or cardId'),
      cardId: id.optional().describe('Limit to this card (with columnId: while it is in that column)'),
      targetColumnId: id.optional().describe('move_card only: where the cards go'),
      reopen: z.boolean().optional().describe('move_card only: mark the moved card open again (not complete)'),
    },
    annotations: write,
  }, ({ boardId, ...body }) => run(() => call(`/api/boards/${boardId}/automations`, { method: 'POST', body })))

  server.registerTool('update_automation', {
    description: 'Change an automation\'s days or turn it on or off (active). Kind, tag, priority and columns are fixed.',
    inputSchema: { automationId: id, days: z.number().int().min(0).max(365).optional(), active: z.boolean().optional() },
    annotations: write,
  }, ({ automationId, ...body }) => run(() => call(`/api/automations/${automationId}`, { method: 'PATCH', body })))

  const ruleShape = {
    event: z.enum(boardRuleEvents).describe('What triggers the rule'),
    eventTagId: id.nullable().optional().describe('tag_added only: just this tag (default any)'),
    eventUserId: id.nullable().optional().describe('assigned only: just this person (default anyone)'),
    conditions: z.object({
      tagId: id.nullable().optional().describe('The card has this tag'),
      priority: z.enum(priorities).nullable().optional(),
      columnId: id.nullable().optional().describe('The card is in this column'),
      assigneeId: id.nullable().optional().describe('This person is assigned'),
    }).optional().describe('All given conditions must hold'),
    actions: z.object({
      moveColumnId: id.nullable().optional().describe('Move to the end of this column (column rules run)'),
      addTagId: id.nullable().optional(),
      removeTagId: id.nullable().optional(),
      assignUserId: id.nullable().optional().describe('A board member'),
      priority: z.enum(priorities).nullable().optional(),
      dueDays: z.number().int().min(0).max(365).nullable().optional().describe('Due date = today + dueDays'),
      archive: z.boolean().optional(),
    }).describe('At least one'),
  }
  const ruleHelp = 'Events: card_created, card_moved, tag_added, assigned, due_set, checklist_completed (every item done), commented, card_completed (marked complete). '
    + 'Rules run when the triggering change is saved, without an actor; their own changes trigger no rules.'

  server.registerTool('create_rule', {
    description: 'Add an event-triggered rule: when <event> and <conditions>, do <actions>. ' + ruleHelp,
    inputSchema: { boardId: id, ...ruleShape },
    annotations: write,
  }, ({ boardId, ...body }) => run(() => call(`/api/boards/${boardId}/rules`, { method: 'POST', body })))

  server.registerTool('update_rule', {
    description: 'Replace a rule\'s event, conditions and actions (omitted ones are cleared), or only turn it on or off (pass just active). ' + ruleHelp,
    inputSchema: { ruleId: id, active: z.boolean().optional(), ...ruleShape, event: ruleShape.event.optional(), actions: ruleShape.actions.optional() },
    annotations: write,
  }, ({ ruleId, ...body }) => run(() => call(`/api/board-rules/${ruleId}`, { method: 'PATCH', body })))

  const agentRuleShape = {
    name: z.string().min(1).max(AGENT_RULE_NAME_MAX),
    botId: id.describe('The bot that works on the card (a get_board member with bot: true)'),
    event: z.enum(agentRuleEvents).describe('What starts a run'),
    columnId: id.nullable().optional().describe('Only cards in this column (card_created, card_moved: the column they arrive in)'),
    tagId: id.nullable().optional().describe('Only cards with this tag (tag_added: the tag that was added)'),
    instructions: z.string().min(1).max(AGENT_RULE_INSTRUCTIONS_MAX).describe('Markdown prompt for the agent'),
    moveColumnId: id.nullable().optional().describe('After a successful run, move the card to the end of this column'),
    comment: z.enum(agentRuleComments).optional().describe('When the runner comments the run\'s exit status (default never)'),
    settleSeconds: z.number().int().min(0).max(AGENT_RULE_SETTLE_MAX).nullable().optional()
      .describe('Seconds the card must stay unchanged before the run starts; null = the runner\'s default'),
    active: z.boolean().optional(),
  }

  server.registerTool('create_agent_rule', {
    description: 'Add an agent rule: when <event> happens to a card (in columnId, with tagId), the bot works on it with these instructions. ' + agentRuleHelp,
    inputSchema: { boardId: id, ...agentRuleShape },
    annotations: write,
  }, ({ boardId, ...body }) => run(() => call<AgentRule>(`/api/boards/${boardId}/agent-rules`, { method: 'POST', body })))

  server.registerTool('update_agent_rule', {
    description: 'Change an agent rule: only the given fields change (null clears columnId, tagId, moveColumnId or settleSeconds); '
      + 'pass just active to turn it on or off. ' + agentRuleHelp,
    inputSchema: {
      boardId: id,
      agentRuleId: id,
      ...Object.fromEntries(Object.entries(agentRuleShape).map(([k, v]) => [k, v.optional()])) as { [K in keyof typeof agentRuleShape]: z.ZodOptional<(typeof agentRuleShape)[K]> },
    },
    annotations: write,
  }, ({ boardId, agentRuleId, ...changes }) => run(async () => {
    const given = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined))
    if (Object.keys(given).length === 1 && 'active' in given) {
      return await call<AgentRule>(`/api/agent-rules/${agentRuleId}`, { method: 'PATCH', body: given })
    }
    // The route replaces the whole rule, so merge the changes into the current one.
    const current = (await call<AgentRule[]>(`/api/boards/${boardId}/agent-rules`)).find(r => r.id === agentRuleId)
    if (!current) throw new ToolError('404 Agent rule not found on this board')
    const { id: _id, ...rule } = current
    return await call<AgentRule>(`/api/agent-rules/${agentRuleId}`, { method: 'PATCH', body: { ...rule, ...given } })
  }))

  server.registerTool('schedule_card_action', {
    description: 'Schedule a one-shot action on a card for a date (runs with the hourly automations, then disappears). '
      + 'move: to the end of targetColumnId (column rules run). archive. priority: set `priority`. '
      + 'remind: notify assignees and watchers, with an optional note. get_board lists scheduled actions as scheduledActions.',
    inputSchema: {
      cardId: id,
      kind: z.enum(scheduledCardActionKinds),
      runOn: z.iso.date().describe('YYYY-MM-DD'),
      targetColumnId: id.optional().describe('move only'),
      priority: z.enum(priorities).optional().describe('priority only'),
      note: z.string().max(500).optional().describe('remind only'),
    },
    annotations: write,
  }, ({ cardId, ...body }) => run(() => call(`/api/cards/${cardId}/scheduled-actions`, { method: 'POST', body })))

  server.registerTool('set_board_accent', {
    description: 'Set the board\'s accent colour (replaces the app\'s primary colour on that board), or null for the default. Board owners only.',
    inputSchema: { boardId: id, accent: z.enum(boardAccents).nullable() },
    annotations: write,
  }, ({ boardId, accent }) => run(() => call(`/api/boards/${boardId}/accent`, { method: 'PUT', body: { accent } })))

  const teamId = id.nullable().optional().describe('Team to create it in (list_teams); default a personal board')

  server.registerTool('create_board', {
    description: `Create a board from a template (${boardTemplates.map(t => `${t.key}: ${t.description}`).join('; ')}); you become its owner. Returns its id and name. ${limitedNote}`,
    inputSchema: {
      name: z.string().trim().min(1).max(100),
      teamId,
      template: z.enum(boardTemplates.map(t => t.key) as [string, ...string[]]).optional().describe('Default basic'),
    },
    annotations: write,
  }, body => run(() => call<{ id: string, name: string }>('/api/boards', { method: 'POST', body })))

  server.registerTool('copy_board', {
    description: 'Copy a board you can see into a new board (columns always). `include` picks the parts; left out = on, except members '
      + `(${boardCopyParts.join(', ')}). assignees and checklists need cards or templates; members (direct members with their roles) only when you own the copy; `
      + `appearance = background, accent, column outline, button alignment. Returns the new board's id and name. ${limitedNote}`,
    inputSchema: {
      boardId: id,
      name: z.string().trim().min(1).max(100),
      teamId,
      include: boardCopyIncludeSchema.optional(),
    },
    annotations: write,
  }, ({ boardId, ...body }) => run(() => call<{ id: string, name: string }>(`/api/boards/${boardId}/copy`, { method: 'POST', body })))

  server.registerTool('import_board', {
    description: 'Create a board from an export: the JSON of export_board, a Trello JSON export, or CSV text (one card per row; Jira CSV works). '
      + 'Assignees and rule users are matched by email among people with access to the new board; the rest come back as `unmatched`. '
      + 'Attachments are not imported; `skipped` counts what was left out. dryRun: true runs the whole import and rolls it back (id null), as a preview. '
      + `At most 5 MB. ${limitedNote}`,
    inputSchema: {
      name: z.string().trim().min(1).max(100),
      teamId,
      data: z.union([z.string().min(1).describe('CSV text'), z.record(z.string(), z.unknown()).describe('Parsed JSON (our export or Trello)')]),
      format: z.enum(importFormats).optional().describe('Detected when left out'),
      issueKeys: z.boolean().optional().describe('CSV: put the issue key (Jira) in front of card titles'),
      dryRun: z.boolean().optional(),
    },
    annotations: write,
  }, body => run(() => call('/api/boards/import', { method: 'POST', body })))

  server.registerTool('add_board_member', {
    description: 'Add a person to a board with a role, or change the role of someone already on it. Board owners only. '
      + 'Only people who already share a board or team with you (e.g. from get_board, get_team or list_teams members); '
      + 'this tool never invites unknown email addresses (ask a person to invite them in Kanso). A person new to the board gets an email.',
    inputSchema: { boardId: id, email: z.email(), role: z.enum(['owner', 'editor', 'commenter', 'viewer']) },
    annotations: write,
  }, ({ boardId, email, role }) => run(() => call(`/api/boards/${boardId}/members`, { method: 'POST', body: { email, role, invite: false } })))

  server.registerTool('remove_board_member', {
    description: 'Remove a person from a board (userId from get_board members). Owners remove anyone; others only themselves (leave). '
      + 'People on the board through its team stay until removed from the team. Bots are removed by deleting them in Kanso.',
    inputSchema: { boardId: id, userId: id },
    annotations: { ...write, destructiveHint: true },
  }, ({ boardId, userId }) => run(() => call(`/api/boards/${boardId}/members/${userId}`, { method: 'DELETE' })))

  registerBatch(server, registry, true)
  return { server, registry }
}

/** export_board's result: the export itself when it fits from the start, else a page of its text. */
function exportPage(text: string, format: 'json' | 'csv', offset: number, maxChars: number): unknown {
  if (offset === 0 && text.length <= maxChars) return format === 'json' ? new RawResult({ content: [{ type: 'text', text }] }) : { format, length: text.length, text }
  const part = text.slice(offset, offset + maxChars)
  const end = offset + part.length
  return { format, length: text.length, offset, ...(end < text.length ? { truncated: true, nextOffset: end } : {}), text: part }
}

/** Most calls one batch runs; the request body limit (256 KB) also caps it. */
export const BATCH_MAX = 200

type Registry = Map<string, { shape?: z.ZodRawShape, description?: string, annotations?: ToolAnnotations, callback: (...args: unknown[]) => Promise<CallToolResult> | CallToolResult }>

export type BatchResult =
  | { tool: string, ok: true, result: unknown }
  | { tool: string, ok: false, error: string }
  | { tool: string, ok: false, skipped: true }

const REFERENCE = /^\$(\d+)((?:\.[A-Za-z0-9_]+)*)$/

/**
 * Replaces every string argument of the form "$<n>" or "$<n>.<path>" by the
 * result of call n (0-based, an earlier call that succeeded), e.g. "$0.id" for
 * the id of a card created by the first call. Throws a ToolError otherwise.
 */
export function resolveReferences(value: unknown, results: readonly BatchResult[]): unknown {
  if (typeof value === 'string') {
    const m = REFERENCE.exec(value)
    if (!m) return value
    const index = Number(m[1])
    const earlier = results[index]
    if (!earlier) throw new ToolError(`${value}: call ${index} has not run before this one`)
    if (!earlier.ok) throw new ToolError(`${value}: call ${index} failed`)
    let current: unknown = earlier.result
    for (const key of m[2]!.split('.').slice(1)) {
      if (current === null || typeof current !== 'object' || !(key in current)) throw new ToolError(`${value}: call ${index} has no ${m[2]!.slice(1)}`)
      current = (current as Record<string, unknown>)[key]
    }
    return current
  }
  if (Array.isArray(value)) return value.map(v => resolveReferences(v, results))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveReferences(v, results)]))
  }
  return value
}

/**
 * batch: runs up to BATCH_MAX calls of the other tools in one MCP request, in
 * order, each exactly as if called alone (same validation, routes and
 * permissions; each call is its own transaction, so a batch is not all or
 * none). Only the tools this token sees can be called.
 */
function registerBatch(server: McpServer, registry: Registry, canWrite: boolean) {
  const names = [...registry.keys()]
  server.registerTool('batch', {
    description: `Run up to ${BATCH_MAX} calls of the other tools in one request, in order (e.g. create many cards, then add checklist items to them). `
      + 'Each call works exactly as when called alone and is saved on its own: a failed call does not undo earlier ones. '
      + 'A string argument "$<n>.<path>" is replaced by a field of the result of earlier call n (0-based), e.g. {"cardId": "$0.id"} '
      + 'for the card created by the first call. Returns one entry per call: {tool, ok, result} or {tool, ok: false, error}; '
      + 'with stopOnError the calls after a failure are skipped. For one change to many cards of a board, bulk_update_cards is faster.',
    inputSchema: {
      calls: z.array(z.object({
        tool: z.enum(names as [string, ...string[]]),
        arguments: z.record(z.string(), z.unknown()).optional(),
      })).min(1).max(BATCH_MAX),
      stopOnError: z.boolean().optional(),
    },
    annotations: canWrite
      ? { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
      : { readOnlyHint: true, openWorldHint: false },
  }, async ({ calls, stopOnError }, extra) => {
    const results: BatchResult[] = []
    let failed = false
    for (const { tool, arguments: args } of calls) {
      if (failed && stopOnError) {
        results.push({ tool, ok: false, skipped: true })
        continue
      }
      const result = await runOne(registry.get(tool)!, args ?? {}, results, extra)
      results.push({ tool, ...result } as BatchResult)
      if (!result.ok) failed = true
    }
    const okCount = results.filter(r => r.ok).length
    const summary = { succeeded: okCount, failed: results.filter(r => !r.ok && !('skipped' in r)).length, skipped: results.filter(r => 'skipped' in r).length, results }
    return { isError: okCount < results.length, content: [{ type: 'text', text: JSON.stringify(summary) }] }
  })
}

async function runOne(entry: NonNullable<ReturnType<Registry['get']>>, rawArgs: Record<string, unknown>, results: readonly BatchResult[], extra: unknown):
Promise<{ ok: true, result: unknown } | { ok: false, error: string }> {
  try {
    const args = resolveReferences(rawArgs, results)
    let out: CallToolResult
    if (entry.shape) {
      const parsed = z.object(entry.shape).safeParse(args)
      if (!parsed.success) {
        const issue = parsed.error.issues[0]!
        return { ok: false, error: `400 ${issue.path.join('.') || 'arguments'}: ${issue.message}` }
      }
      out = await entry.callback(parsed.data, extra)
    }
    else {
      out = await entry.callback(extra)
    }
    const text = out.content.map(c => (c.type === 'text' ? c.text : '')).join('')
    if (out.isError) return { ok: false, error: text }
    try {
      return { ok: true, result: JSON.parse(text) }
    }
    catch {
      return { ok: true, result: text }
    }
  }
  catch (err) {
    if (err instanceof ToolError) return { ok: false, error: err.message }
    throw err
  }
}

/** The file name from the attachment route's `content-disposition` (`filename*=UTF-8''...`). */
function attachmentName(disposition: string | null): string | undefined {
  const m = disposition?.match(/filename\*=UTF-8''([^;]+)/i)
  if (!m) return undefined
  try {
    return decodeURIComponent(m[1]!)
  }
  catch {
    return undefined
  }
}

/** UTF-8 text without NUL bytes, else null (binary). */
function decodeText(data: Buffer): string | null {
  if (data.includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data)
  }
  catch {
    return null
  }
}

/**
 * get_attachment's result: a JSON text part with what the file is (plus the
 * text itself for text files, paged by character offset) and, for images, an
 * image part. Batch keeps only the text parts, so the JSON comes first.
 */
function attachmentContent(id: string, name: string | undefined, data: Buffer, offset: number, maxChars: number): CallToolResult {
  const info = { id, ...(name ? { name } : {}), size: data.length }
  const json = (value: unknown) => ({ type: 'text' as const, text: JSON.stringify(value) })
  const image = imageType(data)
  if (image) {
    if (data.length > IMAGE_MAX_BYTES) {
      return { content: [json({ ...info, kind: 'image', contentType: image, note: `Image larger than ${IMAGE_MAX_BYTES / 1024 / 1024} MB, not returned` })] }
    }
    return { content: [json({ ...info, kind: 'image', contentType: image }), { type: 'image', data: data.toString('base64'), mimeType: image }] }
  }
  const text = decodeText(data)
  if (text === null) return { content: [json({ ...info, kind: 'binary', note: 'Not text or a PNG/JPEG/GIF/WebP image; content not returned' })] }
  const part = text.slice(offset, offset + maxChars)
  const end = offset + part.length
  return {
    content: [json({
      ...info, kind: 'text', length: text.length, offset,
      ...(end < text.length ? { truncated: true, nextOffset: end } : {}),
      text: part,
    })],
  }
}

/** A multipart/form-data body with one `file` part, as the attachment upload route reads it. */
function multipartFile(name: string, contentType: string, data: Buffer): { body: Buffer, boundary: string } {
  const boundary = `kanso-mcp-${crypto.randomUUID()}`
  // Quotes and line breaks would end the header value; the route keeps the name as given otherwise.
  const filename = name.replace(/["\r\n\\]/g, '_')
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`
  return { body: Buffer.concat([Buffer.from(head, 'utf8'), data, Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')]), boundary }
}

/** One MCP tool for an in-process caller (the built-in assistant). */
export interface McpTool {
  name: string
  description: string
  /** JSON Schema of the arguments. */
  inputSchema: Record<string, unknown>
  readOnly: boolean
  destructive: boolean
  /** Validates the arguments and runs the tool; API errors come back as `isError` text. */
  run: (args: Record<string, unknown>) => Promise<{ text: string, isError: boolean }>
}

/**
 * The MCP tools as plain functions, for the built-in assistant: the same tools
 * and routes as POST /api/mcp, called as `caller` (its session cookie), so the
 * routes and RLS decide what they see and change. `batch` is left out.
 */
export function mcpTools(caller: McpCaller): McpTool[] {
  const { registry } = buildMcpServer(caller)
  const tools: McpTool[] = []
  for (const [name, entry] of registry) {
    if (name === 'batch') continue
    const schema = entry.shape ? z.object(entry.shape) : z.object({})
    const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>
    delete json.$schema
    tools.push({
      name,
      description: entry.description ?? name,
      inputSchema: json,
      readOnly: entry.annotations?.readOnlyHint === true,
      destructive: entry.annotations?.destructiveHint === true,
      async run(args) {
        const parsed = schema.safeParse(args)
        if (!parsed.success) {
          const issue = parsed.error.issues[0]!
          return { text: `400 ${issue.path.join('.') || 'arguments'}: ${issue.message}`, isError: true }
        }
        try {
          const out = entry.shape ? await entry.callback(parsed.data, {}) : await entry.callback({})
          const text = out.content.map(c => (c.type === 'text' ? c.text : `[${c.type}]`)).join('')
          return { text, isError: out.isError === true }
        }
        catch (err) {
          if (err instanceof ToolError) return { text: err.message, isError: true }
          throw err
        }
      },
    })
  }
  return tools
}
