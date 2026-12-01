import { createWriteStream } from 'node:fs'
import { mkdir, open, rename, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { CliError } from '../io.ts'
import { lastLines } from './types.ts'

/** Log files of the launchd and Task Scheduler hosts (systemd has the journal). */

/** The last `lines` lines of a log file, reading at most its last 1 MB. */
export async function tailFile(path: string, lines: number): Promise<string> {
  const file = await open(path, 'r').catch((err: NodeJS.ErrnoException) => {
    throw new Error(err.code === 'ENOENT' ? `No log yet (${path}).` : `Cannot read ${path}: ${err.message}`)
  })
  try {
    const { size } = await file.stat()
    const length = Math.min(size, 1024 * 1024)
    const buf = Buffer.alloc(length)
    await file.read(buf, 0, length, size - length)
    let text = buf.toString('utf8')
    if (length < size) text = text.slice(text.indexOf('\n') + 1)
    return lastLines(text, lines)
  } finally {
    await file.close()
  }
}

/** Keeps a log file below `max` bytes: moves it to `<path>.1` (replacing an older one) when it is bigger. */
export async function rotateLog(path: string, max = 10 * 1024 * 1024): Promise<void> {
  const s = await stat(path).catch(() => null)
  if (s && s.size > max) await rename(path, `${path}.1`).catch(() => {})
}

/** `--log-file`: an append stream (moved aside past 10 MB first). */
export async function openLog(path: string): Promise<{ write: (text: string) => void, close: () => Promise<void> }> {
  await mkdir(dirname(path), { recursive: true })
  await rotateLog(path)
  const stream = createWriteStream(path, { flags: 'a' })
  await new Promise<void>((ok, fail) => {
    stream.once('open', () => ok())
    stream.once('error', (err: Error) => fail(new CliError(`--log-file: cannot open ${path}: ${err.message}`)))
  })
  return {
    write: (text: string) => { stream.write(text) },
    close: () => new Promise<void>(done => stream.end(done)),
  }
}
