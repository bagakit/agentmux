import { createMachineOutputReader } from '@agentmux/core'
import { AGENT_OBSERVATION_TOOL_ID, OUTPUT_BUCKET_MS } from '@agentmux/core/output-throughput'
import type { ToolkitOutputSnapshot } from '@agentmux/core/toolkit'

type Listener = { send(value: ToolkitOutputSnapshot): void; end(reason?: Error): void; dispose(): void }

/** One sampling loop for all visible windows and CLI readers. The last release
 * tears down the native cursors, in-flight read, timer and cached projection. */
export class MachineOutputObservation {
  private readonly listeners = new Set<Listener>()
  private controller?: AbortController
  private latest?: ToolkitOutputSnapshot
  private timer?: ReturnType<typeof setTimeout>
  private closed = false

  constructor(private readonly read = createMachineOutputReader()) {}

  private async poll(signal: AbortSignal) {
    try {
      const observation = await this.read(signal)
      if (signal.aborted) return
      this.latest = { schema: 'agentmux.toolkit.v1', kind: 'throughput', toolId: AGENT_OBSERVATION_TOOL_ID, observation }
      for (const listener of [...this.listeners]) listener.send(this.latest)
      if (!signal.aborted) this.timer = setTimeout(() => void this.poll(signal), OUTPUT_BUCKET_MS)
    } catch (cause) {
      if (!signal.aborted) this.finish(cause instanceof Error ? cause : new Error('Machine observation failed.'))
    }
  }

  subscribe(snapshot: Listener['send'], end: Listener['end'], signal: AbortSignal) {
    signal.throwIfAborted()
    if (this.closed) throw new Error('Machine observation closed.')
    const dispose = () => {
      if (!this.listeners.delete(listener)) return
      signal.removeEventListener('abort', abort)
      if (this.listeners.size) return
      clearTimeout(this.timer)
      this.controller?.abort()
      delete this.controller
      delete this.latest
    }
    const abort = () => { dispose(); end(signal.reason) }
    const listener: Listener = { dispose, end, send: value => {
      if (!this.listeners.has(listener)) return
      try { snapshot(value) } catch { dispose(); end(new Error('Machine observation delivery failed.')) }
    } }
    this.listeners.add(listener)
    signal.addEventListener('abort', abort, { once: true })
    if (!this.controller) {
      this.controller = new AbortController()
      void this.poll(this.controller.signal)
    } else if (this.latest) {
      queueMicrotask(() => { if (this.latest) listener.send(this.latest) })
    }
    return { dispose }
  }

  inspect(signal: AbortSignal): Promise<ToolkitOutputSnapshot> {
    return new Promise((resolve, reject) => {
      const lease = this.subscribe(value => { lease.dispose(); resolve(value) },
        reason => reject(reason ?? new Error('Machine observation closed.')), signal)
    })
  }

  private finish(reason?: Error) {
    for (const listener of [...this.listeners]) { listener.dispose(); listener.end(reason) }
  }

  dispose() { this.closed = true; this.finish() }
}
