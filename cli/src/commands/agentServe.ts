import { mkdir, readFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir, hostname, networkInterfaces } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileExists, maskToken, unitPath, writeFileAtomic } from '../agentInstall.ts'
import { agentServerHandler, allowedHosts, newAccessToken } from '../agentServer.ts'
import { CliError, UsageError } from '../io.ts'
import { json } from '../output.ts'
import { commandText, hostFor, removeService, type RunProgram, runServiceCommands, type ServiceHost } from '../services/index.ts'
import { openLog } from '../services/logFile.ts'
import type { Context } from './types.ts'

/**
 * `kanso agent serve`: the agents page in the foreground (random access token), or as a service of its own
 * that starts at login (`--install`, settings and a fixed token in serve.json), `--uninstall`, `--url`.
 * `--service` is what that service runs.
 */

/** Options `kanso agent serve` takes. */
export const serveOptions = ['port', 'host', 'open', 'install', 'uninstall', 'url', 'service', 'log-file', 'dry-run'] as const

const modes = ['install', 'uninstall', 'url', 'service'] as const

export const DEFAULT_PORT = 7878
export const DEFAULT_HOST = '127.0.0.1'

/** serve.json: what the page service listens on and its access token (only the user may read it). */
export interface ServeSettings {
  port: number
  host: string
  token: string
}

function checkPort(text: string, allowZero: boolean): number {
  const port = Number(text)
  if (!/^\d+$/.test(text) || port > 65535 || (!allowZero && port === 0)) {
    throw new UsageError(`Invalid --port "${text}" (${allowZero ? 0 : 1}-65535${allowZero ? '; 0 = any free port' : ''}).`)
  }
  return port
}

/** Reads serve.json; null when it does not exist. */
export async function readServeSettings(path: string): Promise<ServeSettings | null> {
  const text = await readFile(path, 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null
    throw new CliError(`Cannot read ${path}: ${err.message}`)
  })
  if (text === null) return null
  let data: Partial<ServeSettings>
  try {
    data = JSON.parse(text) as Partial<ServeSettings>
  } catch {
    throw new CliError(`${path} is not valid JSON; run kanso agent serve --install again.`)
  }
  if (!Number.isInteger(data.port) || data.port! < 1 || data.port! > 65535 || typeof data.host !== 'string' || !data.host
    || typeof data.token !== 'string' || data.token.length < 32) {
    throw new CliError(`${path} is incomplete; run kanso agent serve --install again.`)
  }
  return { port: data.port!, host: data.host, token: data.token }
}

const isLoopback = (host: string) => ['127.0.0.1', 'localhost', '::1'].includes(host)
const isWildcard = (host: string) => host === '0.0.0.0' || host === '::'

/** The page's address with the token in the fragment (never sent to the server in a request line). */
export function pageUrl(host: string, port: number, token: string): string {
  const shown = isWildcard(host) ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host
  return `http://${shown}:${port}/#token=${token}`
}

/** Opens a URL in the default browser. */
export function openUrl(run: RunProgram, platform: NodeJS.Platform, url: string): Promise<{ ok: boolean, error: string }> {
  // Windows: not through cmd.exe "start", which would parse the URL; rundll32 takes it as one argument.
  const [file, args] = platform === 'darwin' ? ['open', [url]] : platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]]
  return run(file, args as string[]).then(r => ({ ok: r.code === 0, error: (r.stderr || `${file} not found`).trim() }))
}

