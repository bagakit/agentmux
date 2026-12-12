import { execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export type DaemonProcess = {
  pid: number
  socketPath: string
  stateDirectory: string
}

export function processIsGone(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return true
    throw error
  }
}

export async function daemonProcesses(daemonPath: string, runtimeDirectory: string): Promise<DaemonProcess[]> {
  const result = await execFileAsync('ps', ['-axo', 'pid=,command='], {
    timeout: 5_000,
    maxBuffer: 4 * 1024 * 1024
  })
  return result.stdout.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(.+)$/u.exec(line)
    if (!match) return []
    const args = match[2]!.trim().split(/\s+/u)
    const executableIndex = args.indexOf(daemonPath)
    const socketIndex = args.indexOf('--socket')
    const stateIndex = args.indexOf('--state-dir')
    const socketPath = args[socketIndex + 1]
    const stateDirectory = args[stateIndex + 1]
    if (
      executableIndex < 0 ||
      socketIndex < 0 ||
      stateIndex < 0 ||
      !socketPath?.startsWith(runtimeDirectory + '/') ||
      !stateDirectory?.startsWith(runtimeDirectory + '/')
    ) return []
    return [{
      pid: Number(match[1]),
      socketPath,
      stateDirectory
    }]
  })
}

export async function stopDaemon(daemon: DaemonProcess): Promise<void> {
  try {
    process.kill(daemon.pid, 'SIGTERM')
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error
  }
  const deadline = Date.now() + 5_000
  while (Date.now() <= deadline) {
    try {
      process.kill(daemon.pid, 0)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return
      throw error
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 20))
  }
  throw new Error(`CtxMux daemon ${daemon.pid} did not stop.`)
}

async function stopDaemonRuns(cliPath: string, daemon: DaemonProcess): Promise<void> {
  const listed = await execFileAsync(cliPath, ['--socket', daemon.socketPath, 'list'], {
    timeout: 5_000,
    maxBuffer: 4 * 1024 * 1024
  })
  const runningRunIds = listed.stdout.split('\n').flatMap((line) => {
    const [runId, state] = line.split('\t')
    return runId && state === 'running' ? [runId] : []
  })
  const stopped = await Promise.allSettled(runningRunIds.map(async (runId) => {
    await execFileAsync(cliPath, ['--socket', daemon.socketPath, 'stop', runId], {
      timeout: 10_000,
      maxBuffer: 256 * 1024
    })
  }))
  const errors = stopped.flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
  if (errors.length > 0) {
    throw new AggregateError(errors, 'Packed consumer cleanup could not stop every live CtxMux Run.')
  }
}

async function stopDaemonAndRuns(cliPath: string, daemon: DaemonProcess): Promise<void> {
  let failure: unknown = null
  try {
    await stopDaemonRuns(cliPath, daemon)
  } catch (error) {
    failure = error
  }
  try {
    await stopDaemon(daemon)
  } catch (error) {
    failure = failure
      ? new AggregateError([failure, error], 'Packed consumer Run and daemon cleanup both failed.')
      : error
  }
  if (failure) throw failure
}

// A worker may have exited before its own finally ran. Never target an unrelated owner.
export async function cleanupFixtureDaemons(daemonPath: string, runtimeDirectory: string) {
  const cli = join(dirname(daemonPath), 'ctxmux')
  const owners = await daemonProcesses(daemonPath, runtimeDirectory)
  const closed = await Promise.allSettled(owners.map(owner => stopDaemonAndRuns(cli, owner)))
  const errors = closed.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
  if (errors.length) throw new AggregateError(errors, 'Failed to close fixture owners')
}
