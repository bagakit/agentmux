import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentSessionHistoryDescriptor, AgentSessionRecordDeletionReceipt } from '@agentmux/core'
import type { RuntimeEndpointWarning, SessionHistoryReference } from '../../../shared/contracts'
import { originalSessionBindingKey, withoutOriginalSessionCheck } from './original-session-binding'
import { api } from './api'
import { presentError } from '@agentmux/client-ui/error-presentation'

type Scope = string | undefined
type Observation = { pending: boolean; more?: boolean; loaded: boolean; warnings: readonly RuntimeEndpointWarning[]; error: string | null }
type Change = { reference: SessionHistoryReference; reason: 'tick' | 'binding' | 'removal' | 'lookup' }
type Failure = { reference: SessionHistoryReference; warning: RuntimeEndpointWarning }
type Request = { discovery?: 'first' | 'next'; changes: Map<string, Change>; current?: Change }
const originalKey = ({ hostId, agentSessionId }: SessionHistoryReference) => JSON.stringify([hostId, agentSessionId])
const emptyObservation: Observation = { pending: false, loaded: false, warnings: [], error: null }
const step = 'Reading retained History sources'
const missingSource = (hostId: string): RuntimeEndpointWarning => ({ hostId, step, code: 'HISTORY_COVERAGE_UNCONFIRMED',
  message: 'Some expected Sessions were absent from this read. Their saved records are still available to check.',
  recovery: 'Retry saved Sessions on this Host.' })

function keepHistorySource(previous: AgentSessionHistoryDescriptor | undefined, next: AgentSessionHistoryDescriptor): AgentSessionHistoryDescriptor {
  if (previous?.state !== 'deleted') return next
  if (next.state !== 'deleted' || previous.recordDeletion?.operationId !== next.recordDeletion?.operationId ||
    previous.recordDeletion?.phase === 'complete' && next.recordDeletion?.phase !== 'complete') return previous
  return next
}

async function readChange(reference: SessionHistoryReference, checkOriginalSession: boolean) {
  const { hostId } = reference
  try {
    const { source, issue } = await api.sessions.historySource(checkOriginalSession ? { ...reference, checkOriginalSession: true } : reference)
    if (issue) return { warning: { hostId, step, ...issue } }
    if (!source) return { warning: missingSource(hostId) }
    if (originalKey(source) !== originalKey(reference)) return { warning: { hostId, step,
      code: 'CONTROL_PROTOCOL_ERROR', message: 'Saved Sessions returned another identity.', recovery: 'Retry this original identity.' } }
    return { source }
  } catch (error) {
    return { warning: { hostId, step, code: 'HISTORY_SOURCE_UNAVAILABLE', message: presentError(error), recovery: 'Retry this original identity.' } }
  }
}

type Discovery = {
  next: readonly SessionHistoryReference[]
  unseen: Map<string, string>
  warnings: readonly RuntimeEndpointWarning[]
}

// A missing identity is meaningful only once its Host has finished paging.
// Keep keys, not old descriptors. Later exact observations resolve the same keys.
function beginDiscovery(scope: Scope, retained: Map<string, AgentSessionHistoryDescriptor>): Discovery {
  const unseen = new Map<string, string>()
  for (const [key, source] of retained) {
    if (source.state !== 'deleted' && (scope === undefined || source.hostId === scope)) unseen.set(key, source.hostId)
  }
  return { next: [], unseen, warnings: [] }
}

async function readDiscovery(scope: Scope, discovery: Discovery, checkOriginalSession: boolean) {
  const [cursor, ...remaining] = discovery.next
  const hostId = cursor?.hostId ?? scope
  const result = await api.sessions.historySources({ observation: true, page: true,
    ...(checkOriginalSession ? { checkOriginalSession: true } : {}),
    ...(hostId === undefined ? {} : { hostId }), ...(cursor ? { afterAgentSessionId: cursor.agentSessionId } : {}) })
  if (hostId !== undefined && result.sources.some(source => source.hostId !== hostId)) throw new Error('Saved Sessions returned another History Host.')
  const next = result.next ?? []
  if (next.some(item => hostId !== undefined && item.hostId !== hostId || item.agentSessionId === cursor?.agentSessionId ||
    !result.sources.some(source => originalKey(source) === originalKey(item)))) {
    throw new Error('Saved Sessions could not confirm the next page for the original Host. Retry this read.')
  }
  discovery.next = [...remaining, ...next]
  discovery.warnings = [...discovery.warnings, ...result.warnings]
  return result.sources
}

