import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { parseEnvFile } from './agentInstall.ts'
import { agentPageCss, agentPageHtml, agentPageJs } from './agentServerPage.ts'
import {
  removeService, type RunProgram, runServiceCommands, type ServiceHost, type ServicePaths, type ServiceStatus,
} from './services/index.ts'

/**
 * `kanso agent serve`: a small local web page to list, start, stop, restart, read the logs of and uninstall
 * the agents installed for this user, through the same service host as `kanso agent install` (systemd,
 * launchd or Task Scheduler).
 */

/** What `kanso agent serve` shows of the `agent run` options in a unit. */
export interface AgentSummary {
  trigger: 'rules' | 'columns' | 'activity' | 'notifications' | 'unknown'
  boards: { id: string, name: string | null }[]
  columns: { id: string, name: string | null }[]
  activity: string[]
  runs: 'claude' | 'cmd' | 'unknown'
  cmd: string | null
  worktree: string | null
  concurrency: number
}

export interface AgentInfo {
  /** The service's id for its manager (unit, launchd label or task name); the page's key. */
  id: string
  name: string | null
  manager: string
  definitionPath: string
  envPath: string
  logPath: string | null
  /** KANSO_URL of the environment file (never the token). */
  site: string | null
  workdir: string | null
  /** The comment lines install wrote (who it runs as, board and column names). */
  notes: string[]
  /** Arguments after `agent run`. */
  args: string[]
  summary: AgentSummary
  status: ServiceStatus
}

/** The `agent run` options of an agent, for the page (names from install's comment lines). */
export function summarizeArgs(args: string[], notes: string[]): AgentSummary {
  const flags = new Map<string, string | true>()
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (!a.startsWith('--')) continue
    const next = args[i + 1]
    if (['--notifications', '--claude', '--log-time'].includes(a) || next === undefined) flags.set(a.slice(2), true)
    else flags.set(a.slice(2), args[++i]!)
  }
  const str = (k: string) => typeof flags.get(k) === 'string' ? flags.get(k) as string : null
  const list = (k: string) => (str(k) ?? '').split(',').map(s => s.trim()).filter(Boolean)
  const named = (kind: string, id: string) => {
    const note = notes.find(n => n.startsWith(`${kind} ${id}: `))
    return { id, name: note ? note.slice(kind.length + id.length + 3) || null : null }
  }
  const columns = list('columns')
  const activity = list('activity')
  const trigger = flags.has('notifications') ? 'notifications' : columns.length ? 'columns' : activity.length ? 'activity' : flags.has('board') ? 'rules' : 'unknown'
  const concurrency = Number(str('concurrency') ?? 1)
  return {
    trigger,
    boards: list('board').map(id => named('Board', id)),
    columns: columns.map(id => named('Column', id)),
    activity,
    runs: flags.has('claude') ? 'claude' : flags.has('cmd') ? 'cmd' : 'unknown',
    cmd: str('cmd'),
    worktree: str('worktree'),
    concurrency: Number.isFinite(concurrency) ? concurrency : 1,
  }
}

/** The installed agents, unnamed one first, then by name. */
export async function listAgents(host: ServiceHost, run: RunProgram): Promise<AgentInfo[]> {
  const agents = await Promise.all((await host.installed()).map(name => readAgent(host, run, host.paths(name), name)))
  return agents.filter((a): a is AgentInfo => a !== null)
}

/** One agent by its service id, or null when no installed agent has it. */
export async function findAgent(host: ServiceHost, run: RunProgram, id: string): Promise<AgentInfo | null> {
  const names = await host.installed()
  const i = names.findIndex(n => host.paths(n).id === id)
  return i < 0 ? null : readAgent(host, run, host.paths(names[i]), names[i])
}

async function readAgent(host: ServiceHost, run: RunProgram, paths: ServicePaths, name: string | undefined): Promise<AgentInfo | null> {
  const definition = await host.describe(paths)
  if (!definition) return null
  const envText = await readFile(paths.envPath, 'utf8').catch(() => '')
  let site: string | null = null
  try {
    site = parseEnvFile(envText).KANSO_URL ?? null
  } catch {}
  const { notes, args, workdir } = definition
  return {
    id: paths.id, name: name ?? null, manager: host.manager, definitionPath: paths.definitionPath, envPath: paths.envPath, logPath: paths.logPath,
    site, workdir, notes, args, summary: summarizeArgs(args, notes), status: await host.status(paths, run),
  }
}

export interface ServerOptions {
  host: ServiceHost
  runProgram: RunProgram
  /** A line for the server's own output (actions taken through the page). */
  log?: (message: string) => void
  /** The access token the page sends as `Authorization: Bearer`. */
  token: string
  /** Host header values (host:port) that may reach the server (against DNS rebinding). */
  hosts: Set<string>
}

