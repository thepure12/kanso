import type { ProgramResult } from '../io.ts'

/**
 * One service layer for `kanso agent install` / `uninstall` / `ls` / `status` / `start` / `stop` / `restart` /
 * `logs` and `agent serve`: systemd user units on Linux, launchd LaunchAgents on macOS, Task Scheduler
 * on Windows. A host only builds files and program calls; `commands/agent.ts` writes and runs them through
 * `Io`, so tests drive every host with fake programs on any system.
 */

export type RunProgram = (file: string, args: string[]) => Promise<ProgramResult>

/** What the service runs: `<node> <script> agent run <runArgs>` in `workdir`. */
export interface AgentServiceSpec {
  name: string | undefined
  workdir: string
  node: string
  script: string
  /** Arguments after `agent run` (the host may add --env-file / --log-file). */
  runArgs: string[]
  /** PATH for the service (hosts that set one). */
  path: string
  /** KANSO_CLAUDE_BIN when set. */
  env: Record<string, string>
  /** Comment lines naming the boards and columns (the arguments carry ids). */
  notes: string[]
  url: string
  token: string
}

/** What the agents page service runs: `<node> <script> agent serve --service [--log-file]` (`agent serve --install`). */
export interface ServerServiceSpec {
  node: string
  script: string
  /** Its working directory (the home directory). */
  workdir: string
  path: string
}

/** An installed agent's definition read back: the `agent run` arguments and what install noted. */
export interface AgentDefinition {
  /** Arguments after `agent run`, without the --env-file / --log-file the host added. */
  args: string[]
  workdir: string | null
  /** Install's comment lines: who it runs as, board and column names. */
  notes: string[]
}

export interface ServicePaths {
  /** The service's name for its manager: unit, launchd label or task name. */
  id: string
  /** The unit, plist or task XML. */
  definitionPath: string
  /** Site and token. */
  envPath: string
  /** Log file, null when the manager keeps the log (journald). */
  logPath: string | null
}

export interface ServiceFile {
  path: string
  content: string | Uint8Array
  /** Shown by --dry-run (the token masked by the caller). */
  preview: string
  mode: number
  dirMode: number
  /** Holds the token. */
  secret?: boolean
}

export interface ServiceCommand {
  file: string
  args: string[]
  /** A failure is fine (e.g. stopping what may not run). */
  optional?: boolean
}

export type ServiceState = 'running' | 'stopped' | 'failed' | 'not-installed' | 'unknown'

export interface ServiceStatus {
  state: ServiceState
  /** Manager's words: pid, last exit code, ... */
  detail: string
}

export interface ServiceHost {
  platform: 'linux' | 'darwin' | 'win32'
  /** "systemd", "launchd", "Task Scheduler" */
  manager: string
  paths: (name: string | undefined) => ServicePaths
  /** Definition and environment file, in the order to write them. */
  files: (spec: AgentServiceSpec, paths: ServicePaths) => ServiceFile[]
  /** Directories the manager needs before the start (launchd does not create log directories). */
  dirs: (paths: ServicePaths) => string[]
  /** Must succeed before anything is written; `probeError` explains a failure. */
  probe: () => ServiceCommand
  probeError: string
  /** After writing the files: register and (re)start. */
  install: (paths: ServicePaths) => ServiceCommand[]
  /** Before removing the files; the first one's success means "stopped". */
  uninstall: (paths: ServicePaths) => ServiceCommand[]
  /** After removing the files. */
  afterUninstall: (paths: ServicePaths) => ServiceCommand[]
  start: (paths: ServicePaths) => ServiceCommand[]
  stop: (paths: ServicePaths) => ServiceCommand[]
  restart: (paths: ServicePaths) => ServiceCommand[]
  status: (paths: ServicePaths, run: RunProgram) => Promise<ServiceStatus>
  /** The last `lines` lines of the agent's log. */
  logs: (paths: ServicePaths, lines: number, run: RunProgram) => Promise<string>
  /** Names of the installed agents (undefined = the unnamed one), from the definition files. */
  installed: () => Promise<(string | undefined)[]>
  /** How to follow the log by hand. */
  followHint: (paths: ServicePaths) => string
  /** Reads an installed agent's definition back (`agent serve`); null when it is missing or unreadable. */
  describe: (paths: ServicePaths) => Promise<AgentDefinition | null>
  /** The agents page as a service of its own; `envPath` is its settings file (port, host, access token). */
  serverPaths: () => ServicePaths
  /** The page service's definition (the settings file is written by the caller). */
  serverFiles: (spec: ServerServiceSpec, paths: ServicePaths) => ServiceFile[]
  /** Extra lines after a successful install (linger on Linux), and fields for --json. */
  afterInstall?: (run: RunProgram) => Promise<{ text: string, json: Record<string, unknown> }>
}

export interface HostContext {
  env: Record<string, string | undefined>
  home: string
  /** For launchd's gui/<uid> domain. */
  uid: number | undefined
}

/** Names from file names: `<prefix>[-<name>]<suffix>`. */
export function namesFrom(files: string[], prefix: string, suffix: string): (string | undefined)[] {
  const out: (string | undefined)[] = []
  for (const f of files) {
    if (!f.startsWith(prefix) || !f.endsWith(suffix)) continue
    const rest = f.slice(prefix.length, f.length - suffix.length)
    if (rest === '') out.push(undefined)
    else if (/^-[a-z0-9][a-z0-9_-]{0,39}$/i.test(rest)) out.push(rest.slice(1))
  }
  // sort() puts undefined last without asking the comparator: the unnamed agent goes first by hand.
  const named = out.filter((n): n is string => n !== undefined).sort((a, b) => a.localeCompare(b))
  return out.includes(undefined) ? [undefined, ...named] : named
}

/** The last `n` lines of a text. */
export function lastLines(text: string, n: number): string {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines.slice(-n).map(l => `${l}\n`).join('')
}

/** `program arg "arg with space"`: for --dry-run and messages only, never run through a shell. */
export function commandText(c: ServiceCommand): string {
  return [c.file, ...c.args].map(a => /^[\w@%+=:,./\\-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`).join(' ')
}

/** The env/config directory base: $XDG_CONFIG_HOME, else ~/.config (as config.json). */
export function configBase(ctx: HostContext, join: (...p: string[]) => string): string {
  return ctx.env.XDG_CONFIG_HOME || join(ctx.home, '.config')
}

/** Drops the --env-file / --log-file options a host adds to `agent run`. */
export function withoutHostArgs(args: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--env-file' || args[i] === '--log-file') i++
    else out.push(args[i]!)
  }
  return out
}

/** The arguments after `agent run` in a full command line. */
export function runArgsOf(all: string[]): string[] {
  const at = all.findIndex((a, i) => a === 'agent' && all[i + 1] === 'run')
  return at >= 0 ? withoutHostArgs(all.slice(at + 2)) : []
}