export async function serveAgents(ctx: Context, optionNames: string[]): Promise<void> {
  const v = ctx.values
  for (const k of optionNames) {
    if (!(serveOptions as readonly string[]).includes(k) && v[k] !== undefined) {
      throw new UsageError(`kanso agent serve takes only --port, --host, --open, --install, --uninstall, --url and --dry-run, not --${k}.`)
    }
  }
  const given = modes.filter(m => v[m])
  if (given.length > 1) throw new UsageError(`Give only one of --install, --uninstall, --url (not --${given.join(' and --')}).`)
  const mode = given[0] ?? 'foreground'
  if (v['dry-run'] && mode !== 'install') throw new UsageError('--dry-run goes with kanso agent serve --install.')
  if (v['log-file'] !== undefined && mode !== 'service') throw new UsageError('--log-file goes with kanso agent run.')
  if ((v.port !== undefined || v.host !== undefined) && (mode === 'uninstall' || mode === 'url' || mode === 'service')) {
    throw new UsageError('--port and --host go with kanso agent serve or kanso agent serve --install.')
  }
  if (v.open && (mode === 'uninstall' || mode === 'service')) throw new UsageError(`--open does not go with --${mode}.`)
  const { runProgram } = ctx.io
  if (!runProgram) throw new CliError('kanso agent serve needs the installed kanso command.')
  const host = hostFor(ctx.io)
  const settingsPath = host.serverPaths().envPath

  if (mode === 'install') return installServer(ctx, host, runProgram)
  if (mode === 'uninstall') return uninstallServer(ctx, host, runProgram)
  if (mode === 'url') return printUrl(ctx, host, runProgram)

  if (mode === 'service') {
    const settings = await readServeSettings(settingsPath)
    if (!settings) throw new CliError(`No ${settingsPath}: set the service up with kanso agent serve --install.`)
    const logFile = typeof v['log-file'] === 'string' ? resolve(ctx.io.self?.cwd ?? process.cwd(), v['log-file']) : null
    const sink = logFile ? await openLog(logFile) : null
    const say = (text: string) => (sink ? sink.write : ctx.io.stderr)(`${sink ? `${new Date().toISOString()} ` : ''}kanso agent serve: ${text}\n`)
    try {
      // The token stays out of the log: kanso agent serve --url prints the link.
      const server = await listen(host, runProgram, settings, say, settingsPath)
      say(`agents page on http://${isWildcard(settings.host) ? '127.0.0.1' : settings.host}:${settings.port}/ (${host.manager}); kanso agent serve --url prints the link`)
      await untilStopped(ctx, server)
    } catch (err) {
      say(`error: ${(err as Error).message}`)
      throw err
    } finally {
      await sink?.close()
    }
    return
  }

  const port = checkPort(typeof v.port === 'string' ? v.port : String(DEFAULT_PORT), true)
  const listenHost = typeof v.host === 'string' && v.host.trim() ? v.host.trim() : DEFAULT_HOST
  const token = newAccessToken()
  const server = await listen(host, runProgram, { port, host: listenHost, token }, text => ctx.io.stderr(`kanso agent serve: ${text}\n`), settingsPath)
  const bound = (server.address() as AddressInfo).port
  const url = pageUrl(listenHost, bound, token)
  if (ctx.json) ctx.io.stdout(json({ url, host: listenHost, port: bound, token }))
  else {
    ctx.io.stdout(`Kanso agents page: ${url}
Open it in a browser on this machine (or through ssh -L ${bound}:127.0.0.1:${bound}). Ctrl+C stops it.
To keep it running in the background: kanso agent serve --install
`)
  }
  warnNetwork(ctx, listenHost)
  if (v.open) void openAndReport(ctx, runProgram, url)
  await untilStopped(ctx, server)
}

function warnNetwork(ctx: Context, host: string): void {
  if (!isLoopback(host)) {
    ctx.io.stderr(`kanso agent: listening on ${host}: anyone on the network who gets the URL controls your agents, and the traffic is plain HTTP. Prefer the default 127.0.0.1 and an SSH tunnel.\n`)
  }
}

async function openAndReport(ctx: Context, run: RunProgram, url: string): Promise<void> {
  const r = await openUrl(run, ctx.io.platform ?? process.platform, url)
  if (!r.ok) ctx.io.stderr(`kanso agent: could not open a browser (${r.error}); open the URL above.\n`)
}

/** Starts the HTTP server; the Host allowlist follows the bound port. */
async function listen(host: ServiceHost, runProgram: RunProgram, s: ServeSettings, log: (text: string) => void, settingsPath: string): Promise<Server> {
  const hosts = new Set<string>()
  const server = createServer(agentServerHandler({ host, runProgram, token: s.token, hosts, log }))
  await new Promise<void>((done, failed) => {
    server.once('error', (err: NodeJS.ErrnoException) => failed(new CliError(err.code === 'EADDRINUSE'
      ? `Port ${s.port} on ${s.host} is in use; pick another with --port. If the agents page runs as a service (${settingsPath}), kanso agent serve --url prints its link.`
      : `Cannot listen on ${s.host}:${s.port}: ${err.message}`)))
    server.listen(s.port, s.host, () => done())
  })
  const bound = (server.address() as AddressInfo).port
  // Wildcard: the machine's own names and addresses, so the page works from the LAN by IP or <hostname>.local.
  const extra = isWildcard(s.host)
    ? [hostname(), `${hostname()}.local`, ...Object.values(networkInterfaces()).flat().map(i => i?.address ?? '')]
    : isLoopback(s.host) ? [] : [s.host]
  for (const h of allowedHosts(bound, extra)) hosts.add(h)
  return server
}

/** Runs until SIGINT/SIGTERM (`Io.signal`). */
async function untilStopped(ctx: Context, server: Server): Promise<void> {
  const signal = ctx.io.signal
  await new Promise<void>((done) => {
    if (!signal) return
    if (signal.aborted) return done()
    signal.addEventListener('abort', () => done(), { once: true })
  })
  server.closeAllConnections()
  await new Promise<void>(done => server.close(() => done()))
}

