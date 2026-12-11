// Only the selected directory and home lookups are idempotent. Never put
// this retry around a mount, a registration or the shared RPC transport.
export function transientDeviceRead(code: string | undefined) {
  return code === 'CONTROL_CONNECTION_FAILED' || code === 'CONTROL_UNAVAILABLE' || code === 'MESH_LINK_UNAVAILABLE'
}

export function observeDeviceRead<T>(signal: AbortSignal, read: () => Promise<T>, accept: (value: T) => void,
  failed: (cause: unknown, code: string | undefined, retrying: boolean) => void) {
  let exhausted = false
  const run = (first: boolean) => {
    if (signal.aborted) return
    exhausted = false
    void read().then(value => {
      if (!signal.aborted) accept(value)
    }, (cause: unknown) => {
      if (signal.aborted) return
      const code = (cause as { code?: string } | null)?.code
      const retrying = first && transientDeviceRead(code)
      if (retrying) {
        const timer = setTimeout(() => run(false), 900)
        signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
      }
      exhausted = !retrying
      failed(cause, code, retrying)
    })
  }
  run(true)
  // An explicit directory refresh can retry an exhausted reader once. It
  // cannot duplicate in-flight work or start a fresh automatic retry cycle.
  return () => { if (exhausted) run(false) }
}