/** A random access token for the page (in the startup URL's fragment, so it is never sent in a request line). */
export function newAccessToken(): string {
  return randomBytes(32).toString('base64url')
}

function sameToken(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

/** Host names the server answers to: the loopback names, kanso.local and the bound host, each with the port. */
export function allowedHosts(port: number, extra: string[]): Set<string> {
  const names = ['127.0.0.1', 'localhost', '[::1]', 'kanso.local', ...extra]
  return new Set(names.filter(Boolean).map(n => `${(n.includes(':') && !n.startsWith('[') ? `[${n}]` : n).toLowerCase()}:${port}`))
}

const securityHeaders = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
}

function send(res: ServerResponse, status: number, body: string, type: string): void {
  res.writeHead(status, { ...securityHeaders, 'content-type': type })
  res.end(body)
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  send(res, status, JSON.stringify(value), 'application/json; charset=utf-8')
}

function originHost(origin: string): string {
  try {
    return new URL(origin).host.toLowerCase()
  } catch {
    return ''
  }
}

const fail = (res: ServerResponse, status: number, message: string) => sendJson(res, status, { error: { message } })

/** The request handler: static page without a token, /api/* only with it. No CORS headers, so other sites cannot read anything. */
export function agentServerHandler(o: ServerOptions): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    handle(o, req, res).catch((err: unknown) => {
      if (!res.headersSent) fail(res, 500, (err as Error)?.message ?? String(err))
      else res.end()
    })
  }
}

async function handle(o: ServerOptions, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const host = (req.headers.host ?? '').toLowerCase()
  if (!o.hosts.has(host)) return fail(res, 421, `Unknown host "${req.headers.host ?? ''}".`)
  const origin = req.headers.origin
  if (origin !== undefined && !o.hosts.has(originHost(origin))) return fail(res, 403, 'Cross-origin requests are not allowed.')
  const url = new URL(req.url ?? '/', 'http://local')
  const method = req.method ?? 'GET'

  if (!url.pathname.startsWith('/api/')) {
    if (method !== 'GET' && method !== 'HEAD') return fail(res, 405, 'Method not allowed.')
    if (url.pathname === '/') return send(res, 200, agentPageHtml, 'text/html; charset=utf-8')
    if (url.pathname === '/app.js') return send(res, 200, agentPageJs, 'text/javascript; charset=utf-8')
    if (url.pathname === '/app.css') return send(res, 200, agentPageCss, 'text/css; charset=utf-8')
    return fail(res, 404, 'Not found.')
  }

  const auth = req.headers.authorization ?? ''
  if (!auth.startsWith('Bearer ') || !sameToken(auth.slice(7), o.token)) return fail(res, 401, 'Missing or wrong access token: open the URL kanso agent serve printed.')

  const parts = url.pathname.slice('/api/'.length).split('/').map(decodeURIComponent)
  if (parts[0] !== 'agents') return fail(res, 404, 'Not found.')
  if (parts.length === 1) {
    if (method !== 'GET') return fail(res, 405, 'Method not allowed.')
    return sendJson(res, 200, { manager: o.host.manager, platform: o.host.platform, agents: await listAgents(o.host, o.runProgram) })
  }
  const id = parts[1]!
  const agent = await findAgent(o.host, o.runProgram, id)
  if (!agent) return fail(res, 404, `No agent ${id} is installed.`)
  const paths = o.host.paths(agent.name ?? undefined)
  const action = parts[2]
  if (parts.length === 2) {
    if (method === 'GET') return sendJson(res, 200, agent)
    if (method !== 'DELETE') return fail(res, 405, 'Method not allowed.')
    o.log?.(`uninstalling ${agent.id}`)
    const { stopped } = await removeService(o.host, o.runProgram, paths)
    return sendJson(res, 200, { id: agent.id, removed: [agent.definitionPath, agent.envPath], stopped })
  }
  if (parts.length !== 3) return fail(res, 404, 'Not found.')
  if (action === 'logs') {
    if (method !== 'GET') return fail(res, 405, 'Method not allowed.')
    const n = Number(url.searchParams.get('lines') ?? 200)
    const lines = Number.isInteger(n) ? Math.min(Math.max(n, 1), 2000) : 200
    try {
      return sendJson(res, 200, { id: agent.id, lines, text: await o.host.logs(paths, lines, o.runProgram) })
    } catch (err) {
      return fail(res, 500, `Cannot read the log: ${(err as Error).message}`)
    }
  }
  if (action === 'start' || action === 'stop' || action === 'restart') {
    if (method !== 'POST') return fail(res, 405, 'Method not allowed.')
    o.log?.(`${action} ${agent.id}`)
    try {
      await runServiceCommands(o.runProgram, o.host[action](paths))
    } catch (err) {
      return fail(res, 500, (err as Error).message)
    }
    return sendJson(res, 200, { ...agent, status: await o.host.status(paths, o.runProgram) })
  }
  return fail(res, 404, 'Not found.')
}
