import { readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { envFile } from '../agentInstall.ts'
import { CliError } from '../io.ts'
import { tailFile } from './logFile.ts'
import { type AgentServiceSpec, configBase, type HostContext, namesFrom, type ServiceHost } from './types.ts'

/**
 * macOS: a launchd LaunchAgent `~/Library/LaunchAgents/org.kanso.agent[-<name>].plist` in the user's GUI
 * domain (starts at login, restarted after a failure). launchd cannot read environment files, so the runner
 * reads site and token itself (`agent run --env-file`); its output goes to `~/Library/Logs/kanso/`.
 */

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const str = (s: string) => `<string>${xml(s)}</string>`

export function plistFile(spec: AgentServiceSpec, label: string, envPath: string, logPath: string): string {
  const args = [spec.node, spec.script, 'agent', 'run', ...spec.runArgs, '--env-file', envPath]
  const env = { PATH: spec.path, ...spec.env }
  const name = spec.name ? ` --name ${spec.name}` : ''
  // Comments may not hold "--".
  const comment = (t: string) => `<!-- ${xml(t.replace(/[\r\n]+/g, ' ')).replace(/--/g, '- -')} -->\n`
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
${comment(`Written by "kanso agent install${name}". Run it again to change the agent, "kanso agent uninstall${name}" to remove it.`)}${spec.notes.map(comment).join('')}<plist version="1.0">
<dict>
  <key>Label</key>
  ${str(label)}
  <key>ProgramArguments</key>
  <array>
${args.map(a => `    ${str(a)}\n`).join('')}  </array>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env).map(([k, v]) => `    <key>${xml(k)}</key>\n    ${str(v)}\n`).join('')}  </dict>
  <key>WorkingDirectory</key>
  ${str(spec.workdir)}
  <key>RunAtLoad</key>
  <true/>
  <!-- Restarted after a failure; a clean stop (SIGTERM) stays stopped until the next login. -->
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <!-- The runner sends its runs SIGTERM first and waits for them. -->
  <key>ExitTimeOut</key>
  <integer>120</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  ${str(logPath)}
  <key>StandardErrorPath</key>
  ${str(logPath)}
</dict>
</plist>
`
}

/** Fields of `launchctl print gui/<uid>/<label>`: state, pid, last exit code. */
export function parseLaunchctlPrint(text: string): { state?: string, pid?: string, lastExit?: string } {
  const field = (key: string) => new RegExp(`^\\s*${key} = (.+)$`, 'm').exec(text)?.[1]?.trim()
  return { state: field('state'), pid: field('pid'), lastExit: field('last exit code') }
}

export function darwinHost(ctx: HostContext): ServiceHost {
  const base = configBase(ctx, join)
  const agentsDir = join(ctx.home, 'Library', 'LaunchAgents')
  const logDir = join(ctx.home, 'Library', 'Logs', 'kanso')
  const domain = () => {
    if (ctx.uid === undefined) throw new CliError('Cannot tell the user id for launchctl.')
    return `gui/${ctx.uid}`
  }
  const target = (label: string) => `${domain()}/${label}`
  const launchctl = (...args: string[]) => ({ file: 'launchctl', args })
  return {
    platform: 'darwin',
    manager: 'launchd',
    paths(name) {
      const suffix = name ? `-${name}` : ''
      const label = `org.kanso.agent${suffix}`
      return {
        id: label,
        definitionPath: join(agentsDir, `${label}.plist`),
        envPath: join(base, 'kanso', `agent${suffix}.env`),
        logPath: join(logDir, `agent${suffix}.log`),
      }
    },
    files(spec, paths) {
      const env = envFile(spec.url, spec.token)
      const plist = plistFile(spec, paths.id, paths.envPath, paths.logPath!)
      return [
        { path: paths.envPath, content: env, preview: env, mode: 0o600, dirMode: 0o700, secret: true },
        { path: paths.definitionPath, content: plist, preview: plist, mode: 0o644, dirMode: 0o755 },
      ]
    },
    dirs: p => [dirname(p.logPath!)],
    probe: () => launchctl('print', domain()),
    probeError: 'No launchd GUI session here (log in on the Mac itself; an ssh session alone has none)',
    install: p => [
      // Unload an earlier version first; fails when there is none.
      { ...launchctl('bootout', target(p.id)), optional: true },
      { ...launchctl('enable', target(p.id)), optional: true },
      launchctl('bootstrap', domain(), p.definitionPath),
    ],
    uninstall: p => [launchctl('bootout', target(p.id))],
    afterUninstall: () => [],
    start: p => [launchctl('kickstart', target(p.id))],
    stop: p => [launchctl('kill', 'SIGTERM', target(p.id))],
    restart: p => [launchctl('kickstart', '-k', target(p.id))],
    async status(p, run) {
      const r = await run('launchctl', ['print', target(p.id)])
      if (r.code === null) return { state: 'unknown', detail: r.stderr.trim() }
      if (r.code !== 0) return { state: 'not-installed', detail: 'not loaded' }
      const f = parseLaunchctlPrint(r.stdout)
      const state = f.state === 'running' ? 'running' : f.lastExit && f.lastExit !== '0' && !/never/i.test(f.lastExit) ? 'failed' : 'stopped'
      const detail = [f.state ?? '?', f.pid ? `pid ${f.pid}` : '', f.lastExit ? `last exit ${f.lastExit}` : '']
      return { state, detail: detail.filter(Boolean).join(', ') }
    },
    logs: (p, lines) => tailFile(p.logPath!, lines),
    installed: async () => namesFrom(await readdir(agentsDir).catch(() => []), 'org.kanso.agent', '.plist'),
    followHint: p => `tail -f '${p.logPath}'`,
  }
}
