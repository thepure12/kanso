import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Io } from '../../../cli/src/io'
import { run } from '../../../cli/src/main'
import { claudeCommand, programCandidates, shellCommand, shimTarget } from '../../../cli/src/processes'

const token = `kb_${'e'.repeat(43)}`

let dir = ''
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'kanso-proc-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

describe('portable agent runs', () => {
  it('runs --cmd through sh, or cmd.exe verbatim on Windows', () => {
    expect(shellCommand('echo hi', 'linux')).toEqual({ file: '/bin/sh', args: ['-c', 'echo hi'], verbatim: false })
    expect(shellCommand('echo "a b" & dir', 'win32', { ComSpec: 'C:\\Windows\\system32\\cmd.exe' }))
      .toEqual({ file: 'C:\\Windows\\system32\\cmd.exe', args: ['/d', '/s', '/c', '"echo "a b" & dir"'], verbatim: true })
  })

  it('finds programs with PATHEXT on Windows', () => {
    expect(programCandidates('claude', 'C:\\bin;rel;D:\\tools', 'C:\\work', 'win32', '.EXE;.CMD'))
      .toEqual(['C:\\bin\\claude.exe', 'C:\\bin\\claude.cmd', 'D:\\tools\\claude.exe', 'D:\\tools\\claude.cmd'])
    expect(programCandidates('C:\\x\\claude.cmd', '', 'C:\\work', 'win32', '.EXE;.CMD')).toEqual(['C:\\x\\claude.cmd'])
    expect(programCandidates('.\\claude', '', 'C:\\work', 'win32', '.EXE')).toEqual(['C:\\work\\claude.exe'])
    expect(programCandidates('claude', '/a:rel:/b', '/w', 'linux')).toEqual(['/a/claude', '/b/claude'])
    expect(programCandidates('./claude', '/a', '/w', 'darwin')).toEqual(['/w/claude'])
  })

  it('runs an npm claude.cmd shim through node, never through cmd.exe', async () => {
    const shim = `@ECHO off\r\nGOTO start\r\n:start\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n`
    expect(shimTarget(shim)).toBe('node_modules\\@anthropic-ai\\claude-code\\cli.js')
    expect(shimTarget('"%~dp0\\..\\lib\\cli.mjs" %*')).toBe('..\\lib\\cli.mjs')
    expect(shimTarget('@echo off\r\nclaude.exe %*')).toBeNull()
    expect(await claudeCommand('claude', { platform: 'linux', env: {}, cwd: '/', node: '/n' })).toEqual({ file: 'claude', args: [] })
    await expect(claudeCommand('claude', { platform: 'win32', env: { PATH: '' }, cwd: 'C:\\', node: 'node.exe' })).rejects.toThrow('was not found on PATH')
  })

  it('reads the token from --env-file and writes its output to --log-file', async () => {
    const envPath = join(dir, 'agent.env')
    await writeFile(envPath, `# test\nKANSO_URL='https://k.test/kanso'\nKANSO_TOKEN='${token}'\n`)
    const logPath = join(dir, 'logs', 'agent.log')
    await mkdir(join(dir, 'logs'))
    await writeFile(logPath, 'x'.repeat(11 * 1024 * 1024))
    const fetch = vi.fn(async (_input: string | URL | Request, init: RequestInit = {}) => {
      expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${token}`)
      return Response.json({ statusCode: 401, message: 'Invalid token' }, { status: 401 })
    })
    const out: string[] = []
    const io: Io = {
      env: { KANSO_CONFIG: join(dir, 'config.json') },
      home: dir,
      stdout: t => out.push(t),
      stderr: t => out.push(t),
      readSecret: async () => '',
      fetch: fetch as unknown as Io['fetch'],
      self: { node: process.execPath, script: join(dir, 'kanso.mjs'), cwd: dir },
    }
    expect(await run(['agent', 'run', '--env-file', 'agent.env', '--log-file', 'logs/agent.log', '--notifications', '--cmd', 'true'], io)).toBe(1)
    expect(fetch).toHaveBeenCalled()
    const log = await readFile(logPath, 'utf8')
    expect(log).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z kanso agent: following notifications\n/)
    expect(log).toContain('401')
    expect((await readFile(`${logPath}.1`)).length).toBe(11 * 1024 * 1024)
    expect(await run(['agent', 'install', '--env-file', 'x', '--notifications', '--cmd', 'true'], io)).toBe(2)
  })

  it('finds executables on this system', async () => {
    if (process.platform === 'win32') return
    const bin = join(dir, 'bin')
    await mkdir(bin)
    await writeFile(join(bin, 'tool'), '#!/bin/sh\n')
    await chmod(join(bin, 'tool'), 0o755)
    const { findProgram } = await import('../../../cli/src/processes')
    expect(await findProgram('tool', `/nowhere:${bin}`, dir)).toBe(join(bin, 'tool'))
    expect(await findProgram('missing', bin, dir)).toBeNull()
  })
})
