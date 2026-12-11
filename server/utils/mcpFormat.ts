import type { BoardButton } from '#shared/buttons'
import { tokenUsageTotals } from '#shared/tokenUsage'
import type { BoardActivity, BoardDetail, Card, CardDetail, CardRecurrence, ColumnRule, FieldValue, SavedView } from '#shared/types/board'
import { actorLabel, describeActivity } from '../../app/utils/activityText'
import { serverI18n } from './i18n'

/**
 * Compact views of API responses for MCP tools: names instead of ids where an
 * agent needs to read them, ids kept where it needs to act, and display-only
 * data (backgrounds, positions, outlines) left out to save context. Colours of
 * columns, tags and column tags stay so agents can change them.
 */

/** Activity entries returned per card; the dialog's full history is not needed by agents. */
const ACTIVITY_LIMIT = 20

function fieldValues(board: BoardDetail, values: Record<string, FieldValue>) {
  const out: Record<string, FieldValue> = {}
  for (const f of board.fields) {
    const v = values[f.id]
    if (v === undefined) continue
    out[f.name] = f.kind === 'select' ? (f.options.find(o => o.id === v)?.label ?? v) : v
  }
  return out
}

interface BlockState { blocked: Set<string>, blocking: Set<string> }

/**
 * As in the UI: `blocked` = cards with a 'blocks' link from a card still open
 * (on the board, not marked complete, not in the last column); `blocking` = open cards that
 * block another open card.
 */
function blockState(board: BoardDetail): BlockState {
  const done = board.columns.at(-1)?.id
  const byId = new Map(board.cards.map(c => [c.id, c]))
  const open = (id: string) => {
    const c = byId.get(id)
    return !!c && !c.completedAt && c.columnId !== done
  }
  const blocked = new Set<string>()
  const blocking = new Set<string>()
  for (const c of board.cards) {
    const openBlockers = c.blockerIds.filter(open)
    if (openBlockers.length) blocked.add(c.id)
    if (open(c.id)) for (const id of openBlockers) blocking.add(id)
  }
  return { blocked, blocking }
}

function cardSummary(board: BoardDetail, card: Card, { blocked, blocking }: BlockState) {
  const tagName = new Map(board.tags.map(t => [t.id, t.name]))
  const personName = new Map(board.members.map(m => [m.userId, m.name]))
  return {
    id: card.id,
    title: card.title,
    columnId: card.columnId,
    tags: card.tagIds.map(id => tagName.get(id) ?? id),
    assignees: card.assigneeIds.map(id => personName.get(id) ?? id),
    startDate: card.startDate,
    dueDate: card.dueDate,
    priority: card.priority,
    estimate: card.estimate,
    checklist: card.checklist.total ? card.checklist : undefined,
    comments: card.commentCount || undefined,
    blocked: blocked.has(card.id) || undefined,
    blocks: blocking.has(card.id) || undefined,
    skipAutomations: card.skipAutomations || undefined,
    completed: card.completedAt ? true : undefined,
    repeats: card.recurring || undefined,
    stickers: card.stickers?.length ? card.stickers : undefined,
    fields: Object.keys(card.fields).length ? fieldValues(board, card.fields) : undefined,
  }
}

/** A column rule with the name of the tag, person or button it names next to its id. */
function columnRuleForAgent(board: BoardDetail, rule: ColumnRule) {
  if ('tagId' in rule) return { ...rule, tag: board.tags.find(t => t.id === rule.tagId)?.name }
  if ('userId' in rule) return { ...rule, user: board.members.find(m => m.userId === rule.userId)?.name }
  if ('buttonId' in rule) return { ...rule, button: board.buttons.find(b => b.id === rule.buttonId)?.name }
  return rule
}

/** A saved view flattened, with the column group called a column tag as everywhere in MCP. */
export function savedViewForAgent({ config: { columnGroupId, ...config }, ...view }: SavedView) {
  return { ...view, ...config, columnTagId: columnGroupId }
}