function coverageWarnings(discovery: Discovery) {
  const unresolved = new Set(discovery.unseen.values())
  for (const cursor of discovery.next) unresolved.delete(cursor.hostId)
  for (const warning of discovery.warnings) unresolved.delete(warning.hostId)
  return [...discovery.warnings, ...[...unresolved].map(missingSource)]
}

/** Each mounted reader retains metadata. Core alone establishes identity and deletion. */
export function useFocusHistorySources(enabled: boolean, hostIds?: readonly string[], complete = true, checkOriginalSession = false) {
  const hostKey = hostIds?.length ? JSON.stringify([...new Set(hostIds)].sort()) : undefined
  const scopes = useMemo<Scope[]>(() => hostKey === undefined ? [undefined] : JSON.parse(hostKey), [hostKey])
  const retained = useRef(new Map<string, AgentSessionHistoryDescriptor>())
  const [sources, setSources] = useState<readonly AgentSessionHistoryDescriptor[]>([])
  const [observations, setObservations] = useState<ReadonlyMap<Scope, Observation>>(new Map())
  const [failures, setFailures] = useState<ReadonlyMap<string, Failure>>(new Map())
  const [completedReads, finishRead] = useState(0)
  const [documentVisible, setDocumentVisible] = useState(document.visibilityState !== 'hidden')
  const visibleScopes = useRef<ReadonlySet<Scope>>(new Set())
  // A returning reader gets a fresh first page. Keep only unresolved changes
  // to already displayed identities, not a queue of every offscreen event.
  const deferred = useRef(new Map<string, Change>())
  const pages = useRef(new Map<Scope, Discovery>())
  const inFlight = useRef(new Map<Scope, Request>())
  const observationsFor = useCallback((scope: Scope, update: (previous: Observation) => Observation) => {
    setObservations(previous => new Map(previous).set(scope, update(previous.get(scope) ?? emptyObservation)))
  }, [])

  const checkGeneration = useRef(0)
  const lastBindings = useRef(new Map<string, string>())
  // Expire only the check. The saved record survives Host removal, errors and new observations.
  const expireChecks = useCallback((only?: string) => {
    let changed = false
    const expire = (key: string, source?: AgentSessionHistoryDescriptor) => {
      if (source?.originalSession === undefined) return
      retained.current.set(key, withoutOriginalSessionCheck(source))
      changed = true
    }
    if (only !== undefined) expire(only, retained.current.get(only))
    else for (const [key, source] of retained.current) expire(key, source)
    if (changed) setSources([...retained.current.values()])
  }, [])

  const merge = useCallback((incoming: readonly AgentSessionHistoryDescriptor[]) => {
    let changed = false
    for (const source of incoming) {
      const key = originalKey(source)
      deferred.current.delete(key)
      for (const discovery of pages.current.values()) discovery.unseen.delete(key)
      const live = lastBindings.current.get(key)
      const previous = retained.current.get(key)
      // The durable location can still refer to the prior binding after a live change.
      const stale = live && source.state === 'active' && source.originalSession !== undefined &&
        (!source.history || originalSessionBindingKey(source.history) !== live)
      const next = keepHistorySource(previous, stale ? { ...withoutOriginalSessionCheck(source), originalSession: 'unconfirmed' } : source)
      if (next !== previous) { retained.current.set(key, next); changed = true }
    }
    if (changed) {
      const next = [...retained.current.values()]
      setSources(next.length === incoming.length && next.every((source, index) => source === incoming[index]) ? incoming : next)
    }
    setFailures(previous => {
      if (!previous.size) return previous
      const next = new Map(previous)
      for (const source of incoming) next.delete(originalKey(source))
      return next.size === previous.size ? previous : next
    })
  }, [])

  const acceptDeletion = useCallback((receipt: AgentSessionRecordDeletionReceipt): void => {
    merge([{ hostId: receipt.hostId, agentSessionId: receipt.agentSessionId,
      state: 'deleted', retiredAt: receipt.retiredAt, recordDeletion: { ...receipt.deletion } }])
  }, [merge])

  const observe = useCallback((scope: Scope, change?: Change | 'next'): void => {
    if (!visibleScopes.current.has(scope)) {
      if (change && change !== 'next') {
        const key = originalKey(change.reference), state = retained.current.get(key)?.state
        if (state && state !== 'deleted' && (change.reason !== 'tick' || state !== 'active' || deferred.current.has(key))) deferred.current.set(key, change)
      }
      return
    }
    const previous = inFlight.current.get(scope)
    const request: Request = previous ?? { changes: new Map() }
    if (change && change !== 'next') {
      const key = originalKey(change.reference)
      const pending = request.changes.get(key) ?? (request.current && originalKey(request.current.reference) === key ? request.current : undefined)
      const state = retained.current.get(key)?.state
      if (state === 'deleted') return
      if (change.reason === 'tick' && pending?.reason === 'binding') return
      if (change.reason === 'tick' && (pending ? pending.reason === 'tick' : state === 'active')) return
      if (change.reason === 'lookup' && pending) return
      request.changes.set(key, change)
    } else if (change === 'next') {
      if (previous || !pages.current.get(scope)?.next.length) return
      request.discovery = 'next'
    } else request.discovery = 'first'
    if (previous) return
    const current = () => inFlight.current.get(scope) === request
    inFlight.current.set(scope, request)
    observationsFor(scope, value => ({ ...value, pending: true }))
    void (async () => {
      try {
        while (current() && (request.changes.size || request.discovery)) {
          const generation = checkGeneration.current
          if (request.changes.size) {
            const [key, next] = request.changes.entries().next().value!
            request.changes.delete(key)
            if (retained.current.get(key)?.state === 'deleted') continue
            request.current = next
            const result = await readChange(next.reference, checkOriginalSession)
            delete request.current
            if (!current() || retained.current.get(key)?.state === 'deleted') continue
            if (result.source?.state !== 'deleted') {
              if (request.changes.has(key)) continue
              if (generation !== checkGeneration.current) {
                request.changes.set(key, next)
                continue
              }
            }
            if (result.source) merge([result.source])
            else {
              expireChecks(key)
              setFailures(previous => new Map(previous).set(key, { reference: next.reference, warning: result.warning }))
            }
          } else {
            const discovery = request.discovery === 'next' ? pages.current.get(scope)! : beginDiscovery(scope, retained.current)
            pages.current.set(scope, discovery)
            delete request.discovery
            try {
              const incoming = await readDiscovery(scope, discovery, checkOriginalSession)
              if (!current()) return
              if (generation !== checkGeneration.current) {
                merge(incoming.filter(source => source.state === 'deleted'))
                continue
              }
              // A binding event while awaiting this page takes precedence over its old check.
              merge(request.changes.size ? incoming.filter(source => source.state === 'deleted' ||
                request.changes.get(originalKey(source))?.reason !== 'binding') : incoming)
              for (const [key, change] of deferred.current) {
                if (scope !== undefined && change.reference.hostId !== scope) continue
                deferred.current.delete(key)
                discovery.unseen.delete(key)
                if (!request.changes.has(key)) request.changes.set(key, change)
              }
              const more = discovery.next.length > 0
              const warnings = coverageWarnings(discovery)
              if (!more) pages.current.delete(scope)
              observationsFor(scope, () => ({ pending: true, loaded: true, more, warnings, error: null }))
            } catch (cause) {
              if (current() && generation === checkGeneration.current) {
                const more = discovery.next.length > 0
                if (!more) pages.current.delete(scope)
                observationsFor(scope, previous => ({ ...previous, more, error: presentError(cause) }))
              }
            }
          }
        }
      } finally {
        if (current()) {
          inFlight.current.delete(scope)
          observationsFor(scope, value => ({ ...value, pending: false }))
          finishRead(value => value + 1)
        }
      }
    })()
  }, [merge, observationsFor, checkOriginalSession, expireChecks])

  const lookup = useCallback((reference: SessionHistoryReference) => {
    if (!retained.current.has(originalKey(reference))) {
      observe(visibleScopes.current.has(undefined) ? undefined : reference.hostId, { reference, reason: 'lookup' })
    }
  }, [observe])

  const refresh = useCallback(() => {
    if (checkOriginalSession) {
      checkGeneration.current++
      expireChecks()
    }
    for (const scope of visibleScopes.current) {
      const observation = observations.get(scope)
      const retry = [...failures.values()].filter(({ reference }) => scope === undefined || reference.hostId === scope)
      if (checkOriginalSession) observe(scope)
      else if (observation?.error && observation.more) observe(scope, 'next')
      else if (!retry.length || !observation?.loaded || observation.error || observation.warnings.length) observe(scope)
      for (const { reference } of retry) observe(scope, { reference, reason: 'lookup' })
    }
  }, [observe, observations, failures, checkOriginalSession, expireChecks])

  // Even an offscreen reader with retained data must consume a confirmed deletion.
  const subscribed = enabled || observations.size > 0
  useEffect(() => {
    if (!subscribed) return
    return api.sessions.onEvent(event => {
      if (event.type !== 'core') return
      const core = event.event
      if (core.type === 'agent-session-record-deleted') {
        if (scopes.includes(undefined) || scopes.includes(event.hostId)) acceptDeletion({ hostId: event.hostId, agentSessionId: core.agentSessionId, retiredAt: core.retiredAt,
          deletion: core.recordDeletion, persistence: 'confirmed' })
        return
      }
      if (core.type !== 'agent-session' && core.type !== 'run-removed') return
      const id = core.type === 'agent-session' ? core.session.agentSessionId : core.agentSessionId
      if (!id) return
      const reference = { hostId: event.hostId, agentSessionId: id }
      const scope = visibleScopes.current.has(undefined) ? undefined : event.hostId
      if (checkOriginalSession && core.type === 'agent-session' && visibleScopes.current.has(scope)) {
        const key = originalKey(reference)
        const source = retained.current.get(key)
        if (source?.state !== 'deleted') {
          const binding = originalSessionBindingKey(core.session)
          const before = lastBindings.current.get(key) ?? (source?.history && originalSessionBindingKey(source.history))
          lastBindings.current.set(key, binding)
          if (source?.state === 'active' && before !== binding) {
            expireChecks(key)
            observe(scope, { reference, reason: 'binding' })
            return
          }
        }
      }
      observe(scope, { reference, reason: core.type === 'agent-session' ? 'tick' : 'removal' })
    })
  }, [subscribed, scopes, observe, acceptDeletion, checkOriginalSession, expireChecks])
  useEffect(() => {
    if (!enabled) return
    const update = () => setDocumentVisible(document.visibilityState !== 'hidden')
    update()
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [enabled])
  useEffect(() => {
    if (!enabled || !documentVisible) return
    expireChecks()
    visibleScopes.current = new Set(scopes)
    for (const scope of scopes) observe(scope)
    return () => {
      visibleScopes.current = new Set()
      for (const request of inFlight.current.values()) {
        if (request.current) deferred.current.set(originalKey(request.current.reference), request.current)
        for (const [key, change] of request.changes) deferred.current.set(key, change)
      }
      lastBindings.current.clear()
      inFlight.current.clear()
      pages.current.clear()
    }
  }, [enabled, documentVisible, scopes, observe, expireChecks])

  useEffect(() => {
    if (complete) for (const scope of scopes) {
      const value = observations.get(scope)
      if (value?.more && !value.error && !value.pending) observe(scope, 'next')
    }
  }, [complete, scopes, observations, observe])

  return useMemo(() => {
    const current = scopes.map(scope => observations.get(scope) ?? emptyObservation)
    const hasMore = current.some(value => value.more)
    const loading = enabled && documentVisible && current.some(value => value.pending || complete && value.more && !value.error)
    const loadMore = hasMore ? () => {
      for (const scope of scopes) if (observations.get(scope)?.more) observe(scope, 'next')
    } : undefined
    const byHost = new Map(current.flatMap(value => value.warnings).map(warning => [warning.hostId, warning]))
    for (const { warning } of failures.values()) {
      if (!byHost.has(warning.hostId) && (scopes.includes(undefined) || scopes.includes(warning.hostId))) byHost.set(warning.hostId, warning)
    }
    const warnings = [...byHost.values()]
    const readError = current.flatMap((value, index) => value.error
      ? [scopes[index] === undefined ? value.error : scopes[index] + ': ' + value.error] : []).join(' · ') || null
    const error = [...(readError ? [readError] : []), ...warnings.map(warning => warning.hostId + ': ' + warning.message)].join(' · ') || null
    return { sources, loading, ...(loadMore ? { loadMore, lookup } : {}), error, readError, warnings, completedReads, refresh, acceptDeletion,
      available: !hasMore && current.every(value => value.loaded) && !loading && error === null }
  }, [sources, observations, failures, scopes, enabled, documentVisible, completedReads, refresh, acceptDeletion, complete, observe, lookup])
}
export type FocusHistoryCatalogue = ReturnType<typeof useFocusHistorySources>
