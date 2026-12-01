import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { envFile } from '../agentInstall.ts'
import { UsageError } from '../io.ts'
import { type AgentServiceSpec, configBase, type HostContext, namesFrom, type ServiceHost } from './types.ts'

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
