import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { envFile } from '../../../cli/src/agentInstall'
import { summarizeArgs } from '../../../cli/src/agentServer'
import { pageUrl } from '../../../cli/src/commands/agentServe'
import { parsePlist, plistFile } from '../../../cli/src/services/darwin'
import { parseExecStart, parseUnitFile, systemdArg, unitFile } from '../../../cli/src/services/linux'
import { parseTaskXml, parseWindowsArgs, taskXml, utf16le, windowsArg } from '../../../cli/src/services/win32'
import type { Io, ProgramResult } from '../../../cli/src/io'
import { run } from '../../../cli/src/main'

const B = '11111111-1111-4111-8111-111111111111'
const COL = 'aaaaaaaa-0000-4000-8000-000000000001'

const spec = (runArgs: string[], notes: string[] = []) => ({
  name: 'triage', workdir: '/work/100%', node: '/usr/bin/node', script: '/k/kanso', runArgs, path: '/usr/bin', env: {}, notes,
  url: 'https://k.test', token: `kb_${'s'.repeat(43)}`,
})

describe('unit parsing', () => {
  it('reads back what systemdArg wrote', () => {
    const args = ['/opt/node 22/bin/node', 'plain', 'it\'s "quoted"\\', '100%', '$HOME', 'line\nbreak', 'tab\there']
    expect(parseExecStart(args.map(systemdArg).join(' '))).toEqual(args)
  })

  it('takes the run arguments, notes and directory from a unit', () => {
    const text = unitFile(spec(['--board', B, '--columns', COL, '--cmd', 'echo "hi" $X'], ['Runs as Bot (bot) on https://k.test', `Board ${B}: Kanso`, `Column ${COL}: To do`]), '/e/agent-triage.env')
    const parsed = parseUnitFile(text)
    expect(parsed.args).toEqual(['--board', B, '--columns', COL, '--cmd', 'echo "hi" $X'])
    expect(parsed.workdir).toBe('/work/100%')
    expect(parsed.notes).toEqual(['Runs as Bot (bot) on https://k.test', `Board ${B}: Kanso`, `Column ${COL}: To do`])
    expect(summarizeArgs(parsed.args, parsed.notes)).toEqual({
      trigger: 'columns', boards: [{ id: B, name: 'Kanso' }], columns: [{ id: COL, name: 'To do' }], activity: [],
      runs: 'cmd', cmd: 'echo "hi" $X', worktree: null, concurrency: 1,
    })
  })

  it('reads back a LaunchAgent plist without the --env-file it adds', () => {
    const args = ['--board', B, '--cmd', 'a <b> & "c" -- d']
    const parsed = parsePlist(plistFile(spec(args, ['Runs as Bot -- x', `Board ${B}: K&K`]), 'org.kanso.agent-triage', '/e/agent.env', '/l/agent.log'))
    expect(parsed).toEqual({ args, workdir: '/work/100%', notes: ['Runs as Bot -- x', `Board ${B}: K&K`] })
  })

  it('splits Windows command lines like CommandLineToArgvW', () => {
    const args = ['C:\\Program Files\\kanso\\kanso.mjs', 'plain', 'a "quoted" word', 'trailing\\', 'mid\\\\"x', '']
    expect(parseWindowsArgs(args.map(windowsArg).join(' '))).toEqual(args)
  })

  it('reads back a task definition (UTF-16) without the --env-file and --log-file it adds', () => {
    const s = { ...spec(['--board', B, '--cmd', 'echo "a & b"'], [`Board ${B}: Kanso`]), workdir: 'C:\\work', node: 'C:\\node\\node.exe', script: 'C:\\k\\kanso.mjs' }
    const xml = taskXml(s, { envPath: 'C:\\cfg\\agent.env', logPath: 'C:\\logs\\agent.log' }, 'PC\\me')
    const expected = { args: ['--board', B, '--cmd', 'echo "a & b"'], workdir: 'C:\\work', notes: [`Board ${B}: Kanso`] }
    expect(parseTaskXml(utf16le(xml))).toEqual(expected)
    expect(parseTaskXml(xml)).toEqual(expected)
  })

  it('tells the triggers apart', () => {
    expect(summarizeArgs(['--board', B, '--claude', '--worktree', '/r', '--concurrency', '3'], []))
      .toMatchObject({ trigger: 'rules', runs: 'claude', worktree: '/r', concurrency: 3, boards: [{ id: B, name: null }] })
    expect(summarizeArgs(['--notifications', '--claude'], []).trigger).toBe('notifications')
    expect(summarizeArgs(['--board', B, '--activity', 'commented', '--claude'], []).trigger).toBe('activity')
  })
})

