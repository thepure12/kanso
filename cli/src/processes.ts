import { execFile } from 'node:child_process'
import { access, constants, readFile } from 'node:fs/promises'
import { posix, win32 } from 'node:path'

/** Portable bits of `kanso agent run`: shell commands, stopping a run with everything it started, finding programs. */

export type Platform = NodeJS.Platform

function pathFor(platform: Platform) {
  return platform === 'win32' ? win32 : posix
}

/** How to run a shell command line: `sh -c` on Linux/macOS, `cmd.exe /d /s /c "..."` on Windows (as Node's own `shell: true`). */
export function shellCommand(command: string, platform: Platform, env: Record<string, string | undefined> = {}): { file: string, args: string[], verbatim: boolean } {
  if (platform === 'win32') return { file: env.ComSpec || env.COMSPEC || 'cmd.exe', args: ['/d', '/s', '/c', `"${command}"`], verbatim: true }
  return { file: '/bin/sh', args: ['-c', command], verbatim: false }
}

/**
 * Stops a run and what it started. POSIX: the run's process group (it was spawned detached), SIGTERM first.
 * Windows has neither groups nor SIGTERM for console programs: `taskkill /T /F` ends the whole tree at once.
 */
export function killTree(pid: number, signal: 'SIGTERM' | 'SIGKILL', platform: Platform): void {
  if (platform === 'win32') {
    execFile('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true }, () => {})
    return
  }
  try {
    process.kill(-pid, signal)
  } catch {}
}

/** Extensions Windows tries for a bare program name (PATHEXT), lower case. */
function pathExts(platform: Platform, pathext: string | undefined): string[] {
  if (platform !== 'win32') return ['']
  return (pathext || '.COM;.EXE;.BAT;.CMD').split(';').map(e => e.trim().toLowerCase()).filter(Boolean)
}

/** Where `program` may be: the path itself when it has a directory part, else each PATH entry (Windows: with each PATHEXT extension). */
export function programCandidates(program: string, pathVar: string | undefined, cwd: string, platform: Platform, pathext?: string): string[] {
  const p = pathFor(platform)
  const hasDir = platform === 'win32' ? /[\\/]/.test(program) : program.includes('/')
  const exts = pathExts(platform, pathext)
  const withExts = (base: string) => platform === 'win32' && exts.includes(p.extname(base).toLowerCase()) ? [base] : exts.map(e => base + e)
  if (hasDir) return withExts(p.resolve(cwd, program))
  const dirs = (pathVar ?? '').split(p.delimiter).filter(d => d && p.isAbsolute(d))
  return dirs.flatMap(d => withExts(p.join(d, program)))
}

/** The absolute path of a program: as given when it has a directory part, else the first executable match on PATH. */
export async function findProgram(program: string, pathVar: string | undefined, cwd: string, platform: Platform = process.platform, pathext?: string): Promise<string | null> {
  for (const c of programCandidates(program, pathVar, cwd, platform, pathext)) {
    if (await access(c, constants.X_OK).then(() => true, () => false)) return c
  }
  return null
}

/**
 * The JavaScript file an npm `.cmd` shim runs (`"%dp0%\node_modules\...\cli.js" %*`), relative to the shim's
 * directory; null when the text is not such a shim.
 */
export function shimTarget(shimText: string): string | null {
  const m = /"%~?dp0%?\\([^"%]+\.[cm]?js)"/i.exec(shimText)
  return m ? m[1]! : null
}

/**
 * How to start Claude Code without a shell. Linux/macOS: the program as given. Windows: `claude.exe` (native
 * install) directly; an npm `claude.cmd` shim through node and the script it names, because a `.cmd` would need
 * cmd.exe, which would also parse the prompt (card text) as a command line.
 */
export async function claudeCommand(bin: string, opts: { platform: Platform, env: Record<string, string | undefined>, cwd: string, node: string }): Promise<{ file: string, args: string[] }> {
  if (opts.platform !== 'win32') return { file: bin, args: [] }
  const found = await findProgram(bin, opts.env.PATH ?? opts.env.Path, opts.cwd, 'win32', opts.env.PATHEXT)
  if (!found) throw new Error(`${bin} was not found on PATH; install Claude Code (and log in) first, or set KANSO_CLAUDE_BIN.`)
  const ext = win32.extname(found).toLowerCase()
  if (ext === '.exe' || ext === '.com') return { file: found, args: [] }
  if (ext === '.cmd' || ext === '.bat') {
    const target = shimTarget(await readFile(found, 'utf8').catch(() => ''))
    if (target) return { file: opts.node, args: [win32.join(win32.dirname(found), target)] }
  }
  throw new Error(`Cannot start ${found} without a shell; set KANSO_CLAUDE_BIN to claude.exe (the native Claude Code install) or to an npm claude.cmd.`)
}