/** A template's schedule with the target column's name next to its id. */
function recurrenceForAgent(board: BoardDetail, { templateId: _templateId, ...r }: CardRecurrence) {
  return { ...r, column: board.columns.find(c => c.id === r.columnId)?.title }
}

/** A repeating card's schedule for get_card (nextRunAt = the next card's due date), or nothing. */
function repeatForAgent(board: BoardDetail, card: Card) {
  const r = board.recurrences.find(r => r.templateId === card.id)
  if (!r) return {}
  const { dueInDays: _dueInDays, lastRunAt: _lastRunAt, ...rest } = recurrenceForAgent(board, r)
  return { recurrence: rest }
}

export function boardForAgent(board: BoardDetail) {
  const blocked = blockState(board)
  return {
    id: board.id,
    name: board.name,
    yourRole: board.role,
    archived: board.archivedAt !== null,
    team: board.team?.name ?? null,
    accent: board.accent,
    columns: board.columns.map(c => ({
      id: c.id,
      title: c.title,
      description: c.description ?? undefined,
      color: c.color ?? undefined,
      wipLimit: c.wipLimit ?? undefined,
      watching: board.watchedColumnIds.includes(c.id) || undefined,
      rules: c.rules.length ? c.rules.map(r => columnRuleForAgent(board, r)) : undefined,
      cards: board.cards.filter(card => card.columnId === c.id).map(card => cardSummary(board, card, blocked)),
    })),
    tags: board.tags.map(t => ({ id: t.id, name: t.name, color: t.color })),
    columnTags: board.columnGroups.map(g => ({ id: g.id, name: g.name, color: g.color, columnIds: g.columnIds })),
    assigneeGroups: board.assigneeGroups.map(g => ({ id: g.id, name: g.name, userIds: g.userIds })),
    accessGroups: board.accessGroups.length
      ? board.accessGroups.map(({ access: { columnGroups, groupId: _groupId, ...access }, ...g }) => ({ ...g, access: { ...access, columnTags: columnGroups } }))
      : undefined,
    savedViews: board.savedViews.map(savedViewForAgent),
    automations: board.automations,
    rules: board.rules,
    agentRules: board.agentRules.map(({ instructions: _instructions, ...r }) => ({
      ...r, bot: board.members.find(m => m.userId === r.botId)?.name ?? r.botId,
    })),
    scheduledActions: board.scheduledActions,
    members: board.members.map(m => ({ userId: m.userId, name: m.name, ...(m.isBot ? { bot: true } : { email: m.email }), role: m.role })),
    fields: board.fields.map(f => ({
      id: f.id, name: f.name, kind: f.kind, showOnCard: f.showOnCard,
      // Option ids are what set_field_value takes; colours so update_field can keep them.
      options: f.kind === 'select' ? f.options.map(o => ({ id: o.id, label: o.label, color: o.color })) : undefined,
    })),
    templates: board.templates.map((t) => {
      const recurrence = board.recurrences.find(r => r.templateId === t.id)
      return { id: t.id, title: t.title, column: board.columns.find(c => c.id === t.columnId)?.title, ...(recurrence ? { recurrence: recurrenceForAgent(board, recurrence) } : {}) }
    }),
    buttons: board.buttons.map(buttonForAgent),
  }
}

/**
 * A button as run_button needs it: card buttons with the columns they are
 * offered in (null = every column) and the cards they were added to one by one.
 */
export function buttonForAgent(b: BoardButton) {
  return {
    id: b.id,
    name: b.name,
    scope: b.scope,
    shared: b.shared,
    tooltip: b.tooltip ?? undefined,
    ...(b.scope === 'card' ? { columnIds: b.columnIds, cardIds: b.cardIds.length ? b.cardIds : undefined } : {}),
    steps: b.steps,
  }
}