describe('kanso agent serve', () => {
  let dir = ''
  let stop: AbortController
  let served: Promise<number>
  let base = ''
  let token = ''
  let port = 0
  const programs: string[] = []
  const state = new Map<string, string>()

  async function install(name: string | null) {
    const suffix = name ? `-${name}` : ''
    const unitDir = join(dir, 'cfg', 'systemd', 'user')
    await mkdir(unitDir, { recursive: true })
    await mkdir(join(dir, 'cfg', 'kanso'), { recursive: true })
    const envPath = join(dir, 'cfg', 'kanso', `agent${suffix}.env`)
    await writeFile(envPath, envFile('https://k.test/kanso', `kb_${'s'.repeat(43)}`), { mode: 0o600 })
    await writeFile(join(unitDir, `kanso-agent${suffix}.service`), unitFile({ ...spec(['--board', B, '--claude'], [`Board ${B}: Kanso`]), name: name ?? undefined, workdir: dir }, envPath))
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kanso-serve-'))
    programs.length = 0
    state.clear()
    await install('triage')
    await install(null)
    await writeFile(join(dir, 'cfg', 'systemd', 'user', 'other.service'), '[Service]\n')
    const runProgram = async (file: string, args: string[]): Promise<ProgramResult> => {
      programs.push([file, ...args].join(' '))
      if (file === 'journalctl') return { code: 0, stdout: `log of ${args[2]}\n`, stderr: '' }
      const [, verb, unit] = args
      if (verb === 'show') return { code: 0, stdout: `LoadState=loaded\nActiveState=${state.get(unit!) ?? 'inactive'}\nSubState=dead\nMainPID=0\n`, stderr: '' }
      if (verb === 'start' || verb === 'restart') state.set(unit!, 'active')
      if (verb === 'stop') state.set(unit!, 'inactive')
      if (verb === 'start' && unit === 'kanso-agent.service') return { code: 1, stdout: '', stderr: 'Unit failed.' }
      return { code: 0, stdout: '', stderr: '' }
    }
    const out: string[] = []
    stop = new AbortController()
    const io: Io = {
      env: { XDG_CONFIG_HOME: join(dir, 'cfg') }, home: dir, stdout: t => out.push(t), stderr: () => {},
      readSecret: async () => '', fetch: globalThis.fetch, signal: stop.signal, runProgram, platform: 'linux',
    }
    served = run(['agent', 'serve', '--port', '0', '--json'], io)
    for (let i = 0; i < 100 && !out.length; i++) await new Promise(r => setTimeout(r, 10))
    const started = JSON.parse(out.join('')) as { url: string, port: number, token: string }
    port = started.port
    token = started.token
    base = `http://127.0.0.1:${port}`
    expect(started.url).toBe(`${base}/#token=${token}`)
  })

  afterEach(async () => {
    stop.abort()
    expect(await served).toBe(0)
    await rm(dir, { recursive: true, force: true })
  })

  const api = (method: string, path: string, headers: Record<string, string> = {}) =>
    fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, ...headers } })

  /** fetch() cannot set Host, so this goes through node:http. */
  const withHost = (host: string) => new Promise<number>((done, fail) => {
    const req = request({ host: '127.0.0.1', port, path: '/api/agents', headers: { host, authorization: `Bearer ${token}` } }, (res) => {
      res.resume()
      done(res.statusCode!)
    })
    req.on('error', fail)
    req.end()
  })

  it('serves the page without a token and with a strict CSP', async () => {
    const res = await fetch(`${base}/`)
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('<script src="/app.js"')
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
    expect((await fetch(`${base}/app.js`)).status).toBe(200)
  })

  it('refuses the API without the token, from other hosts and other origins', async () => {
    expect((await fetch(`${base}/api/agents`)).status).toBe(401)
    expect((await api('GET', '/api/agents', { authorization: 'Bearer nope' })).status).toBe(401)
    expect(await withHost(`evil.example:${port}`)).toBe(421)
    expect(await withHost(`localhost:${port}`)).toBe(200)
    expect(await withHost(`kanso.local:${port}`)).toBe(200)
    expect((await api('POST', '/api/agents/kanso-agent-triage.service/stop', { origin: 'https://evil.example' })).status).toBe(403)
    expect(programs.some(p => p.includes(' stop '))).toBe(false)
  })

  it('lists the installed agents with their state', async () => {
    const res = await api('GET', '/api/agents')
    expect(res.status).toBe(200)
    const body = await res.json() as { manager: string, agents: { id: string, name: string | null, site: string, args: string[], summary: { trigger: string, boards: unknown[] }, status: { state: string } }[] }
    expect(body.manager).toBe('systemd')
    const { agents } = body
    expect(agents.map(a => a.id)).toEqual(['kanso-agent.service', 'kanso-agent-triage.service'])
    expect(agents[1]).toMatchObject({ name: 'triage', site: 'https://k.test/kanso', args: ['--board', B, '--claude'], summary: { trigger: 'rules', boards: [{ id: B, name: 'Kanso' }] }, status: { state: 'stopped' } })
    expect(agents[0]!.name).toBeNull()
    expect(JSON.stringify(agents)).not.toContain('kb_')
  })

  it('starts, stops and restarts an agent and reports systemctl failures', async () => {
    let res = await api('POST', '/api/agents/kanso-agent-triage.service/start')
    expect(res.status).toBe(200)
    expect((await res.json() as { status: { state: string } }).status.state).toBe('running')
    res = await api('POST', '/api/agents/kanso-agent-triage.service/stop')
    expect((await res.json() as { status: { state: string } }).status.state).toBe('stopped')
    expect((await api('POST', '/api/agents/kanso-agent-triage.service/restart')).status).toBe(200)
    expect(programs).toContain('systemctl --user restart kanso-agent-triage.service')
    res = await api('POST', '/api/agents/kanso-agent.service/start')
    expect(res.status).toBe(500)
    expect(((await res.json()) as { error: { message: string } }).error.message).toContain('Unit failed.')
    expect((await api('GET', '/api/agents/kanso-agent-triage.service/start')).status).toBe(405)
  })

  it('shows logs, 404s unknown agents and uninstalls', async () => {
    const logs = await api('GET', '/api/agents/kanso-agent-triage.service/logs?lines=50')
    expect(await logs.json()).toMatchObject({ lines: 50, text: 'log of kanso-agent-triage.service\n' })
    expect(programs).toContain('journalctl --user -u kanso-agent-triage.service -n 50 --no-pager')
    expect((await api('GET', '/api/agents/other.service')).status).toBe(404)
    expect((await api('POST', '/api/agents/..%2F..%2Fx.service/stop')).status).toBe(404)
    expect((await api('DELETE', '/api/agents/kanso-agent-triage.service')).status).toBe(200)
    expect(programs).toContain('systemctl --user disable --now kanso-agent-triage.service')
    await expect(stat(join(dir, 'cfg', 'systemd', 'user', 'kanso-agent-triage.service'))).rejects.toThrow()
    await expect(stat(join(dir, 'cfg', 'kanso', 'agent-triage.env'))).rejects.toThrow()
    expect((await api('GET', '/api/agents/kanso-agent-triage.service')).status).toBe(404)
  })
})

