import type { AgentModelUsage } from '@agentmux/core'
import { AGENT_OBSERVATION_TOOL_ID, OUTPUT_BUCKET_MS, OUTPUT_WINDOW_MS, outputThroughput, type MachineOutputSnapshot } from '@agentmux/core/output-throughput'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { SessionSnapshot } from '../../../shared/contracts'
import { api } from './api'
import { usageSources, readUsageSources } from './usage-sources'

type Report = { source: string; provider: string; usage: AgentModelUsage; receivedAt: number }

/** Project ages onto one clock. Host wall clocks may disagree. Never turn
 * an unattributable completed-turn total into a response in this window. */
export function fleetOutput(reports: Report[], now: number, partial: boolean) {
  const events: { at: number; outputTokens: number; source: string }[] = []
  const providers: string[] = []
  for (const { source, provider, usage, receivedAt } of reports) {
    let known = false, coversStart = false
    for (const response of usage.responses) {
      if (response.at === undefined || response.at > usage.observedAt) { partial = true; continue }
      const at = receivedAt - (usage.observedAt - response.at)
      if (at <= now - OUTPUT_WINDOW_MS) coversStart = true
      events.push({ source, at, outputTokens: response.outputTokens })
      known = true
    }
    if (known) providers.push(provider)
    if (!known || usage.truncated && !coversStart) partial = true
  }
  return outputThroughput(events, now, providers.length, providers, partial)
}

export async function agentMuxOutput(sessions: readonly SessionSnapshot[], executorId: string | undefined, signal: AbortSignal,
  cutoffs: Map<string, number>) {
  // A remote Host can be behind the display clock. Until its own observation
  // provides a conservative cutoff, retain its candidates.
  cutoffs.set('local', Date.now() - OUTPUT_WINDOW_MS)
  const { targets, unknown, shared } = usageSources(sessions, executorId ? { executorId } : {}, cutoffs)
  const reports: Report[] = []
  let partial = unknown + shared > 0
  for await (const result of readUsageSources(targets, signal)) {
    if (result.status === 'rejected') { partial = true; continue }
    const { usage, target, receivedAt } = result.value
    if (target.hostId !== 'local') cutoffs.set(target.hostId, usage.observedAt - OUTPUT_WINDOW_MS)
    reports.push({ usage, receivedAt, provider: target.providerId, source: String(reports.length) })
  }
  return fleetOutput(reports, Date.now(), partial)
}

export type FleetReading = { snapshot: MachineOutputSnapshot } | { error: string }

/** One live subscription or one bounded read at a time. Retry even after a
 * transport interruption. A late result cannot cross a scope change. */
export function observeFleet(read: ((signal: AbortSignal) => Promise<MachineOutputSnapshot>) | undefined,
  update: (value: FleetReading) => void) {
  const controller = new AbortController()
  const { signal } = controller
  let timer: ReturnType<typeof setTimeout> | undefined
  let lease: { dispose(): void } | undefined
  function retry(error?: string) {
    if (signal.aborted) return
    if (error) update({ error })
    timer = setTimeout(poll, OUTPUT_BUCKET_MS)
  }
  async function poll() {
    if (signal.aborted) return
    try {
      if (!read) {
        lease = api.toolkit.observe(AGENT_OBSERVATION_TOOL_ID, value => {
          if (!signal.aborted && value.kind === 'throughput') update({ snapshot: value.observation })
        }, reason => retry(reason || 'Observation disconnected.'))
        return
      }
      const snapshot = await read(signal)
      if (!signal.aborted) update({ snapshot })
      retry()
    } catch (cause) { retry(presentError(cause)) }
  }
  void poll()
  return () => { controller.abort(); clearTimeout(timer); lease?.dispose() }
}
