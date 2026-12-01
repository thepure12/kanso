import { rm } from 'node:fs/promises'
import { CliError, type Io } from '../io.ts'
import { darwinHost } from './darwin.ts'
import { linuxHost } from './linux.ts'
import { commandText, type HostContext, type RunProgram, type ServiceCommand, type ServiceHost, type ServicePaths } from './types.ts'
import { win32Host } from './win32.ts'

export type {
  AgentDefinition, AgentServiceSpec, RunProgram, ServerServiceSpec, ServiceCommand, ServiceHost, ServicePaths, ServiceState, ServiceStatus,
} from './types.ts'
export { commandText }

/** The service manager of this system: systemd (Linux), launchd (macOS), Task Scheduler (Windows). */
export function serviceHost(platform: NodeJS.Platform, ctx: HostContext): ServiceHost {
  if (platform === 'linux') return linuxHost(ctx)
  if (platform === 'darwin') return darwinHost(ctx)
  if (platform === 'win32') return win32Host(ctx)
  throw new CliError(`kanso agent install supports Linux (systemd), macOS (launchd) and Windows (Task Scheduler), not ${platform}; run "kanso agent run" under your own service manager.`)
}

/** The service host for the system of `io` (default: this one). */
export function hostFor(io: Io): ServiceHost {
  return serviceHost(io.platform ?? process.platform, { env: io.env, home: io.home, uid: io.uid })
}

/** Runs service commands in order; the first required one that fails stops with its output. */
export async function runServiceCommands(run: RunProgram, commands: ServiceCommand[]): Promise<void> {
  for (const c of commands) {
    const r = await run(c.file, c.args)
    if (r.code !== 0 && !c.optional) throw new CliError(`${commandText(c)} failed: ${(r.stderr || r.stdout || `${c.file} not found`).trim()}`)
  }
}

/** Stops and unregisters a service, then removes its definition and environment (or settings) file. */
export async function removeService(host: ServiceHost, run: RunProgram, paths: ServicePaths): Promise<{ stopped: boolean, error: string }> {
  let stopped: { stopped: boolean, error: string } | null = null
  for (const c of host.uninstall(paths)) {
    const r = await run(c.file, c.args)
    if (!c.optional && !stopped) stopped = { stopped: r.code === 0, error: (r.stderr || r.stdout || `${c.file} not found`).trim() }
  }
  await rm(paths.definitionPath, { force: true })
  await rm(paths.envPath, { force: true })
  for (const c of host.afterUninstall(paths)) await run(c.file, c.args)
  return stopped ?? { stopped: true, error: '' }
}