describe('kanso agent serve options', () => {
  const io = (): Io => ({ env: {}, home: '/nowhere', stdout: () => {}, stderr: () => {}, readSecret: async () => '', fetch: globalThis.fetch, runProgram: async () => ({ code: 0, stdout: '', stderr: '' }) })
  it('rejects other options and serve options elsewhere', async () => {
    expect(await run(['agent', 'serve', '--claude'], io())).toBe(2)
    expect(await run(['agent', 'serve', '--port', 'x'], io())).toBe(2)
    expect(await run(['agent', 'run', '--port', '1', '--claude'], io())).toBe(2)
    expect(await run(['agent', 'serve', '--install', '--url'], io())).toBe(2)
    expect(await run(['agent', 'serve', '--url', '--port', '1'], io())).toBe(2)
    expect(await run(['agent', 'serve', '--dry-run'], io())).toBe(2)
    expect(await run(['agent', 'status', '--install'], io())).toBe(2)
  })
})

async function freePort(): Promise<number> {
  const s = createServer()
  await new Promise<void>(done => s.listen(0, '127.0.0.1', () => done()))
  const { port } = s.address() as AddressInfo
  await new Promise<void>(done => s.close(() => done()))
  return port
}

describe('kanso agent serve in the background', () => {
  let dir = ''
  const programs: string[] = []
  let out: string[] = []
  let err: string[] = []

  const io = (platform: NodeJS.Platform, signal?: AbortSignal): Io => ({
    env: { XDG_CONFIG_HOME: join(dir, 'cfg'), PATH: '/usr/bin:/bin', USER: 'me', USERNAME: 'me', USERDOMAIN: 'PC', LOCALAPPDATA: join(dir, 'local') },
    home: dir, stdout: t => out.push(t), stderr: t => err.push(t), readSecret: async () => '', fetch: globalThis.fetch,
    self: { node: '/usr/bin/node', script: '/opt/kanso/kanso.mjs', cwd: dir }, platform, uid: 501, signal,
    runProgram: async (file, args) => {
      programs.push([file, ...args].join(' '))
      if (file === 'loginctl') return { code: 0, stdout: 'yes\n', stderr: '' }
      if (file === 'systemctl' && args[1] === 'show' && args[2] === 'kanso-serve.service') return { code: 0, stdout: 'LoadState=loaded\nActiveState=active\nSubState=running\nMainPID=42\n', stderr: '' }
      return { code: 0, stdout: '', stderr: '' }
    },
  })

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kanso-serve-bg-'))
    programs.length = 0
    out = []
    err = []
  })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  it('installs a systemd unit with a fixed token, prints the link again and uninstalls', async () => {
    expect(await run(['agent', 'serve', '--install', '--port', '7999', '--json'], io('linux'))).toBe(0)
    const installed = JSON.parse(out.join('')) as { url: string, id: string, settingsPath: string }
    expect(installed.id).toBe('kanso-serve.service')
    const settingsPath = join(dir, 'cfg', 'kanso', 'serve.json')
    expect(installed.settingsPath).toBe(settingsPath)
    const settings = JSON.parse(await readFile(settingsPath, 'utf8')) as { port: number, host: string, token: string }
    expect(settings).toMatchObject({ port: 7999, host: '127.0.0.1' })
    expect((await stat(settingsPath)).mode & 0o777).toBe(0o600)
    expect(installed.url).toBe(pageUrl('127.0.0.1', 7999, settings.token))
    const unit = await readFile(join(dir, 'cfg', 'systemd', 'user', 'kanso-serve.service'), 'utf8')
    expect(unit).toContain('ExecStart=/usr/bin/node /opt/kanso/kanso.mjs agent serve --service\n')
    expect(unit).not.toContain(settings.token)
    expect(programs).toEqual(expect.arrayContaining(['systemctl --user enable kanso-serve.service', 'systemctl --user restart kanso-serve.service']))

    // Re-installing keeps the token (bookmarks keep working) and the port unless given.
    out = []
    expect(await run(['agent', 'serve', '--install', '--json'], io('linux'))).toBe(0)
    expect((JSON.parse(out.join('')) as { url: string }).url).toBe(installed.url)

    out = []
    expect(await run(['agent', 'serve', '--url'], io('linux'))).toBe(0)
    expect(out.join('')).toBe(`${installed.url}\n`)
    expect(err.join('')).toBe('')

    // The agents' own listing never shows the page service.
    out = []
    expect(await run(['agent', 'ls', '--json'], io('linux'))).toBe(0)
    expect(JSON.parse(out.join(''))).toEqual([])

    out = []
    expect(await run(['agent', 'serve', '--uninstall'], io('linux'))).toBe(0)
    expect(programs).toContain('systemctl --user disable --now kanso-serve.service')
    await expect(stat(settingsPath)).rejects.toThrow()
    expect(await run(['agent', 'serve', '--url'], io('linux'))).toBe(1)
    expect(await run(['agent', 'serve', '--uninstall'], io('linux'))).toBe(1)
  })

  it('installs a LaunchAgent on macOS and a scheduled task on Windows (dry run)', async () => {
    expect(await run(['agent', 'serve', '--install', '--dry-run', '--json'], io('darwin'))).toBe(0)
    const mac = JSON.parse(out.at(-1)!) as { id: string, definition: string, commands: string[] }
    expect(mac.id).toBe('org.kanso.serve')
    expect(mac.definition).toContain('<string>serve</string>\n    <string>--service</string>')
    expect(mac.commands).toContain(`launchctl bootstrap gui/501 ${join(dir, 'Library', 'LaunchAgents', 'org.kanso.serve.plist')}`)

    out = []
    expect(await run(['agent', 'serve', '--install', '--dry-run', '--json'], io('win32'))).toBe(0)
    const win = JSON.parse(out.at(-1)!) as { id: string, definition: string, commands: string[] }
    expect(win.id).toBe('kanso-serve')
    expect(win.definition).toContain(`agent serve --service --log-file ${join(dir, 'local', 'kanso', 'logs', 'serve.log')}`)
    expect(win.commands.some(c => c.startsWith('icacls ') && c.includes('serve.json'))).toBe(true)
    await expect(stat(join(dir, 'cfg', 'kanso', 'serve.json'))).rejects.toThrow()
    expect(programs).toEqual([])
  })

  it('--service listens with the stored settings and token', async () => {
    const port = await freePort()
    await mkdir(join(dir, 'cfg', 'kanso'), { recursive: true })
    const token = 't'.repeat(43)
    await writeFile(join(dir, 'cfg', 'kanso', 'serve.json'), JSON.stringify({ port, host: '127.0.0.1', token }))
    const stop = new AbortController()
    const served = run(['agent', 'serve', '--service'], io('linux', stop.signal))
    for (let i = 0; i < 100 && !err.length; i++) await new Promise(r => setTimeout(r, 10))
    expect(err.join('')).toContain(`agents page on http://127.0.0.1:${port}/`)
    expect(err.join('')).not.toContain(token)
    const res = await fetch(`http://127.0.0.1:${port}/api/agents`, { headers: { authorization: `Bearer ${token}` } })
    expect(res.status).toBe(200)
    stop.abort()
    expect(await served).toBe(0)
  })
})

