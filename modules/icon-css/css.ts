// Build-time helpers of the icon-css module (see index.ts); pure, so unit tests run them.
import { getIconsCSS } from '@iconify/utils/lib/css/icons'

export type IconSet = Parameters<typeof getIconsCSS>[0]

/**
 * Icon names (`collection:name`) mentioned in the sources as `i-<collection>-<name>`,
 * the form the app and Nuxt UI use. The longest collection prefix wins, as in
 * @nuxt/icon's `useResolvedName` (`i-simple-icons-github` is `simple-icons:github`).
 */
export function collectIconNames(sources: string[], collections: string[]) {
  const byLength = [...collections].sort((a, b) => b.length - a.length)
  const names = new Set<string>()
  for (const source of sources) {
    for (const [, bare] of source.matchAll(/\bi-([a-z0-9]+(?:-[a-z0-9]+)+)/g)) {
      const collection = byLength.find(c => bare!.startsWith(c + '-'))
      if (collection) names.add(`${collection}:${bare!.slice(collection.length + 1)}`)
    }
  }
  return [...names].sort()
}

export interface IconCssOptions {
  /** @nuxt/icon's `cssSelectorPrefix` (`i-`). */
  prefix: string
  /** `cssWherePseudo`: wrap each selector in `:where()`. */
  where: boolean
  /** `cssLayer` (Nuxt UI sets `base`). */
  layer?: string
}

/**
 * The CSS @nuxt/icon would insert for these icons, one rule per icon under the
 * selector it looks for (`.i-lucide\:x`, in `:where()` when configured), plus one
 * shared rule for the common mask properties. Unknown names are left out.
 */
export function iconsCss(names: string[], sets: Record<string, IconSet>, options: IconCssOptions) {
  const byCollection = new Map<string, string[]>()
  for (const name of names) {
    const [collection, icon] = name.split(':') as [string, string]
    if (!sets[collection]) continue
    byCollection.set(collection, [...byCollection.get(collection) ?? [], icon])
  }
  const parts: string[] = []
  for (const [collection, icons] of byCollection) {
    const escaped = `.${options.prefix}${collection}:{name}`.replace(/([^\w{}.-])/g, '\\$1')
    const css = getIconsCSS(sets[collection]!, icons, {
      iconSelector: options.where ? `:where(${escaped})` : escaped,
      format: 'compressed',
    })
    // Names the set does not have come back as comments; drop them.
    parts.push(css.replace(/\/\*[^*]*\*\/\n?/g, '').trim())
  }
  const css = parts.join('\n')
  return options.layer ? `@layer ${options.layer} {\n${css}\n}\n` : css + '\n'
}
