import { access, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, resolve } from 'node:path'
import { CliError, UsageError } from './io.ts'

/** Helpers of `kanso agent install` / `uninstall` shared by the service hosts (`services/`). */

/** The agent's name (--name): letters, digits, "_" and "-"; none = the plain kanso-agent unit. */
export function checkAgentName(name: string | undefined): string | undefined {
  if (name === undefined || name === '') return undefined
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(name)) throw new UsageError(`Invalid --name "${name}" (up to 40 letters, digits, "_" and "-").`)
  return name
}

/** PATH for the unit: node's and claude's directories first, then the absolute entries of the current PATH. */
export function unitPath(dirs: string[], current: string | undefined): string {
  const all = [...dirs, ...(current ?? '').split(delimiter)].filter(d => d && isAbsolute(d))
  return [...new Set(all)].join(delimiter)
}

/**
 * The environment file: KANSO_URL, KANSO_TOKEN (and extra entries), single-quoted. systemd reads it without
 * expanding anything; `agent run --env-file` reads the same lines. `backslashes`: allowed (Windows paths) when
 * only kanso reads the file.
 */
export function envFile(url: string, token: string, extra: Record<string, string> = {}, backslashes = false): string {
  const entries = { KANSO_URL: url, KANSO_TOKEN: token, ...extra }
  for (const v of Object.values(entries)) {
    if (/['\n\r]/.test(v) || (!backslashes && v.includes('\\'))) throw new CliError('The site URL, token or a path contains characters the environment file cannot hold.')
  }
  return `# kanso agent: the site and token the agent uses. Keep this file private.\n${Object.entries(entries).map(([k, v]) => `${k}='${v}'\n`).join('')}`
}

/** Keys `agent run --env-file` takes from the file. */
const envFileKeys = new Set(['KANSO_URL', 'KANSO_TOKEN', 'KANSO_CLAUDE_BIN'])

/** Reads an environment file written by envFile: KEY='value' or KEY=value lines, # comments. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = /^([A-Z_][A-Z0-9_]*)=(?:'([^']*)'|"([^"]*)"|(\S*))$/.exec(line)
    if (!m) throw new CliError(`Unreadable line in the environment file: ${line.slice(0, 40)}`)
    if (envFileKeys.has(m[1]!)) out[m[1]!] = m[2] ?? m[3] ?? m[4] ?? ''
  }
  return out
}

/** kb_abcd… : enough to recognise the token in --dry-run output, never the token. */
export function maskToken(token: string): string {
  return `${token.slice(0, 7)}…`
}

/** Writes a file through a temp file in the same directory (dir created with `dirMode`). */
export async function writeFileAtomic(path: string, text: string | Uint8Array, mode: number, dirMode = 0o755): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: dirMode })
  const tmp = `${path}.${process.pid}.tmp`
  try {
    await writeFile(tmp, text, { mode })
    await rename(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true })
    throw new CliError(`Cannot write ${path}: ${(err as Error).message}`)
  }
}

/** An existing directory, as an absolute path. */
export async function checkWorkdir(dir: string, cwd: string): Promise<string> {
  const abs = resolve(cwd, dir)
  const s = await stat(abs).catch(() => null)
  if (!s?.isDirectory()) throw new UsageError(`--workdir ${dir}: no such directory.`)
  return abs
}

export function fileExists(path: string): Promise<boolean> {
  return access(path).then(() => true, () => false)
}
