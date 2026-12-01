import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { envFile, parseEnvFile, unitPath } from '../../../cli/src/agentInstall'
import { parseLaunchctlPrint } from '../../../cli/src/services/darwin'
import { systemdArg } from '../../../cli/src/services/linux'
import { parseTaskStatus, windowsArg } from '../../../cli/src/services/win32'
import type { Io, ProgramResult } from '../../../cli/src/io'
import { run } from '../../../cli/src/main'

const token = `kb_${'a'.repeat(43)}`
const B = '11111111-1111-4111-8111-111111111111'
const TODO = 'aaaaaaaa-0000-4000-8000-000000000001'
const BOT = 'cccccccc-0000-4000-8000-000000000001'

let dir = ''
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'kanso-install-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

function harness(opts: {
  isBot?: boolean
  systemd?: boolean
  linger?: string
  claude?: boolean
  platform?: NodeJS.Platform
  /** Answers per program, before the defaults. */
  answer?: (file: string, args: string[]) => ProgramResult | undefined
} = {}) {
  const { isBot = true, systemd = true, linger = 'no', claude = true, platform = 'linux' } = opts
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname.replace(/^\/kanso/, '')
    if (path === '/api/me') return Response.json({ id: BOT, name: isBot ? 'Triage bot' : 'Alice', email: 'x@k.test', isBot, isAdmin: false, locale: null })
    if (path === '/api/boards') return Response.json([{ id: B, name: 'Kanso' }])
    if (path === `/api/boards/${B}`) return Response.json({ id: B, name: 'Kanso', columns: [{ id: TODO, title: 'To do' }] })
    return Response.json({ statusCode: 404, message: 'Not found' }, { status: 404 })
  })
  const programs: string[] = []
  const runProgram = vi.fn(async (file: string, args: string[]): Promise<ProgramResult> => {
    programs.push([file, ...args].join(' '))
    const answered = opts.answer?.(file, args)
    if (answered) return answered
    if (!systemd && file === 'systemctl') return { code: null, stdout: '', stderr: 'spawn systemctl ENOENT' }
    if (file === 'loginctl') return { code: 0, stdout: `${linger}\n`, stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  })
  const out: string[] = []
  const err: string[] = []
  const bin = join(dir, 'bin')
  const io: Io = {
    env: { KANSO_CONFIG: join(dir, 'config.json'), KANSO_URL: 'https://k.test/kanso', KANSO_TOKEN: token, XDG_CONFIG_HOME: join(dir, 'cfg'), PATH: `${bin}:relative:/usr/bin`, USER: 'tj', USERNAME: 'tj', USERDOMAIN: 'OFFICE', LOCALAPPDATA: join(dir, 'local') },
    home: dir,
    stdout: t => out.push(t),
    stderr: t => err.push(t),
    readSecret: async () => '',
    fetch: fetch as unknown as Io['fetch'],
    self: { node: '/opt/node 22/bin/node', script: '/home/tj/.local/bin/kanso', cwd: dir },
    runProgram,
    platform,
    uid: 501,
  }
  const setup = async () => {
    await mkdir(bin, { recursive: true })
    if (claude) {
      await writeFile(join(bin, 'claude'), '#!/bin/sh\n')
      await chmod(join(bin, 'claude'), 0o755)
    }
  }
  return {
    programs, out: () => out.join(''), err: () => err.join(''),
    cli: async (...argv: string[]) => { await setup(); return run(argv, io) },
    unit: (name = 'kanso-agent') => readFile(join(dir, 'cfg', 'systemd', 'user', `${name}.service`), 'utf8'),
    envPath: (name = 'agent') => join(dir, 'cfg', 'kanso', `${name}.env`),
    file: (...parts: string[]) => readFile(join(dir, ...parts), 'utf8'),
  }
}

