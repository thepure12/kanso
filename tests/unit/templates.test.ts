import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

// vue is not a direct dependency; take the compiler Nuxt itself uses.
const nuxtRequire = createRequire(createRequire(import.meta.url).resolve('nuxt/package.json'))
const { compileTemplate, parse } = nuxtRequire('vue/compiler-sfc') as typeof import('vue/compiler-sfc')

// vue-tsc does not report every template compile error (a duplicate attribute passed
// typecheck and broke the board page with "500 Vite Error: Duplicate attribute."), so
// compile each component's template here.
const root = join(import.meta.dirname, '../..')

function vueFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return vueFiles(path)
    return entry.name.endsWith('.vue') ? [path] : []
  })
}

describe('Vue templates', () => {
  it.each(vueFiles(join(root, 'app')).map(f => relative(root, f)))('%s compiles', file => {
    const source = readFileSync(join(root, file), 'utf8')
    const { descriptor, errors } = parse(source, { filename: file })
    expect(errors.map(String)).toEqual([])
    if (!descriptor.template) return
    const result = compileTemplate({ source: descriptor.template.content, filename: file, id: file })
    expect(result.errors.map(String)).toEqual([])
  })
})
