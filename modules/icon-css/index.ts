// Ships the CSS of every icon the app uses in the main stylesheet.
//
// @nuxt/icon (CSS mode) adds a separate <style> element, wrapped in
// `@layer base`, the first time each icon shows up on the client. In Chrome
// every such insert recalculates the style of the whole page and lays it out
// again: on a board with a few hundred cards that is 50-100 ms per insert, and
// the first card dialog, menu or toast of a visit inserts several. With the
// CSS already in the stylesheet, @nuxt/icon finds the selectors when it scans
// the page's stylesheets (`getAllSelectors`) and inserts nothing. Icons this
// scan misses (names built at runtime) still work, through that insert.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { addTemplate, defineNuxtModule } from 'nuxt/kit'
import { collectIconNames, iconsCss, type IconSet } from './css'

export default defineNuxtModule({
  meta: { name: 'icon-css' },
  setup(_options, nuxt) {
    const require = createRequire(import.meta.url)
    const template = addTemplate({
      filename: 'kanso-icons.css',
      write: true,
      async getContents() {
        const files: string[] = []
        for (const dir of ['app', 'shared']) {
          const root = join(nuxt.options.rootDir, dir)
          for (const f of await readdir(root, { recursive: true })) if (/\.(vue|ts)$/.test(f)) files.push(join(root, f))
        }
        const sources = await Promise.all(files.map(f => readFile(f, 'utf8')))
        // Nuxt UI's own icons (chevrons, close, loading...): its defaults in the app config.
        sources.push(JSON.stringify((nuxt.options.appConfig.ui as { icons?: unknown } | undefined)?.icons ?? {}))
        const options = (nuxt.options.appConfig.icon ?? {}) as { cssSelectorPrefix?: string, cssWherePseudo?: boolean, cssLayer?: string }
        const sets: Record<string, IconSet> = {}
        for (const collection of ['lucide', 'simple-icons']) {
          sets[collection] = JSON.parse(await readFile(require.resolve(`@iconify-json/${collection}/icons.json`), 'utf8'))
        }
        return iconsCss(collectIconNames(sources, Object.keys(sets)), sets, {
          prefix: options.cssSelectorPrefix ?? 'i-',
          where: options.cssWherePseudo ?? true,
          layer: options.cssLayer,
        })
      },
    })
    nuxt.options.css.push(template.dst)
  },
})
