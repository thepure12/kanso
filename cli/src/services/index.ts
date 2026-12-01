import { CliError, type Io } from '../io.ts'
import { darwinHost } from './darwin.ts'
import { linuxHost } from './linux.ts'
import type { HostContext, ServiceHost } from './types.ts'
import { win32Host } from './win32.ts'

export type { AgentServiceSpec, ServiceCommand, ServiceHost, ServicePaths, ServiceState, ServiceStatus } from './types.ts'
export { commandText } from './types.ts'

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
