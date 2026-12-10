import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { getIconCSS } from '@iconify/utils/lib/css/icon'
import { getIconData } from '@iconify/utils/lib/icon-set/get-icon'
import { describe, expect, it } from 'vitest'
import { collectIconNames, iconsCss, type IconSet } from '../../modules/icon-css/css'

const require = createRequire(import.meta.url)
const lucide = JSON.parse(readFileSync(require.resolve('@iconify-json/lucide/icons.json'), 'utf8')) as IconSet

describe('collectIconNames', () => {
  it('finds i-<collection>-<name> names, longest collection first', () => {
    const sources = [
      `<UIcon name="i-lucide-arrow-down-up" /> icon: 'i-lucide-x'`,
      `{ github: 'i-simple-icons-github', other: 'i-mdi-home' } multi-line ui-thing`,
      `"i-lucide-x"`,
    ]
    expect(collectIconNames(sources, ['lucide', 'simple-icons', 'simple']))
      .toEqual(['lucide:arrow-down-up', 'lucide:x', 'simple-icons:github'])
  })
})

describe('iconsCss', () => {
  const sets = { lucide }

  it('uses the selector @nuxt/icon looks for, inside its layer', () => {
    const css = iconsCss(['lucide:eye', 'lucide:arrow-down-up'], sets, { prefix: 'i-', where: true, layer: 'base' })
    expect(css.startsWith('@layer base {')).toBe(true)
    expect(css).toContain(':where(.i-lucide\\:eye){')
    expect(css).toContain(':where(.i-lucide\\:arrow-down-up){')
  })

  it('gives each icon the rules @nuxt/icon would insert for it', () => {
    // Applying the shared rule and the icon's own rule gives what getIconCSS makes for the icon alone.
    const css = iconsCss(['lucide:eye', 'lucide:kanban'], sets, { prefix: 'i-', where: false })
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selectors: m[1]!.split(','), body: m[2]! }))
    const declarations = (selector: string) => Object.fromEntries(rules
      .filter(r => r.selectors.includes(selector))
      .flatMap(r => r.body.split(/;(?=[\w-]+:)/).map(d => [d.slice(0, d.indexOf(':')), d.slice(d.indexOf(':') + 1)])))
    const single = getIconCSS(getIconData(lucide, 'eye')!, { iconSelector: '.i-lucide\\:eye', format: 'compressed' })
    const expected = Object.fromEntries(single.slice(single.indexOf('{') + 1, single.lastIndexOf('}')).split(/;(?=[\w-]+:)/).map(d => [d.slice(0, d.indexOf(':')), d.slice(d.indexOf(':') + 1)]))
    expect(declarations('.i-lucide\\:eye')).toEqual(expected)
  })

  it('leaves out unknown icons and collections', () => {
    const css = iconsCss(['lucide:no-such-icon', 'mdi:home', 'lucide:x'], sets, { prefix: 'i-', where: true })
    expect(css).not.toContain('no-such-icon')
    expect(css).not.toContain('mdi')
    expect(css).not.toContain('/*')
    expect(css).toContain(':where(.i-lucide\\:x)')
  })
})