export function cardForAgent(board: BoardDetail, card: Card, detail: CardDetail) {
  const column = board.columns.find(c => c.id === card.columnId)
  return {
    ...cardSummary(board, card, blockState(board)),
    boardId: board.id,
    column: column?.title,
    description: card.description,
    checklists: detail.checklists.map(l => ({
      id: l.id,
      name: l.name,
      items: l.items.map(i => ({
        id: i.id, text: i.text, done: i.done,
        ...(i.assigneeId ? { assignee: board.members.find(m => m.userId === i.assigneeId)?.name ?? i.assigneeId } : {}),
        ...(i.dueDate ? { dueDate: i.dueDate } : {}),
      })),
    })),
    comments: detail.comments.map(c => ({
      id: c.id, author: c.authorName ?? c.importedAuthor, body: c.body, createdAt: c.createdAt,
      ...(c.updatedAt !== c.createdAt ? { updatedAt: c.updatedAt } : {}),
      ...(c.reactions.length ? { reactions: c.reactions.map(r => ({ emoji: r.emoji, count: r.count, ...(r.mine ? { mine: true } : {}) })) } : {}),
    })),
    links: detail.links.map(l => ({ id: l.id, kind: l.kind, direction: l.direction, card: { id: l.card.id, title: l.card.title, column: l.card.columnTitle, completed: l.card.completed || undefined } })),
    attachments: detail.attachments.map(a => ({ id: a.id, name: a.name, contentType: a.contentType, size: a.size })),
    timeMinutes: detail.timeTotal,
    timeEntries: detail.timeEntries.map(t => ({ id: t.id, user: t.userName, minutes: t.minutes, spentOn: t.spentOn, ...(t.note ? { note: t.note } : {}) })),
    ...(detail.tokenUsage.length ? { tokenUsage: tokenUsageForAgent(detail) } : {}),
    ...repeatForAgent(board, card),
    watchers: detail.watchers.map(w => w.name),
    watching: detail.watching,
    reminders: detail.reminders.map(r => ({
      id: r.id,
      remindAt: r.remindAt,
      ...(r.beforeDueDays !== null ? { beforeDueDays: r.beforeDueDays, time: r.dueTime, timeZone: r.timeZone } : {}),
      ...(r.note ? { note: r.note } : {}),
      ...(r.sentAt ? { sentAt: r.sentAt } : {}),
    })),
    recentActivity: detail.activity.slice(0, ACTIVITY_LIMIT).map(a => ({ kind: a.kind, actor: a.actorName, data: a.data, at: a.createdAt })),
  }
}

/** Token usage of a card for get_card: totals per model and the entries, zero counts left out. */
function tokenUsageForAgent(detail: CardDetail) {
  const counts = (t: { inputTokens: number, outputTokens: number, cacheReadTokens: number, cacheWriteTokens: number, costUsd: number | null }) => ({
    inputTokens: t.inputTokens,
    outputTokens: t.outputTokens,
    ...(t.cacheReadTokens ? { cacheReadTokens: t.cacheReadTokens } : {}),
    ...(t.cacheWriteTokens ? { cacheWriteTokens: t.cacheWriteTokens } : {}),
    ...(t.costUsd !== null ? { costUsd: Math.round(t.costUsd * 1e6) / 1e6 } : {}),
  })
  const { models, total } = tokenUsageTotals(detail.tokenUsage)
  return {
    total: counts(total),
    byModel: models.map(m => ({ model: m.model, entries: m.entries, ...counts(m) })),
    entries: detail.tokenUsage.map(e => ({
      id: e.id, by: e.userName, ...(e.model ? { model: e.model } : {}), ...counts(e), ...(e.note ? { note: e.note } : {}), at: e.createdAt,
    })),
  }
}

/** Activity text for agents is English, like API error messages. */
const activityI18n = serverI18n('en')

/** One board feed entry: who did what to which card, as one sentence plus the ids to act on. */
export function activityForAgent(a: BoardActivity) {
  return {
    at: a.createdAt,
    kind: a.kind,
    cardId: a.cardId,
    card: a.cardTitle,
    actor: actorLabel(a.actorName, a, activityI18n),
    text: describeActivity(a, activityI18n),
  }
}
