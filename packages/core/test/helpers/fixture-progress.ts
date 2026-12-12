import { fork, type ChildProcess } from 'node:child_process'
import { addAbortListener } from 'node:events'
import type { TestContext } from 'vitest'

type Progress = {
  signal: AbortSignal
  completed(step: string): void
}

// The estimate is advisory. Only an entire interval without a new checkpoint cancels work.
// Never race teardown against a detached promise: the owner awaits the body and its cleanup.
export function withFixtureProgress(estimateMs: number, body: (progress: Progress) => Promise<void>) {
  return async ({ signal }: Pick<TestContext, 'signal'>) => {
    const controller = new AbortController()
    const observation = AbortSignal.any([signal, controller.signal])
    const completed = new Set<string>()
    let last = 'start'
    const warn = setTimeout(() => console.warn(`[slow fixture] ${estimateMs} ms elapsed, last completed: ${last}`), estimateMs)
    const stall = setTimeout(() => {
      controller.abort(new Error(`Incomplete verification: no progress for ${estimateMs} ms after ${last}`))
    }, estimateMs)
    try {
      observation.throwIfAborted()
      await body({
        signal: observation,
        completed(step) {
          if (observation.aborted || completed.has(step)) return
          completed.add(step)
          last = step
          stall.refresh()
        }
      })
      observation.throwIfAborted()
    } catch (error) {
      if (observation.aborted && observation.reason !== error)
        throw new AggregateError([observation.reason, error], `Verification interrupted after ${last}: ${observation.reason}`)
      throw error
    } finally {
      clearTimeout(warn)
      clearTimeout(stall)
    }
  }
}

export async function stopFixtureChild(child: ChildProcess | null) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
  child.kill('SIGTERM')
  const force = setTimeout(() => child.kill('SIGKILL'), 5_000)
  try { await closed } finally { clearTimeout(force) }
}

export function cancelChildOnAbort(child: ChildProcess, signal: AbortSignal) {
  const listener = addAbortListener(signal, () => { void stopFixtureChild(child) })
  child.once('close', () => listener[Symbol.dispose]())
}

// Only the test worker can report completed checks via IPC. Output and polling never extend a deadline.
export async function runFixtureWorker(
  file: string, options: { cwd: string; env: NodeJS.ProcessEnv; maxBuffer: number }, progress: Progress
): Promise<string> {
  progress.signal.throwIfAborted()
  const child = fork(file, { cwd: options.cwd, env: options.env, execArgv: [], silent: true })
  cancelChildOnAbort(child, progress.signal)
  child.stderr!.pipe(process.stderr)
  child.on('message', (message: unknown) => {
    if (message && typeof message === 'object' && 'completed' in message && typeof message.completed === 'string')
      progress.completed(message.completed)
  })
  let failure: Error | undefined
  const chunks: Buffer[] = []
  let bytes = 0
  child.stdout!.on('data', (chunk: Buffer) => {
    bytes += chunk.length
    if (bytes <= options.maxBuffer) chunks.push(chunk)
    else if (!failure) {
      failure = new Error(`Fixture output exceeded ${options.maxBuffer} bytes`)
      void stopFixtureChild(child)
    }
  })
  child.once('error', error => { failure = error })
  const status = await new Promise<number | null>(resolve => child.once('close', resolve))
  if (failure) throw failure
  progress.signal.throwIfAborted()
  if (status !== 0) throw new Error(`${file} exited with code=${status} signal=${child.signalCode}`)
  return Buffer.concat(chunks).toString('utf8')
}
