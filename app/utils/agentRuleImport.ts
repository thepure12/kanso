import type { AgentRule, NewAgentRule } from '#shared/types/board'

/** What a board offers to map an agent rule onto: its columns, card tags and bots. */
export interface AgentRuleBoard {
  columns: { id: string, title: string }[]
  tags: { id: string, name: string }[]
  botIds: string[]
}

/** Why a rule cannot be imported: a column or tag it names has no match by name on the target board. */
export type AgentRuleImportProblem =
  | { kind: 'column', name: string }
  | { kind: 'tag', name: string }
  | { kind: 'moveColumn', name: string }

export interface AgentRuleImportItem {
  source: AgentRule
  /** The rule for the target board, or null when something it names is missing there. */
  rule: NewAgentRule | null
  problems: AgentRuleImportProblem[]
  /** Whether the rule keeps its bot (a bot on both boards) rather than taking `fallbackBotId`. */
  sameBot: boolean
}

const key = (s: string) => s.trim().toLocaleLowerCase()

function byName<T>(items: T[], name: (x: T) => string, wanted: string): T | undefined {
  const k = key(wanted)
  return items.find(x => key(name(x)) === k)
}

/**
 * Maps another board's agent rules onto `target`: columns and card tags by name (case-insensitive),
 * the bot kept when it is also a bot of the target board (account or team bots), else `fallbackBotId`.
 * A column or tag without a match makes the rule unimportable: dropping it would widen the rule.
 */
export function mapAgentRules(
  rules: AgentRule[], source: AgentRuleBoard, target: AgentRuleBoard, fallbackBotId: string | null,
): AgentRuleImportItem[] {
  const column = (id: string | null, kind: 'column' | 'moveColumn', problems: AgentRuleImportProblem[]) => {
    if (!id) return null
    const name = source.columns.find(c => c.id === id)?.title
    const match = name === undefined ? undefined : byName(target.columns, c => c.title, name)
    if (!match) problems.push({ kind, name: name ?? '?' })
    return match?.id ?? null
  }
  return rules.map((r) => {
    const problems: AgentRuleImportProblem[] = []
    const columnId = column(r.columnId, 'column', problems)
    let tagId: string | null = null
    if (r.tagId) {
      const name = source.tags.find(x => x.id === r.tagId)?.name
      const match = name === undefined ? undefined : byName(target.tags, x => x.name, name)
      if (!match) problems.push({ kind: 'tag', name: name ?? '?' })
      tagId = match?.id ?? null
    }
    const moveColumnId = column(r.moveColumnId, 'moveColumn', problems)
    const sameBot = target.botIds.includes(r.botId)
    const botId = sameBot ? r.botId : fallbackBotId
    const rule: NewAgentRule | null = problems.length || !botId
      ? null
      : {
          name: r.name, botId, event: r.event, columnId, tagId, instructions: r.instructions,
          moveColumnId, comment: r.comment, settleSeconds: r.settleSeconds, active: r.active,
        }
    return { source: r, rule, problems, sameBot }
  })
}
