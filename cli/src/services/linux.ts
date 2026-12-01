import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { envFile } from '../agentInstall.ts'
import { UsageError } from '../io.ts'
import {
  type AgentDefinition, type AgentServiceSpec, configBase, type HostContext, namesFrom, runArgsOf, type ServerServiceSpec, type ServiceHost,
} from './types.ts'

/** Linux: a systemd user unit `kanso-agent[-<name>].service` with an EnvironmentFile for site and token. */

/**
 * One argument for ExecStart=: plain when safe, else double-quoted with C escapes. systemd
 * expands %-specifiers and $VARIABLES there, so % and $ are doubled either way.
 */
export function systemdArg(arg: string): string {
  const escaped = arg.replace(/%/g, '%%').replace(/\$/g, '$$$$')
  if (/^[\w@+=:,./-]+$/.test(arg)) return escaped
  return `"${escaped.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`
}

/** A value for Environment="KEY=value": quoted with C escapes, % doubled (no $ expansion there). */
function systemdEnv(key: string, value: string): string {
  return `Environment="${`${key}=${value}`.replace(/%/g, '%%').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** A path for WorkingDirectory= / EnvironmentFile= (no quoting there, only specifiers). */
function systemdPath(path: string): string {
  if (/[\n\r]/.test(path)) throw new UsageError(`Unusable path "${path}".`)
  return path.replace(/%/g, '%%')
}

export function unitFile(spec: AgentServiceSpec, envPath: string): string {
  const exec = [spec.node, spec.script, 'agent', 'run', ...spec.runArgs].map(systemdArg).join(' ')
  const name = spec.name ? ` --name ${spec.name}` : ''
  return `# Written by "kanso agent install${name}". Run it again to change the agent,
# "kanso agent uninstall${name}" to remove it.
${spec.notes.map(n => `# ${n.replace(/[\r\n]+/g, ' ')}\n`).join('')}
[Unit]
Description=kanso agent run${spec.name ? ` (${spec.name})` : ''}
After=network-online.target

[Service]
EnvironmentFile=${systemdPath(envPath)}
${[['PATH', spec.path] as const, ...Object.entries(spec.env)].map(([k, v]) => systemdEnv(k, v)).join('\n')}
WorkingDirectory=${systemdPath(spec.workdir)}
ExecStart=${exec}
Restart=on-failure
RestartSec=30
# The runner sends its runs SIGTERM first and waits for them.
KillMode=mixed
TimeoutStopSec=120

[Install]
WantedBy=default.target
`
}

/** The agents page (`kanso agent serve --service`) as a systemd user unit. */
export function serverUnitFile(spec: ServerServiceSpec): string {
  const exec = [spec.node, spec.script, 'agent', 'serve', '--service'].map(systemdArg).join(' ')
  return `# Written by "kanso agent serve --install". "kanso agent serve --uninstall" removes it,
# "kanso agent serve --url" prints the page's link.

[Unit]
Description=kanso agent serve (agents page)
After=network.target

[Service]
${systemdEnv('PATH', spec.path)}
WorkingDirectory=${systemdPath(spec.workdir)}
ExecStart=${exec}
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
`
}

/** Splits an ExecStart= value back into arguments: the reverse of `systemdArg`. */
export function parseExecStart(line: string): string[] {
  const args: string[] = []
  let i = 0
  const unspecify = (s: string) => s.replace(/%%/g, '%').replace(/\$\$/g, '$')
  while (i < line.length) {
    while (line[i] === ' ' || line[i] === '\t') i++
    if (i >= line.length) break
    let s = ''
    if (line[i] === '"') {
      i++
      while (i < line.length && line[i] !== '"') {
        if (line[i] === '\\' && i + 1 < line.length) {
          const c = line[++i]!
          s += c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : c
        } else s += line[i]
        i++
      }
      i++
    } else {
      while (i < line.length && line[i] !== ' ' && line[i] !== '\t') s += line[i++]
    }
    args.push(unspecify(s))
  }
  return args
}

/** The parts of a unit written by `kanso agent install`. */
export function parseUnitFile(text: string): AgentDefinition {
  const notes: string[] = []
  let args: string[] = []
  let workdir: string | null = null
  let header = true
  // The first two comment lines say how it was written; the rest of the header names the boards and columns.
  for (const [i, line] of text.split('\n').entries()) {
    if (line.startsWith('[')) header = false
    if (header && i >= 2 && line.startsWith('# ')) notes.push(line.slice(2))
    else if (line.startsWith('ExecStart=')) args = runArgsOf(parseExecStart(line.slice('ExecStart='.length)))
    else if (line.startsWith('WorkingDirectory=')) workdir = line.slice('WorkingDirectory='.length).replace(/%%/g, '%')
  }
  return { notes, args, workdir }
}

export function linuxHost(ctx: HostContext): ServiceHost {
  const base = configBase(ctx, join)
  const unitDir = join(base, 'systemd', 'user')
  const systemctl = (...args: string[]) => ({ file: 'systemctl', args: ['--user', ...args] })
  return {
    platform: 'linux',
    manager: 'systemd',
    paths(name) {
      const suffix = name ? `-${name}` : ''
      const unit = `kanso-agent${suffix}.service`
      return { id: unit, definitionPath: join(unitDir, unit), envPath: join(base, 'kanso', `agent${suffix}.env`), logPath: null }
    },
    files(spec, paths) {
      const env = envFile(spec.url, spec.token)
      const unit = unitFile(spec, paths.envPath)
      return [
        { path: paths.envPath, content: env, preview: env, mode: 0o600, dirMode: 0o700, secret: true },
        { path: paths.definitionPath, content: unit, preview: unit, mode: 0o644, dirMode: 0o755 },
      ]
    },
    dirs: () => [],
    probe: () => systemctl('show', '--property=Version'),
    probeError: 'No systemd user manager here',
    install: p => [systemctl('daemon-reload'), systemctl('enable', p.id), systemctl('restart', p.id)],
    uninstall: p => [systemctl('disable', '--now', p.id)],
    afterUninstall: p => [{ ...systemctl('daemon-reload'), optional: true }, { ...systemctl('reset-failed', p.id), optional: true }],
    start: p => [systemctl('start', p.id)],
    stop: p => [systemctl('stop', p.id)],
    restart: p => [systemctl('restart', p.id)],
    async status(p, run) {
      const r = await run('systemctl', ['--user', 'show', p.id, '--property=LoadState,ActiveState,SubState,MainPID,ExecMainStatus'])
      if (r.code !== 0) return { state: 'unknown', detail: (r.stderr || 'systemctl not found').trim() }
      const f = Object.fromEntries(r.stdout.split('\n').map(l => l.split('=', 2) as [string, string]).filter(e => e.length === 2))
      if (f.LoadState === 'not-found') return { state: 'not-installed', detail: '' }
      const state = f.ActiveState === 'active' ? 'running' : f.ActiveState === 'failed' ? 'failed' : f.ActiveState === 'inactive' ? 'stopped' : 'unknown'
      const detail = [`${f.ActiveState ?? '?'} (${f.SubState ?? '?'})`, f.MainPID && f.MainPID !== '0' ? `pid ${f.MainPID}` : '', state === 'failed' && f.ExecMainStatus ? `exit ${f.ExecMainStatus}` : '']
      return { state, detail: detail.filter(Boolean).join(', ') }
    },
    async logs(p, lines, run) {
      const r = await run('journalctl', ['--user', '-u', p.id, '-n', String(lines), '--no-pager'])
      if (r.code !== 0) throw new Error((r.stderr || 'journalctl not found').trim())
      return r.stdout
    },
    describe: async p => {
      const text = await readFile(p.definitionPath, 'utf8').catch(() => null)
      return text === null ? null : parseUnitFile(text)
    },
    serverPaths: () => ({ id: 'kanso-serve.service', definitionPath: join(unitDir, 'kanso-serve.service'), envPath: join(base, 'kanso', 'serve.json'), logPath: null }),
    serverFiles(spec, paths) {
      const unit = serverUnitFile(spec)
      return [{ path: paths.definitionPath, content: unit, preview: unit, mode: 0o644, dirMode: 0o755 }]
    },
    installed: async () => namesFrom(await readdir(unitDir).catch(() => []), 'kanso-agent', '.service'),
    followHint: p => `journalctl --user -u ${p.id.replace(/\.service$/, '')} -f`,
    async afterInstall(run) {
      const user = ctx.env.USER || ctx.env.LOGNAME || ''
      let linger: boolean | null = null
      if (user) {
        const r = await run('loginctl', ['show-user', user, '--property=Linger', '--value'])
        if (r.code === 0) linger = r.stdout.trim() === 'yes'
      }
      const text = linger === true
        ? ''
        : `${linger === false ? 'Linger is off' : 'Linger is unknown'}: the agent stops when you log out. To run it from boot and while logged out:
  loginctl enable-linger ${user || '$USER'}
`
      return { text, json: { linger } }
    },
  }
}
