import { initialSourceRetryMs, maximumSourceRetryMs, sourceOpeningMs, sourceReadCode, transientSourceRead } from './source-read-policy'
import type { SpaceMountEvent, SpaceMountSessionsEvent } from '../../../shared/space-mount'
import type { MountedReadChannel } from '../../../shared/desktop-focus-observation'

type Observation = SpaceMountEvent | SpaceMountSessionsEvent
type Lost = Extract<Observation, { type: 'error' }>
const lostStream = new Set(['CONTROL_UNAVAILABLE', 'CONTROL_TIMEOUT', 'SPACE_OBSERVATION_GAP', 'SPACE_SESSION_SOURCE_UNAVAILABLE'])

/** One read channel. Only its current attempt may deliver facts. A Mesh locator
 * has no configured Host event stream, so transient openings recover in place. */
export function observeSpaceSource<E extends Observation, T>(
  signal: AbortSignal,
  open: (publish: (event: E) => void, attempt: AbortSignal) => Promise<{ initial: T; dispose(): void }>,
  accept: (value: T, renewed: boolean) => void,
  update: (event: Exclude<E, Lost>, isCurrent: () => boolean) => void,
  fail: (reason: unknown, code: string) => void,
  mesh = false
) {
  let attempt: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let retryMs = initialSourceRetryMs, observedAt = 0, readyDuringOpening = false
  const status: MountedReadChannel = { phase: 'opening', attempts: 0 }
  const release = () => {
    clearTimeout(timer)
    attempt?.abort()
    attempt = undefined
  }
  function connect(renewed = false) {
    if (signal.aborted) return
    release()
    const controller = attempt = new AbortController()
    const current = () => !controller.signal.aborted && !signal.aborted
    readyDuringOpening = false
    status.phase = 'opening'
    status.attempts++
    function reject(reason: unknown) {
      if (!current()) return
      const code = sourceReadCode(reason)
      const opening = status.phase === 'opening'
      release()
      status.lastFailure = { code, stage: opening ? 'opening' : 'stream' }
      status.phase = code === 'CONTROL_PERMISSION_DENIED' ? 'denied' : 'failed'
      fail(reason, code)
      if (signal.aborted || status.phase === 'denied' || attempt) return
      if (opening && readyDuringOpening) { connect(); return }
      if (!mesh || !transientSourceRead(code)) return
      // No traffic once observed, hidden or denied. Keep a slow recovery path
      // for a device published after the initial startup burst.
      status.phase = 'retrying'
      timer = setTimeout(connect, retryMs)
      retryMs = Math.min(maximumSourceRetryMs, retryMs * 2)
    }
    // The transport header can precede completion of the initial transfer.
    // Bound this opening only, never the lifetime of a subscribed reader.
    if (mesh) timer = setTimeout(() => reject(Object.assign(
      Error('The original Space has not returned its initial observation. Retrying this read.'), { code: 'CONTROL_TIMEOUT' }
    )), sourceOpeningMs)
    void open(event => {
      if (!current()) return
      if (event.type === 'error') {
        const { code, message } = event.error
        if (status.phase === 'observed' && Date.now() - observedAt >= maximumSourceRetryMs) retryMs = initialSourceRetryMs
        if (status.phase === 'observed' && !renewed && lostStream.has(code)) connect(true)
        else reject(Object.assign(new Error(message), { code }))
        return
      }
      try { update(event as Exclude<E, Lost>, current) } catch (error) { reject(error) }
    }, controller.signal).then(reader => {
      if (!current()) { reader.dispose(); return }
      controller.signal.addEventListener('abort', () => reader.dispose(), { once: true })
      clearTimeout(timer)
      accept(reader.initial, renewed)
      if (current()) { status.phase = 'observed'; observedAt = Date.now() }
    }).catch(reject)
  }
  signal.addEventListener('abort', release, { once: true })
  connect()
  return {
    status,
    refresh() { retryMs = initialSourceRetryMs; connect() },
    ready() {
      if (status.phase === 'opening') readyDuringOpening = true
      if (status.phase === 'failed' || status.phase === 'retrying') connect()
    }
  }
}