async function installServer(ctx: Context, host: ServiceHost, runProgram: RunProgram): Promise<void> {
  const { self } = ctx.io
  if (!self) throw new CliError('kanso agent serve --install needs the installed kanso command.')
  if (/\.[cm]?ts$/.test(self.script)) throw new CliError(`Install from the built CLI (kanso.mjs), not ${self.script}.`)
  const v = ctx.values
  const paths = host.serverPaths()
  const before = await readServeSettings(paths.envPath).catch(() => null)
  const settings: ServeSettings = {
    port: typeof v.port === 'string' ? checkPort(v.port, false) : before?.port ?? DEFAULT_PORT,
    host: typeof v.host === 'string' && v.host.trim() ? v.host.trim() : before?.host ?? DEFAULT_HOST,
    // Kept across re-installs, so bookmarked links keep working.
    token: before?.token ?? newAccessToken(),
  }
  const settingsText = `${JSON.stringify(settings, null, 2)}\n`
  const files = host.serverFiles({ node: self.node, script: self.script, workdir: ctx.io.home || homedir(), path: unitPath([dirname(self.node)], ctx.io.env.PATH) }, paths)
  const commands = host.install(paths)
  const url = pageUrl(settings.host, settings.port, settings.token)
  const out = (text: string) => { if (!ctx.json) ctx.io.stdout(text) }

  const preview = () => {
    out(`# ${paths.envPath} (only you may read it)\n${settingsText.replace(settings.token, maskToken(settings.token))}\n`)
    for (const f of files) out(`# ${f.path}\n${f.preview}\n`)
    out(`Then:\n${commands.map(c => `  ${commandText(c)}\n`).join('')}`)
  }
  if (v['dry-run']) {
    preview()
    if (ctx.json) {
      ctx.io.stdout(json({
        dryRun: true, manager: host.manager, id: paths.id, definitionPath: paths.definitionPath, settingsPath: paths.envPath, logPath: paths.logPath,
        definition: files[0]?.preview ?? '', commands: commands.map(commandText),
      }))
    }
    return
  }
  const probe = host.probe()
  const manager = await runProgram(probe.file, probe.args)
  if (manager.code !== 0) {
    preview()
    throw new CliError(`${host.probeError} (${(manager.stderr || `${probe.file} not found`).trim()}). Nothing was written.`)
  }
  // The settings first: on Windows the install commands restrict the file to the user.
  await writeFileAtomic(paths.envPath, settingsText, 0o600, 0o700)
  for (const f of files) await writeFileAtomic(f.path, f.content, f.mode, f.dirMode)
  for (const d of host.dirs(paths)) await mkdir(d, { recursive: true })
  await runServiceCommands(runProgram, commands)
  const after = await host.afterInstall?.(runProgram)
  if (ctx.json) {
    ctx.io.stdout(json({ manager: host.manager, id: paths.id, definitionPath: paths.definitionPath, settingsPath: paths.envPath, logPath: paths.logPath, url, started: true, ...after?.json }))
  } else {
    out(`Started ${paths.id} (${host.manager}); it starts again when you log in.
Agents page: ${url}
Link again:  kanso agent serve --url
Logs:        ${host.followHint(paths)}
Remove:      kanso agent serve --uninstall
`)
    if (after?.text) out(after.text)
  }
  warnNetwork(ctx, settings.host)
  if (v.open) await openAndReport(ctx, runProgram, url)
}

async function uninstallServer(ctx: Context, host: ServiceHost, runProgram: RunProgram): Promise<void> {
  const paths = host.serverPaths()
  const [hasDefinition, hasSettings] = await Promise.all([fileExists(paths.definitionPath), fileExists(paths.envPath)])
  if (!hasDefinition && !hasSettings) throw new CliError(`The agents page is not installed as a service (no ${paths.definitionPath}).`)
  const { stopped, error } = await removeService(host, runProgram, paths)
  if (ctx.json) {
    ctx.io.stdout(json({ id: paths.id, removed: [paths.definitionPath, paths.envPath], stopped }))
    return
  }
  if (!stopped) ctx.io.stderr(`kanso agent: could not stop ${paths.id}: ${error}\n`)
  ctx.io.stdout(`${stopped ? `Stopped and removed ${paths.id}; r` : 'R'}emoved ${paths.definitionPath} and ${paths.envPath}. The agents themselves keep running.\n`)
}

async function printUrl(ctx: Context, host: ServiceHost, runProgram: RunProgram): Promise<void> {
  const paths = host.serverPaths()
  const settings = await readServeSettings(paths.envPath)
  if (!settings) throw new CliError('The agents page is not installed as a service: kanso agent serve --install sets it up (or run kanso agent serve in the foreground).')
  const url = pageUrl(settings.host, settings.port, settings.token)
  const status = await fileExists(paths.definitionPath) ? await host.status(paths, runProgram) : { state: 'not-installed' as const, detail: '' }
  if (ctx.json) ctx.io.stdout(json({ url, host: settings.host, port: settings.port, id: paths.id, manager: host.manager, ...status }))
  else {
    ctx.io.stdout(`${url}\n`)
    if (status.state !== 'running') ctx.io.stderr(`kanso agent: ${paths.id} is ${status.state}${status.detail ? ` (${status.detail})` : ''}; start it again with kanso agent serve --install.\n`)
  }
  if (ctx.values.open) await openAndReport(ctx, runProgram, url)
}
