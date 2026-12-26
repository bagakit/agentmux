import type { SpaceMountEvent, SpaceMountSessionsEvent } from '../../../shared/space-mount'

type Observation = SpaceMountEvent | SpaceMountSessionsEvent
type Lost = Extract<Observation, { type: 'error' }>

/** A confirmed stream ending grants one new opening, scoped to that reader.
 * Opening failures stay visible until an explicit refresh or recovery signal.
 * Never replay inputs, carry offsets across readers, or restart a healthy peer. */
export function observeSpaceSource<E extends Observation, T>(
  signal: AbortSignal,
  open: (publish: (event: E) => void) => Promise<{ initial: T; dispose(): void }>,
  accept: (value: T, renewed: boolean) => void,
  update: (event: Exclude<E, Lost>, isCurrent: () => boolean) => void,
  fail: (reason: unknown) => void
) {
  let dispose: (() => void) | undefined
  let generation = 0
  const connect = (renewed: boolean) => {
    const own = ++generation
    const current = () => !signal.aborted && generation === own
    const release = () => {
      generation++
      const close = dispose
      dispose = undefined
      close?.()
    }
    const reject = (error: unknown) => {
      if (!current()) return
      release()
      fail(error)
    }
    void open(event => {
      if (!current()) return
      if (event.type === 'error') {
        const { code, message } = event.error
        if (dispose && !renewed && ['CONTROL_UNAVAILABLE', 'CONTROL_TIMEOUT', 'SPACE_OBSERVATION_GAP', 'SPACE_SESSION_SOURCE_UNAVAILABLE'].includes(code)) {
          release()
          connect(true)
        } else reject(Object.assign(new Error(message), { code }))
        return
      }
      try { update(event as Exclude<E, Lost>, current) } catch (error) { reject(error) }
    }).then(reader => {
      if (!current()) { reader.dispose(); return }
      dispose = reader.dispose
      accept(reader.initial, renewed)
    }).catch(reject)
  }
  connect(false)
  signal.addEventListener('abort', () => dispose?.(), { once: true })
}
