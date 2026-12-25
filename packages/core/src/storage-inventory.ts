import { Worker } from 'node:worker_threads'
import { AgentMuxError } from './errors.js'
import { parseStorageObservation, type StorageObservation, type StorageSnapshot } from './storage-observation.js'
import type { StorageScope } from './storage-scan.js'

/** One demand-driven local observer shared by all windows and control clients. */
export class StorageInventory {
  private active: Worker | undefined
  private disposed = false
  private readonly state: StorageObservation = { scanning: false, scannedFiles: 0, latest: null, previous: null, error: null }
  constructor(private readonly scope: StorageScope) {}

  async inspectStorage(input: { refresh?: boolean }, signal?: AbortSignal): Promise<StorageObservation> {
    signal?.throwIfAborted()
    if (this.disposed) throw new AgentMuxError('Storage observer was disposed.', 'CONTROL_UNAVAILABLE')
    if (input.refresh && !this.active) this.start()
    return parseStorageObservation(this.state)
  }

  dispose(): void {
    this.disposed = true
    void this.active?.terminate()
  }

  private start() {
    const state = this.state
    state.scannedFiles = 0
    state.error = null
    const failed = 'Storage measurement failed. Retry to measure again.'
    let worker: Worker
    try {
      worker = new Worker(new URL('./storage-inventory-worker.js', import.meta.url), {
        workerData: this.scope, execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 8 }
      })
    } catch { state.error = failed; return }
    this.active = worker
    state.scanning = true
    let result: StorageSnapshot | undefined
    const deadline = setTimeout(() => { void worker.terminate() }, 10 * 60_000)
    worker.on('message', (message: number | StorageSnapshot) => {
      if (typeof message === 'number') {
        if (Number.isSafeInteger(message) && message >= state.scannedFiles) state.scannedFiles = message
        else state.error = failed
      } else result = message
    })
    worker.once('error', () => { state.error = failed })
    worker.once('exit', code => {
      clearTimeout(deadline)
      this.active = undefined
      state.scanning = false
      if (code !== 0 || !result || state.error) { state.error = failed; return }
      try {
        const latest = parseStorageObservation({ ...state, latest: result, previous: null }).latest
        if (!latest || latest.files > state.scannedFiles) { state.error = failed; return }
        state.previous = state.latest
        state.latest = latest
      } catch { state.error = failed }
    })
  }
}
