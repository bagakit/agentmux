import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentSessionHistoryDescriptor, AgentSessionRecordDeletionReceipt } from '@agentmux/core'
import type { RuntimeEndpointWarning } from '../../../shared/contracts'
import { api } from './api'
import { presentError } from '@agentmux/client-ui/error-presentation'

/** Metadata for this mounted reader, never a Session registry or body cache. */
export function useFocusHistorySources(enabled: boolean, hostIds?: readonly string[]) {
  const hostKey = hostIds?.length ? JSON.stringify([...hostIds].sort()) : undefined
  const [sources, setSources] = useState<readonly AgentSessionHistoryDescriptor[]>([])
  const [loading, setLoading] = useState(false)
  const [warnings, setWarnings] = useState<readonly RuntimeEndpointWarning[]>([])
  const [completedReads, finishRead] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [documentVisible, setDocumentVisible] = useState(document.visibilityState !== 'hidden')
  const [revision, retry] = useState(0)
  const loaded = useRef(false)
  const wanted = useRef(0), observed = useRef(-1), generation = useRef(0)
  const active = useRef(false), reading = useRef(false)
  const readLatest = useRef<() => void>(() => {})
  // Invalidation bookkeeping only; the catalogue remains the source of lifecycle facts.
  const known = useRef(new Map<string, { active: boolean; revision: number; deleted?: AgentSessionHistoryDescriptor }>())
  const refresh = useCallback(() => { wanted.current++; retry(value => value + 1) }, [])
  const acceptDeletion = useCallback((receipt: AgentSessionRecordDeletionReceipt): void => {
    const key = JSON.stringify([receipt.hostId, receipt.agentSessionId]), current = known.current.get(key)?.deleted
    if (current?.recordDeletion && (current.recordDeletion.operationId !== receipt.deletion.operationId ||
      current.recordDeletion.phase === 'complete' && receipt.deletion.phase !== 'complete')) return
    const deleted: AgentSessionHistoryDescriptor = { hostId: receipt.hostId, agentSessionId: receipt.agentSessionId,
      state: 'deleted', retiredAt: receipt.retiredAt, recordDeletion: { ...receipt.deletion } }
    known.current.set(key, { active: false, revision: ++wanted.current, deleted })
    setSources(values => [...values.filter(value => value.hostId !== receipt.hostId || value.agentSessionId !== receipt.agentSessionId), deleted])
  }, [])
  const read = useCallback(() => {
    if (!active.current || reading.current || observed.current >= wanted.current) return
    const episode = generation.current, requested = wanted.current
    const current = () => active.current && generation.current === episode
    reading.current = true; setLoading(true)
    const publish = (values: readonly AgentSessionHistoryDescriptor[], notices: readonly RuntimeEndpointWarning[], hostId?: string) => {
      if (!current()) return
      for (const source of values) {
        const key = JSON.stringify([source.hostId, source.agentSessionId])
        if ((known.current.get(key)?.revision ?? -1) < requested && !known.current.get(key)?.deleted)
          known.current.set(key, { active: source.state === 'active', revision: requested })
      }
      const failed = new Set(notices.map(warning => warning.hostId))
      setSources(previous => {
        const observed = [...values, ...previous.filter(source =>
          (hostId !== undefined && source.hostId !== hostId) || failed.has(source.hostId))]
        // An older in-flight catalogue cannot republish a body after Core's confirmed terminal fact.
        const terminals = [...known.current.values()].flatMap(value => value.deleted ? [value.deleted] : [])
        if (!terminals.length) return observed
        return [...observed.filter(source => !terminals.some(value => value.hostId === source.hostId && value.agentSessionId === source.agentSessionId)), ...terminals]
      })
      setWarnings(previous => hostId === undefined ? notices : [...previous.filter(warning => warning.hostId !== hostId && hosts.includes(warning.hostId)), ...notices])
    }
    const hosts: (string | undefined)[] = hostKey === undefined ? [undefined] : JSON.parse(hostKey)
    const reads = hosts.map(async hostId => {
      try {
        const result = await api.sessions.historySources({ observation: true, ...(hostId === undefined ? {} : { hostId }) })
        publish(result.sources, result.warnings, hostId)
      } catch (cause) {
        if (hostId === undefined) throw cause
        publish([], [{ hostId, step: 'Reading retained History sources', code: 'HISTORY_SOURCE_UNAVAILABLE',
          message: presentError(cause), recovery: 'Retry this original History Host.' }], hostId)
      }
    })
    void Promise.all(reads).then(() => {
      if (current()) { loaded.current = true; observed.current = requested; setError(null) }
    }).catch(cause => {
      if (!current()) return
      observed.current = requested; setError(presentError(cause))
    }).finally(() => {
      reading.current = false
      if (current()) { setLoading(false); finishRead(value => value + 1) }
      // A lifecycle event during a read belongs to a later observation, never to this result.
      readLatest.current()
    })
  }, [hostKey])
  readLatest.current = read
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
      if (known.current.get(key)?.deleted || isActive && known.current.get(key)?.active) return
      refresh(); known.current.set(key, { active: isActive, revision: wanted.current })
    })
  }, [enabled, refresh, acceptDeletion])
  useEffect(() => {
    if (!enabled) return
    const update = () => setDocumentVisible(document.visibilityState !== 'hidden')
    update(); document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [enabled])
  useEffect(() => {
    active.current = enabled && documentVisible
    if (active.current) {
      wanted.current++
      read()
    }
    else setLoading(false)
    return () => { active.current = false; generation.current++ }
  }, [enabled, documentVisible, read])
  useEffect(() => { read() }, [revision, read])
  const coverageError = error ?? (warnings.length ? warnings.map(warning => `${warning.hostId}: ${warning.message}`).join(' · ') : null)
  const available = loaded.current && !loading && error === null && warnings.length === 0
  return useMemo(() => ({ sources, loading, error: coverageError, readError: error, warnings, completedReads, refresh, acceptDeletion, available }), [sources, loading, coverageError, error, warnings, completedReads, refresh, acceptDeletion, available])
}
export type FocusHistoryCatalogue = ReturnType<typeof useFocusHistorySources>