describe('kanso agent install', () => {
  it('quotes ExecStart arguments for systemd', () => {
    expect(systemdArg('--board')).toBe('--board')
    expect(systemdArg('50%')).toBe('"50%%"')
    expect(systemdArg('say "hi" $HOME\nnow')).toBe('"say \\"hi\\" $$HOME\\nnow"')
    expect(unitPath(['/n/bin', '/c/bin'], '/c/bin:rel:/usr/bin')).toBe('/n/bin:/c/bin:/usr/bin')
  })

  it('writes the unit and the token file, then enables and starts it', async () => {
    const h = harness()
    expect(await h.cli('agent', 'install', '--name', 'triage', '--board', 'Kanso', '--columns', 'to do', '--claude', '--comment', 'failure', '--prompt', 'Fix "it" 100%')).toBe(0)
    const unit = await h.unit('kanso-agent-triage')
    expect(unit).toContain(`EnvironmentFile=${h.envPath('agent-triage')}`)
    expect(unit).toContain(`WorkingDirectory=${dir}`)
    expect(unit).toContain(`Environment="PATH=/opt/node 22/bin:${join(dir, 'bin')}:/usr/bin"`)
    expect(unit).toContain(`ExecStart="/opt/node 22/bin/node" /home/tj/.local/bin/kanso agent run --board ${B} --activity created,moved --columns ${TODO} --claude --prompt "Fix \\"it\\" 100%%" --comment failure\n`)
    expect(unit).toContain('# Runs as Triage bot (bot) on https://k.test/kanso')
    expect(unit).toContain(`# Column ${TODO}: To do`)
    expect(unit).toContain('KillMode=mixed')
    const envPath = h.envPath('agent-triage')
    expect(await readFile(envPath, 'utf8')).toContain(`KANSO_URL='https://k.test/kanso'\nKANSO_TOKEN='${token}'\n`)
    expect((await stat(envPath)).mode & 0o777).toBe(0o600)
    expect(h.programs).toEqual([
      'systemctl --user show --property=Version',
      'systemctl --user daemon-reload',
      'systemctl --user enable kanso-agent-triage.service',
      'systemctl --user restart kanso-agent-triage.service',
      'loginctl show-user tj --property=Linger --value',
    ])
    expect(h.out()).toContain('journalctl --user -u kanso-agent-triage -f')
    expect(h.out()).toContain('loginctl enable-linger tj')
    expect(h.err()).toBe('')
  })

  it('keeps the --claude work options in the unit', async () => {
    const h = harness()
    execFileSync('git', ['init', '-q', join(dir, 'repo')])
    expect(await h.cli('agent', 'install', '--dry-run', '--board', 'Kanso', '--claude', '--permission-mode', 'auto', '--worktree', 'repo',
      '--setup', 'cp ../../../.env . && pnpm install', '--log-time')).toBe(0)
    expect(h.out()).toContain(`agent run --board ${B} --claude --permission-mode auto --worktree ${join(dir, 'repo')} --setup "cp ../../../.env . && pnpm install" --log-time\n`)
  })

  it('previews without writing, and never prints the token', async () => {
    const h = harness({ linger: 'yes' })
    expect(await h.cli('agent', 'install', '--dry-run', '--notifications', '--cmd', './handle.sh')).toBe(0)
    expect(h.out()).toContain('ExecStart="/opt/node 22/bin/node" /home/tj/.local/bin/kanso agent run --notifications --cmd ./handle.sh')
    expect(h.out()).toContain("KANSO_TOKEN='kb_aaaa…'")
    expect(h.out()).not.toContain(token)
    expect(h.programs).toEqual([])
    await expect(h.unit()).rejects.toThrow()
  })

  it('checks the options like agent run and warns about a personal token', async () => {
    const h = harness({ isBot: false })
    expect(await h.cli('agent', 'install', '--board', 'Kanso', '--claude')).toBe(2)
    expect(h.err()).toContain('Agent rules name a bot')
    const p = harness({ isBot: false })
    expect(await p.cli('agent', 'install', '--board', 'Kanso', '--activity', 'moved', '--cmd', 'true')).toBe(0)
    expect(p.err()).toContain("the token is Alice's own")
    expect(await harness().cli('agent', 'run', '--name', 'x', '--notifications', '--cmd', 'true')).toBe(2)
  })

  it('needs claude on PATH for --claude', async () => {
    const h = harness({ claude: false })
    expect(await h.cli('agent', 'install', '--notifications', '--claude')).toBe(1)
    expect(h.err()).toContain('claude was not found on PATH')
  })

  it('writes nothing without a systemd user manager', async () => {
    const h = harness({ systemd: false })
    expect(await h.cli('agent', 'install', '--notifications', '--cmd', 'true')).toBe(1)
    expect(h.err()).toContain('No systemd user manager here')
    expect(h.out()).toContain('[Service]')
    await expect(h.unit()).rejects.toThrow()
  })

  it('uninstalls: stops the unit and removes both files', async () => {
    const h = harness()
    expect(await h.cli('agent', 'install', '--name', 'triage', '--notifications', '--cmd', 'true')).toBe(0)
    const u = harness()
    expect(await u.cli('agent', 'uninstall', '--name', 'triage')).toBe(0)
    expect(u.programs[0]).toBe('systemctl --user disable --now kanso-agent-triage.service')
    await expect(u.unit('kanso-agent-triage')).rejects.toThrow()
    await expect(readFile(u.envPath('agent-triage'))).rejects.toThrow()
    expect(u.out()).toContain('revoke it in Kanso')
    const again = harness()
    expect(await again.cli('agent', 'uninstall', '--name', 'triage')).toBe(1)
    expect(again.err()).toContain('No agent "triage" is installed')
    expect(await again.cli('agent', 'uninstall', '--board', 'x')).toBe(2)
  })

  it('lists, checks, starts and stops agents, and shows their log', async () => {
    const h = harness({
      answer: (file, args) => file === 'systemctl' && args[1] === 'show' && args[2]?.endsWith('.service')
        ? { code: 0, stdout: 'LoadState=loaded\nActiveState=active\nSubState=running\nMainPID=4242\nExecMainStatus=0\n', stderr: '' }
        : file === 'journalctl' ? { code: 0, stdout: 'line 1\nline 2\n', stderr: '' } : undefined,
    })
    expect(await h.cli('agent', 'install', '--name', 'triage', '--notifications', '--cmd', 'true')).toBe(0)
    expect(await h.cli('agent', 'install', '--notifications', '--cmd', 'true')).toBe(0)
    expect(await h.cli('agent', 'ls', '--json')).toBe(0)
    const rows = JSON.parse(h.out().slice(h.out().lastIndexOf('[')))
    expect(rows).toEqual([
      { name: null, id: 'kanso-agent.service', state: 'running', detail: 'active (running), pid 4242' },
      { name: 'triage', id: 'kanso-agent-triage.service', state: 'running', detail: 'active (running), pid 4242' },
    ])
    expect(await h.cli('agent', 'status', '--name', 'triage')).toBe(0)
    expect(h.out()).toContain('kanso-agent-triage.service (systemd): running – active (running), pid 4242')
    expect(await h.cli('agent', 'stop', '--name', 'triage')).toBe(0)
    expect(await h.cli('agent', 'restart', '--name', 'triage')).toBe(0)
    expect(await h.cli('agent', 'logs', '--name', 'triage', '--lines', '20')).toBe(0)
    expect(h.out()).toContain('line 1\nline 2\n')
    expect(h.programs.slice(-3)).toEqual([
      'systemctl --user stop kanso-agent-triage.service',
      'systemctl --user restart kanso-agent-triage.service',
      'journalctl --user -u kanso-agent-triage.service -n 20 --no-pager',
    ])
    expect(await h.cli('agent', 'status', '--name', 'other')).toBe(1)
    expect(h.err()).toContain('No agent "other" is installed')
    expect(await h.cli('agent', 'status', '--lines', '3')).toBe(2)
  })

  it('macOS: writes a LaunchAgent that reads the token file, and loads it with launchctl', async () => {
    const h = harness({ platform: 'darwin' })
    expect(await h.cli('agent', 'install', '--name', 'triage', '--board', 'Kanso', '--columns', 'to do', '--claude', '--prompt', 'Fix <it> & "that"')).toBe(0)
    const plist = await h.file('Library', 'LaunchAgents', 'org.kanso.agent-triage.plist')
    const envPath = h.envPath('agent-triage')
    expect(plist).toContain('<string>org.kanso.agent-triage</string>')
    expect(plist).toContain(`<string>/opt/node 22/bin/node</string>
    <string>/home/tj/.local/bin/kanso</string>
    <string>agent</string>
    <string>run</string>
    <string>--board</string>
    <string>${B}</string>`)
    expect(plist).toContain('<string>Fix &lt;it&gt; &amp; &quot;that&quot;</string>')
    expect(plist).toContain(`<string>--env-file</string>\n    <string>${envPath}</string>\n  </array>`)
    expect(plist).toContain(`<key>PATH</key>\n    <string>/opt/node 22/bin:${join(dir, 'bin')}:/usr/bin</string>`)
    expect(plist).toContain(`<key>StandardOutPath</key>\n  <string>${join(dir, 'Library', 'Logs', 'kanso', 'agent-triage.log')}</string>`)
    expect(plist).toContain('<key>SuccessfulExit</key>\n    <false/>')
    expect(plist).not.toContain(token)
    expect(plist).not.toMatch(/<!--(?:(?!-->)[\s\S])*--(?!>)/)
    expect((await stat(envPath)).mode & 0o777).toBe(0o600)
    expect((await stat(join(dir, 'Library', 'Logs', 'kanso'))).isDirectory()).toBe(true)
    expect(h.programs).toEqual([
      'launchctl print gui/501',
      'launchctl bootout gui/501/org.kanso.agent-triage',
      'launchctl enable gui/501/org.kanso.agent-triage',
      `launchctl bootstrap gui/501 ${join(dir, 'Library', 'LaunchAgents', 'org.kanso.agent-triage.plist')}`,
    ])
    expect(h.out()).toContain(`Started org.kanso.agent-triage (launchd)`)
    expect(h.out()).toContain(`tail -f '${join(dir, 'Library', 'Logs', 'kanso', 'agent-triage.log')}'`)
    expect(h.out()).not.toContain('linger')

    const u = harness({ platform: 'darwin' })
    expect(await u.cli('agent', 'uninstall', '--name', 'triage')).toBe(0)
    expect(u.programs).toEqual(['launchctl bootout gui/501/org.kanso.agent-triage'])
    await expect(u.file('Library', 'LaunchAgents', 'org.kanso.agent-triage.plist')).rejects.toThrow()
  })

  it('macOS: status from launchctl print, the log from its file', async () => {
    const print = '{\n\tstate = not running\n\tpid = 12\n\tlast exit code = 1\n}'
    expect(parseLaunchctlPrint(print)).toEqual({ state: 'not running', pid: '12', lastExit: '1' })
    const h = harness({ platform: 'darwin', answer: (file, args) => file === 'launchctl' && args[0] === 'print' && args[1]?.includes('/') ? { code: 0, stdout: print, stderr: '' } : undefined })
    expect(await h.cli('agent', 'install', '--notifications', '--cmd', 'true')).toBe(0)
    expect(await h.cli('agent', 'status')).toBe(0)
    expect(h.out()).toContain('org.kanso.agent (launchd): failed – not running, pid 12, last exit 1')
    expect(await h.cli('agent', 'logs')).toBe(1)
    expect(h.err()).toContain('No log yet')
    await writeFile(join(dir, 'Library', 'Logs', 'kanso', 'agent.log'), Array.from({ length: 80 }, (_, i) => `l${i}`).join('\n'))
    expect(await h.cli('agent', 'logs', '--lines', '2')).toBe(0)
    expect(h.out()).toMatch(/l78\nl79\n$/)
    expect(await h.cli('agent', 'restart')).toBe(0)
    expect(h.programs.at(-1)).toBe('launchctl kickstart -k gui/501/org.kanso.agent')
  })

  it('macOS: writes nothing without a GUI session', async () => {
    const h = harness({ platform: 'darwin', answer: file => file === 'launchctl' ? { code: 112, stdout: '', stderr: 'Could not find domain for' } : undefined })
    expect(await h.cli('agent', 'install', '--notifications', '--cmd', 'true')).toBe(1)
    expect(h.err()).toContain('No launchd GUI session here')
    await expect(h.file('Library', 'LaunchAgents', 'org.kanso.agent.plist')).rejects.toThrow()
  })

  it('Windows: creates a logon task from XML without admin rights, the token file for the user alone', async () => {
    const h = harness({ platform: 'win32' })
    expect(await h.cli('agent', 'install', '--name', 'triage', '--notifications', '--cmd', 'echo "done" & exit 0')).toBe(0)
    const xmlPath = join(dir, 'cfg', 'kanso', 'agent-triage.task.xml')
    const raw = await readFile(xmlPath)
    expect([...raw.subarray(0, 2)]).toEqual([0xFF, 0xFE])
    const task = raw.subarray(2).toString('utf16le')
    const envPath = h.envPath('agent-triage')
    const log = join(dir, 'local', 'kanso', 'logs', 'agent-triage.log')
    expect(task).toContain('<UserId>OFFICE\\tj</UserId>')
    expect(task).toContain('<LogonType>InteractiveToken</LogonType>\r\n      <RunLevel>LeastPrivilege</RunLevel>')
    expect(task).toContain('<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>')
    expect(task).toContain('<Command>&quot;/opt/node 22/bin/node&quot;</Command>')
    expect(task).toContain(`<Arguments>/home/tj/.local/bin/kanso agent run --notifications --cmd &quot;echo \\&quot;done\\&quot; &amp; exit 0&quot; --env-file ${envPath} --log-file ${log}</Arguments>`)
    expect(task).not.toContain(token)
    expect(await readFile(envPath, 'utf8')).toContain(`KANSO_TOKEN='${token}'`)
    expect(h.programs).toEqual([
      'schtasks /Query /FO CSV /NH',
      `icacls ${envPath} /inheritance:r /grant:r OFFICE\\tj:F`,
      `schtasks /Create /TN kanso-agent-triage /XML ${xmlPath} /F`,
      'schtasks /End /TN kanso-agent-triage',
      'schtasks /Run /TN kanso-agent-triage',
    ])
    expect(h.out()).toContain('Started kanso-agent-triage (Task Scheduler)')

    expect(await h.cli('agent', 'stop', '--name', 'triage')).toBe(0)
    expect(h.programs.at(-1)).toBe('schtasks /End /TN kanso-agent-triage')
    const u = harness({ platform: 'win32' })
    expect(await u.cli('agent', 'uninstall', '--name', 'triage')).toBe(0)
    expect(u.programs).toEqual(['schtasks /End /TN kanso-agent-triage', 'schtasks /Delete /TN kanso-agent-triage /F'])
    await expect(readFile(xmlPath)).rejects.toThrow()
    expect(u.out()).toContain(`The log stays in ${log}`)
  })

  it('Windows: refuses % in task arguments and reads the task state', async () => {
    const h = harness({ platform: 'win32' })
    expect(await h.cli('agent', 'install', '--notifications', '--cmd', 'echo %PATH%')).toBe(2)
    expect(h.err()).toContain('cannot hold "%"')
    expect(h.programs).toEqual([])
    expect(windowsArg('plain')).toBe('plain')
    expect(windowsArg('')).toBe('""')
    expect(windowsArg('C:\\Program Files\\node\\')).toBe('"C:\\Program Files\\node\\\\"')
    expect(windowsArg('say \\"hi\\"')).toBe('"say \\\\\\"hi\\\\\\""')
    expect(parseTaskStatus('missing\r\n').state).toBe('not-installed')
    expect(parseTaskStatus('Running 267009')).toEqual({ state: 'running', detail: 'Running, last result 267009' })
    expect(parseTaskStatus('Ready 267011')).toEqual({ state: 'stopped', detail: 'Ready' })
    expect(parseTaskStatus('Ready 267014').state).toBe('stopped')
    expect(parseTaskStatus('Ready 1').state).toBe('failed')
    const s = harness({ platform: 'win32', answer: file => file === 'powershell.exe' ? { code: 0, stdout: 'Running 267009\r\n', stderr: '' } : undefined })
    expect(await s.cli('agent', 'install', '--notifications', '--cmd', 'true')).toBe(0)
    expect(await s.cli('agent', 'status')).toBe(0)
    expect(s.out()).toContain('kanso-agent (Task Scheduler): running')
    const ps = s.programs.at(-1)!.split(' ')
    expect(Buffer.from(ps.at(-1)!, 'base64').toString('utf16le')).toContain(`Get-ScheduledTask -TaskName 'kanso-agent'`)
  })

  it('writes and reads environment files', () => {
    const text = envFile('https://k.test', token, { KANSO_CLAUDE_BIN: 'C:\\Users\\tj\\.local\\bin\\claude.exe' }, true)
    expect(parseEnvFile(text)).toEqual({ KANSO_URL: 'https://k.test', KANSO_TOKEN: token, KANSO_CLAUDE_BIN: 'C:\\Users\\tj\\.local\\bin\\claude.exe' })
    expect(() => envFile('https://k.test', token, { KANSO_CLAUDE_BIN: 'C:\\x' })).toThrow()
    expect(parseEnvFile('# c\nKANSO_URL=https://x\r\nOTHER=1\n')).toEqual({ KANSO_URL: 'https://x' })
    expect(() => parseEnvFile('nonsense line')).toThrow('Unreadable line')
  })
})
