import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentSessionHistoryDescriptor, AgentSessionRecordDeletionReceipt } from '@agentmux/core'
import type { RuntimeEndpointWarning } from '../../../shared/contracts'
import { api } from './api'
import { presentError } from '@agentmux/client-ui/error-presentation'

type Scope = string | undefined
type Observation = { pending: boolean; loaded: boolean; warnings: readonly RuntimeEndpointWarning[]; error: string | null }
const originalKey = ({ hostId, agentSessionId }: AgentSessionHistoryDescriptor) => JSON.stringify([hostId, agentSessionId])
const emptyObservation: Observation = { pending: false, loaded: false, warnings: [], error: null }

function keepHistorySource(previous: AgentSessionHistoryDescriptor | undefined, next: AgentSessionHistoryDescriptor): AgentSessionHistoryDescriptor {
  if (previous?.state !== 'deleted') return next
  if (next.state !== 'deleted' || previous.recordDeletion?.operationId !== next.recordDeletion?.operationId ||
    previous.recordDeletion?.phase === 'complete' && next.recordDeletion?.phase !== 'complete') return previous
  return next
}

/** Each mounted reader retains metadata. Core alone establishes identity and deletion. */
export function useFocusHistorySources(enabled: boolean, hostIds?: readonly string[]) {
  const hostKey = hostIds?.length ? JSON.stringify([...new Set(hostIds)].sort()) : undefined
  const scopes = useMemo<Scope[]>(() => hostKey === undefined ? [undefined] : JSON.parse(hostKey), [hostKey])
  const retained = useRef(new Map<string, AgentSessionHistoryDescriptor>())
  const [sources, setSources] = useState<readonly AgentSessionHistoryDescriptor[]>([])
  const [observations, setObservations] = useState<ReadonlyMap<Scope, Observation>>(new Map())
  const [completedReads, finishRead] = useState(0)
  const [documentVisible, setDocumentVisible] = useState(document.visibilityState !== 'hidden')
  const visibleScopes = useRef<ReadonlySet<Scope>>(new Set())
  const generation = useRef(0)
  const eventRevision = useRef(0)
  const inFlight = useRef(new Map<Scope, { refresh: boolean }>())
  const known = useRef(new Map<string, { state: AgentSessionHistoryDescriptor['state']; event?: number }>())
  const observationsFor = useCallback((scope: Scope, update: (previous: Observation) => Observation) => {
    setObservations(previous => new Map(previous).set(scope, update(previous.get(scope) ?? emptyObservation)))
  }, [])

  const acceptDeletion = useCallback((receipt: AgentSessionRecordDeletionReceipt): void => {
    const deleted: AgentSessionHistoryDescriptor = { hostId: receipt.hostId, agentSessionId: receipt.agentSessionId,
      state: 'deleted', retiredAt: receipt.retiredAt, recordDeletion: { ...receipt.deletion } }
    const key = originalKey(deleted)
    known.current.set(key, { state: 'deleted' })
    const previous = retained.current.get(key)
    const next = keepHistorySource(previous, deleted)
    if (next !== previous) {
      retained.current.set(key, next)
      setSources([...retained.current.values()])
    }
  }, [])

  const observe = useCallback(function read(scope: Scope): void {
    if (!visibleScopes.current.has(scope)) return
    const previousRequest = inFlight.current.get(scope)
    if (previousRequest) { previousRequest.refresh = true; return }
    const request = { refresh: false }
    const episode = generation.current, started = eventRevision.current
    const current = () => visibleScopes.current.has(scope) && generation.current === episode
    inFlight.current.set(scope, request)
    observationsFor(scope, previous => ({ ...previous, pending: true }))
    void (async () => {
      try {
        const result = await api.sessions.historySources({ observation: true, ...(scope === undefined ? {} : { hostId: scope }) })
        if (!current()) return
        if (scope !== undefined && result.sources.some(source => source.hostId !== scope)) throw new Error('Saved Sessions returned another History Host.')
        for (const source of result.sources) {
          const key = originalKey(source)
          const previous = known.current.get(key)
          if (source.state === 'deleted' || previous?.state !== 'deleted' && (previous?.event ?? -1) < started) {
            known.current.set(key, { state: source.state })
          }
        }
        const received = new Set(result.sources.map(originalKey))
        const unavailable = new Set(result.warnings.map(warning => warning.hostId))
        const missing = new Set([...retained.current].flatMap(([key, source]) =>
          source.state !== 'deleted' && (scope === undefined || source.hostId === scope) &&
          !received.has(key) && !unavailable.has(source.hostId) ? [source.hostId] : []))
        let changed = false
        for (const source of result.sources) {
          const key = originalKey(source)
          const previous = retained.current.get(key), next = keepHistorySource(previous, source)
          if (next !== previous) { retained.current.set(key, next); changed = true }
        }
        if (changed) {
          const next = [...retained.current.values()]
          setSources(next.length === result.sources.length && next.every((source, index) => source === result.sources[index]) ? result.sources : next)
        }
        const warnings = [...result.warnings, ...[...missing].map(hostId => ({ hostId, step: 'Reading retained History sources',
          code: 'HISTORY_COVERAGE_UNCONFIRMED', message: 'Some previously confirmed Sessions were absent from this read. Their saved records are still available to check.',
          recovery: 'Retry saved Sessions on this Host.' }))]
        observationsFor(scope, () => ({ pending: false, loaded: true, warnings, error: null }))
      } catch (cause) {
        if (current()) observationsFor(scope, previous => ({ ...previous, pending: false, error: presentError(cause) }))
      } finally {
        inFlight.current.delete(scope)
        if (current()) finishRead(value => value + 1)
        if (request.refresh) read(scope)
      }
    })()
  }, [observationsFor])
  const refresh = useCallback(() => { for (const scope of visibleScopes.current) observe(scope) }, [observe])

  useEffect(() => {
    if (!enabled) return
    return api.sessions.onEvent(event => {
      if (event.type !== 'core') return
      const core = event.event
      if (core.type === 'agent-session-record-deleted') {
        acceptDeletion({ hostId: event.hostId, agentSessionId: core.agentSessionId, retiredAt: core.retiredAt,
          deletion: core.recordDeletion, persistence: 'confirmed' })
        return
      }
      if (core.type !== 'agent-session' && core.type !== 'run-removed') return
      const id = core.type === 'agent-session' ? core.session.agentSessionId : core.agentSessionId
      if (!id) return
      const key = JSON.stringify([event.hostId, id]), isActive = core.type === 'agent-session'
      const state = known.current.get(key)?.state
      if (state === 'deleted') return
      if (isActive && state === 'active') return
      const revision = ++eventRevision.current
      known.current.set(key, { state: isActive ? 'active' : 'retired', event: revision })
      observe(visibleScopes.current.has(undefined) ? undefined : event.hostId)
    })
  }, [enabled, observe, acceptDeletion])
  useEffect(() => {
    if (!enabled) return
    const update = () => setDocumentVisible(document.visibilityState !== 'hidden')
    update()
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [enabled])
  useEffect(() => {
    if (!enabled || !documentVisible) return
    visibleScopes.current = new Set(scopes)
    refresh()
    return () => { visibleScopes.current = new Set(); generation.current++ }
  }, [enabled, documentVisible, scopes, refresh])

  return useMemo(() => {
    const current = scopes.map(scope => observations.get(scope) ?? emptyObservation)
    const loading = enabled && documentVisible && current.some(value => value.pending)
    const warnings = current.flatMap(value => value.warnings)
    const readError = current.flatMap((value, index) => value.error
      ? [scopes[index] === undefined ? value.error : scopes[index] + ': ' + value.error] : []).join(' · ') || null
    const error = [...(readError ? [readError] : []), ...warnings.map(warning => warning.hostId + ': ' + warning.message)].join(' · ') || null
    return { sources, loading, error, readError, warnings, completedReads, refresh, acceptDeletion,
      available: current.every(value => value.loaded) && !loading && error === null }
  }, [sources, observations, scopes, enabled, documentVisible, completedReads, refresh, acceptDeletion])
}
export type FocusHistoryCatalogue = ReturnType<typeof useFocusHistorySources>
