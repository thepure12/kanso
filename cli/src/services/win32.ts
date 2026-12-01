import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { envFile } from '../agentInstall.ts'
import { CliError, UsageError } from '../io.ts'
import { tailFile } from './logFile.ts'
import {
  type AgentDefinition, type AgentServiceSpec, configBase, type HostContext, namesFrom, runArgsOf, type ServerServiceSpec, type ServiceHost,
} from './types.ts'

/**
 * Windows: a Task Scheduler task `kanso-agent[-<name>]` that starts at logon as the user (limited rights, no
 * admin, no stored password), restarted after a failure, without the 72-hour limit. It is created from an XML
 * definition (`schtasks /Create /XML`; the plain options cannot turn the time limit off). The runner reads site
 * and token from the environment file (`agent run --env-file`, ACL: only the user) and writes its own log
 * (`--log-file`, under %LOCALAPPDATA%\kanso\logs).
 */

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** One argument on a Windows command line, quoted for CommandLineToArgvW (how node.exe splits its arguments). */
export function windowsArg(arg: string): string {
  if (arg && !/[\s"]/.test(arg)) return arg
  let out = '"'
  let slashes = 0
  for (const ch of arg) {
    if (ch === '\\') {
      slashes++
      continue
    }
    out += ch === '"' ? `${'\\'.repeat(slashes * 2 + 1)}"` : `${'\\'.repeat(slashes)}${ch}`
    slashes = 0
  }
  return `${out}${'\\'.repeat(slashes * 2)}"`
}

/** Task Scheduler expands %VARIABLES% in the action and has no escape for %; a task line holds no line breaks. */
function checkTaskText(text: string, what: string): string {
  if (/[%\r\n]/.test(text)) throw new UsageError(`${what} cannot hold "%" or line breaks in a Windows scheduled task: ${text.slice(0, 60)}`)
  return text
}

/** The task's user: DOMAIN\user. */
export function taskUser(env: Record<string, string | undefined>): string {
  const user = env.USERNAME
  if (!user) throw new CliError('USERNAME is not set; cannot tell whose task to create.')
  return env.USERDOMAIN ? `${env.USERDOMAIN}\\${user}` : user
}

export function taskXml(spec: AgentServiceSpec, paths: { envPath: string, logPath: string }, user: string): string {
  const name = spec.name ? ` --name ${spec.name}` : ''
  return taskText({
    description: [`kanso agent run${spec.name ? ` (${spec.name})` : ''}. Written by "kanso agent install${name}"; "kanso agent uninstall${name}" removes it.`, ...spec.notes],
    user, node: spec.node, workdir: spec.workdir,
    args: [spec.script, 'agent', 'run', ...spec.runArgs, '--env-file', paths.envPath, '--log-file', paths.logPath],
  })
}

/** The agents page (`kanso agent serve --service`) as a scheduled task. */
export function serverTaskXml(spec: ServerServiceSpec, logPath: string, user: string): string {
  return taskText({
    description: ['kanso agent serve (agents page). Written by "kanso agent serve --install"; "kanso agent serve --uninstall" removes it, "kanso agent serve --url" prints its link.'],
    user, node: spec.node, workdir: spec.workdir, args: [spec.script, 'agent', 'serve', '--service', '--log-file', logPath],
  })
}

function taskText(t: { description: string[], user: string, node: string, workdir: string, args: string[] }): string {
  const args = t.args.map(a => checkTaskText(windowsArg(a), 'An argument')).join(' ')
  const description = t.description.map(n => n.replace(/[\r\n]+/g, ' ')).join('\n')
  const user = t.user
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>${xml(description)}</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${xml(user)}</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${xml(user)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>999</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xml(checkTaskText(windowsArg(t.node), 'The node path'))}</Command>
      <Arguments>${xml(args)}</Arguments>
      <WorkingDirectory>${xml(checkTaskText(t.workdir, 'The working directory'))}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`
}

/** Splits a Windows command line like CommandLineToArgvW: the reverse of `windowsArg`. */
export function parseWindowsArgs(line: string): string[] {
  const out: string[] = []
  let i = 0
  while (i < line.length) {
    while (line[i] === ' ' || line[i] === '\t') i++
    if (i >= line.length) break
    let arg = ''
    let quoted = false
    while (i < line.length && (quoted || (line[i] !== ' ' && line[i] !== '\t'))) {
      if (line[i] === '\\') {
        let n = 0
        while (line[i] === '\\') { n++; i++ }
        if (line[i] === '"') {
          arg += '\\'.repeat(Math.floor(n / 2))
          if (n % 2) { arg += '"'; i++ }
        } else arg += '\\'.repeat(n)
      } else if (line[i] === '"') {
        quoted = !quoted
        i++
      } else arg += line[i++]
    }
    out.push(arg)
  }
  return out
}

const unxml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')

/** The parts of a task definition written by `kanso agent install` (the UTF-16 file or its text). */
export function parseTaskXml(input: string | Uint8Array): AgentDefinition {
  const text = typeof input === 'string' ? input : Buffer.from(input).toString(input[0] === 0xFF && input[1] === 0xFE ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '')
  const tag = (name: string) => {
    const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)
    return m ? unxml(m[1]!) : null
  }
  const notes = (tag('Description') ?? '').split(/\r?\n/).slice(1).filter(Boolean)
  return { notes, args: runArgsOf(parseWindowsArgs(tag('Arguments') ?? '')), workdir: tag('WorkingDirectory') }
}

/** schtasks reads XML files as UTF-16 (little endian, with BOM). */
export function utf16le(text: string): Uint8Array {
  return Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(text.replace(/\r?\n/g, '\r\n'), 'utf16le')])
}

/** PowerShell for the task's state: "missing", or "<State> <LastTaskResult>". */
export function statusScript(task: string): string {
  return `$t = Get-ScheduledTask -TaskName '${task}' -ErrorAction SilentlyContinue; if (-not $t) { 'missing'; exit 0 }; $i = $t | Get-ScheduledTaskInfo; "$($t.State) $($i.LastTaskResult)"`
}

/** LastTaskResult codes that are no failure: 0, 0x41303 never ran, 0x41306 ended by request (/End). */
const quietResults = new Set(['0', '267011', '267014'])

export function parseTaskStatus(out: string): { state: 'running' | 'stopped' | 'failed' | 'not-installed' | 'unknown', detail: string } {
  const [state = '', result = ''] = out.trim().split(/\s+/)
  if (state === 'missing') return { state: 'not-installed', detail: '' }
  const detail = [state, result && result !== '267011' ? `last result ${result}` : ''].filter(Boolean).join(', ')
  if (state === 'Running') return { state: 'running', detail }
  if (state === 'Disabled') return { state: 'stopped', detail }
  if (state === 'Ready' || state === 'Queued') return { state: result && !quietResults.has(result) ? 'failed' : 'stopped', detail }
  return { state: 'unknown', detail: out.trim() }
}

export function win32Host(ctx: HostContext): ServiceHost {
  const base = configBase(ctx, join)
  const kansoDir = join(base, 'kanso')
  const logDir = join(ctx.env.LOCALAPPDATA || join(ctx.home, 'AppData', 'Local'), 'kanso', 'logs')
  const schtasks = (...args: string[]) => ({ file: 'schtasks', args })
  return {
    platform: 'win32',
    manager: 'Task Scheduler',
    paths(name) {
      const suffix = name ? `-${name}` : ''
      return {
        id: `kanso-agent${suffix}`,
        definitionPath: join(kansoDir, `agent${suffix}.task.xml`),
        envPath: join(kansoDir, `agent${suffix}.env`),
        logPath: join(logDir, `agent${suffix}.log`),
      }
    },
    files(spec, paths) {
      const env = envFile(spec.url, spec.token, spec.env, true)
      const task = taskXml(spec, { envPath: paths.envPath, logPath: paths.logPath! }, taskUser(ctx.env))
      return [
        { path: paths.envPath, content: env, preview: env, mode: 0o600, dirMode: 0o700, secret: true },
        { path: paths.definitionPath, content: utf16le(task), preview: task, mode: 0o644, dirMode: 0o700 },
      ]
    },
    dirs: p => [dirname(p.logPath!)],
    probe: () => schtasks('/Query', '/FO', 'CSV', '/NH'),
    probeError: 'Task Scheduler is not usable here',
    install: p => [
      // Only the user may read the token: drop inherited permissions, grant the user alone.
      { file: 'icacls', args: [p.envPath, '/inheritance:r', '/grant:r', `${taskUser(ctx.env)}:F`] },
      schtasks('/Create', '/TN', p.id, '/XML', p.definitionPath, '/F'),
      { ...schtasks('/End', '/TN', p.id), optional: true },
      schtasks('/Run', '/TN', p.id),
    ],
    uninstall: p => [{ ...schtasks('/End', '/TN', p.id), optional: true }, schtasks('/Delete', '/TN', p.id, '/F')],
    afterUninstall: () => [],
    start: p => [schtasks('/Run', '/TN', p.id)],
    stop: p => [schtasks('/End', '/TN', p.id)],
    restart: p => [{ ...schtasks('/End', '/TN', p.id), optional: true }, schtasks('/Run', '/TN', p.id)],
    async status(p, run) {
      const encoded = Buffer.from(statusScript(p.id), 'utf16le').toString('base64')
      const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded])
      if (r.code !== 0) return { state: 'unknown', detail: (r.stderr || 'powershell.exe not found').trim() }
      return parseTaskStatus(r.stdout)
    },
    logs: (p, lines) => tailFile(p.logPath!, lines),
    describe: async (p) => {
      const data = await readFile(p.definitionPath).catch(() => null)
      return data === null ? null : parseTaskXml(data)
    },
    serverPaths: () => ({ id: 'kanso-serve', definitionPath: join(kansoDir, 'serve.task.xml'), envPath: join(kansoDir, 'serve.json'), logPath: join(logDir, 'serve.log') }),
    serverFiles(spec, paths) {
      const task = serverTaskXml(spec, paths.logPath!, taskUser(ctx.env))
      return [{ path: paths.definitionPath, content: utf16le(task), preview: task, mode: 0o644, dirMode: 0o700 }]
    },
    // The uninstalled agent's XML goes with it, so the XML files name the installed agents.
    installed: async () => namesFrom(await readdir(kansoDir).catch(() => []), 'agent', '.task.xml'),
    followHint: p => `powershell Get-Content -Wait -Tail 50 '${p.logPath}'`,
  }
}
