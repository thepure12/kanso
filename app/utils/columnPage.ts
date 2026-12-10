/**
 * The column page (/boards/:id/lists/:columnId): one column of a board shown on its own,
 * in one of three layouts. The layout is a personal choice for every column page,
 * kept in localStorage `kanban:column-page:layout` (`list` until it loads after mount).
 */
export const columnPageLayouts = ['list', 'grid', 'table'] as const
export type ColumnPageLayout = typeof columnPageLayouts[number]

export const columnPageLayoutKey = 'kanban:column-page:layout'

export function parseColumnPageLayout(value: unknown): ColumnPageLayout {
  return columnPageLayouts.includes(value as ColumnPageLayout) ? value as ColumnPageLayout : 'list'
}

export const columnPagePath = (boardId: string, columnId: string) => `/boards/${boardId}/lists/${columnId}`

/**
 * A card description (Markdown) as one line of plain text for a card's front, cut to `max`
 * characters: mentions become `@Name`, images `[name]`, links their text; headings, quotes,
 * list markers, emphasis and code fences go.
 */
export function descriptionExcerpt(text: string, max = 300): string {
  const plain = text
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/@\[([^\]]*)\]\(user:[^)]*\)/g, '@$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, name: string) => name ? `[${name}]` : ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)/gm, '')
    .replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm, ' ')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/(^|[\s(])[*_]+(?=\S)/g, '$1')
    .replace(/(\S)[*_]+(?=[\s.,;:!?)]|$)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain
}
