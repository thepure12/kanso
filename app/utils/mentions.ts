/**
 * @mentions in comments are stored in the Markdown body as
 * `@[Name](user:<uuid>)`; the database (app.comment_mentions) reads the ids and
 * notifies those people. The name is only for display.
 */
export const MENTION_PATTERN = /@\[([^\]]*)\]\(user:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/gi

export function mentionToken(m: { userId: string, name: string }): string {
  return `@[${m.name.replace(/[[\]()]/g, '')}](user:${m.userId})`
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

/** Turns mention tokens into `<span class="mention">` before the Markdown is parsed. */
export function renderMentions(text: string): string {
  return text.replace(MENTION_PATTERN, (_, name: string) => `<span class="mention">@${escapeHtml(name)}</span>`)
}

/**
 * The `@query` being typed right before the caret, if any: `@` at the start or
 * after whitespace, followed by up to 30 characters without spaces.
 */
export function mentionQuery(text: string, caret: number): { start: number, query: string } | null {
  const m = /(^|\s)@([^\s@[\]()]{0,30})$/.exec(text.slice(0, caret))
  return m ? { start: caret - m[2]!.length - 1, query: m[2]! } : null
}

/** A picked mention inside editor text: `text.slice(start, end)` is `@Name`. */
export interface MentionRange { start: number, end: number, userId: string, name: string }

/** Editor text: the stored body with every token shown as `@Name`, plus where those mentions are. */
export interface MentionText { text: string, mentions: MentionRange[] }

/** Stored body (with tokens) → editor text. */
export function parseMentionText(stored: string): MentionText {
  const mentions: MentionRange[] = []
  let text = ''
  let last = 0
  for (const m of stored.matchAll(MENTION_PATTERN)) {
    text += stored.slice(last, m.index)
    const shown = `@${m[1]}`
    mentions.push({ start: text.length, end: text.length + shown.length, userId: m[2]!, name: m[1]! })
    text += shown
    last = m.index + m[0].length
  }
  return { text: text + stored.slice(last), mentions }
}

/** Editor text → stored body: each mention range becomes its token again. */
export function serializeMentionText({ text, mentions }: MentionText): string {
  let out = ''
  let last = 0
  for (const m of [...mentions].sort((a, b) => a.start - b.start)) {
    out += text.slice(last, m.start) + mentionToken(m)
    last = m.end
  }
  return out + text.slice(last)
}

/**
 * Replaces `text.slice(start, end)` with `insert`. Mentions before the change stay, those after it
 * shift, and any mention the change touches inside becomes plain text (inserting right at a
 * mention's edge leaves it whole).
 */
export function replaceMentionText(state: MentionText, start: number, end: number, insert: string): MentionText {
  const delta = insert.length - (end - start)
  const mentions: MentionRange[] = []
  for (const m of state.mentions) {
    if (m.end <= start) mentions.push(m)
    else if (m.start >= end) mentions.push({ ...m, start: m.start + delta, end: m.end + delta })
  }
  return { text: state.text.slice(0, start) + insert + state.text.slice(end), mentions }
}

/**
 * The mentions after the editor's text changed from `state.text` to `next` by some edit (typing,
 * paste, cut, native undo): the changed span is found by comparing both ends. `caret` (the
 * selection start before the edit, when known) keeps the change from being placed earlier than
 * it was, e.g. typing `@` right before `@Ann`.
 */
export function mentionTextAfterEdit(state: MentionText, next: string, caret?: number | null): MentionText {
  const old = state.text
  let prefix = 0
  const maxPrefix = Math.min(old.length, next.length, caret ?? Infinity)
  while (prefix < maxPrefix && old[prefix] === next[prefix]) prefix++
  let suffix = 0
  const maxSuffix = Math.min(old.length, next.length) - prefix
  while (suffix < maxSuffix && old[old.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix++
  return replaceMentionText(state, prefix, old.length - suffix, next.slice(prefix, next.length - suffix))
}

/** The mention with the caret strictly inside it, if any. */
export function mentionAround(mentions: MentionRange[], caret: number): MentionRange | undefined {
  return mentions.find(m => m.start < caret && caret < m.end)
}

/** Widens a selection so it covers every mention it touches (for deleting mentions whole). */
export function widenToMentions(mentions: MentionRange[], start: number, end: number): [number, number] {
  for (const m of mentions) {
    if (m.start < end && m.end > start) {
      start = Math.min(start, m.start)
      end = Math.max(end, m.end)
    }
  }
  return [start, end]
}