describe('kanso agent serve on macOS', () => {
  it('lists LaunchAgents and reads their log file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kanso-serve-mac-'))
    try {
      const agents = join(dir, 'Library', 'LaunchAgents')
      await mkdir(agents, { recursive: true })
      await mkdir(join(dir, 'Library', 'Logs', 'kanso'), { recursive: true })
      await mkdir(join(dir, 'cfg', 'kanso'), { recursive: true })
      const envPath = join(dir, 'cfg', 'kanso', 'agent-mac.env')
      await writeFile(envPath, envFile('https://k.test', `kb_${'s'.repeat(43)}`))
      await writeFile(join(agents, 'org.kanso.agent-mac.plist'), plistFile({ ...spec(['--notifications', '--claude']), name: 'mac' }, 'org.kanso.agent-mac', envPath, '/x.log'))
      await writeFile(join(agents, 'org.kanso.serve.plist'), '<plist/>')
      await writeFile(join(dir, 'Library', 'Logs', 'kanso', 'agent-mac.log'), 'one\ntwo\nthree\n')
      const programs: string[] = []
      const out: string[] = []
      const stop = new AbortController()
      const served = run(['agent', 'serve', '--port', '0', '--json'], {
        env: { XDG_CONFIG_HOME: join(dir, 'cfg') }, home: dir, stdout: t => out.push(t), stderr: () => {}, readSecret: async () => '',
        fetch: globalThis.fetch, signal: stop.signal, platform: 'darwin', uid: 501,
        runProgram: async (file, args) => {
          programs.push([file, ...args].join(' '))
          return args[0] === 'print' ? { code: 0, stdout: '\tstate = running\n\tpid = 9\n', stderr: '' } : { code: 0, stdout: '', stderr: '' }
        },
      })
      for (let i = 0; i < 100 && !out.length; i++) await new Promise(r => setTimeout(r, 10))
      const { port, token } = JSON.parse(out.join('')) as { port: number, token: string }
      const call = (method: string, path: string) => fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` } })
      const body = await (await call('GET', '/api/agents')).json() as { manager: string, agents: { id: string, site: string, summary: { trigger: string }, status: { state: string } }[] }
      expect(body.manager).toBe('launchd')
      expect(body.agents).toMatchObject([{ id: 'org.kanso.agent-mac', site: 'https://k.test', summary: { trigger: 'notifications' }, status: { state: 'running' } }])
      expect(await (await call('GET', '/api/agents/org.kanso.agent-mac/logs?lines=2')).json()).toMatchObject({ text: 'two\nthree\n' })
      expect((await call('POST', '/api/agents/org.kanso.agent-mac/restart')).status).toBe(200)
      expect(programs).toContain('launchctl kickstart -k gui/501/org.kanso.agent-mac')
      stop.abort()
      expect(await served).toBe(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
