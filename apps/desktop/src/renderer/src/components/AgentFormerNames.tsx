import { useShallow } from 'zustand/react/shallow'
import { useEffect, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { nameTargetKey, type AgentMuxDisplayLabel } from '@agentmux/core/spatial-graph'
import { api } from '../lib/api'
import type { FocusContext } from '../lib/focus-context'
import { sessionPresentationById } from '../lib/session-presentation'
import { useAppStore } from '../store'

const History = semanticIconComponent('object.history')
type Result = { names: string[] } | { retry: () => void }
type Reading = { listeners: Set<(result: Result) => void>; result?: Result }
// Share work only while the exact card or its reader is mounted. Never retain audit records here.
const readings = new Map<string, Reading>()

async function formerNames(id: string, label: Pick<AgentMuxDisplayLabel, 'operationId' | 'nameRevision' | 'value'>, current: string, reading: Reading) {
  const target = { kind: 'agent-session', id }, { operationId, nameRevision } = label
  const cursors = new Set<string>(), names = new Set<string>()
  let afterId: string | null = null
  do {
    const page = await api.spatial.nameHistory({ target, ...(afterId ? { afterId } : {}), limit: 100 })
    if (!reading.listeners.size) return []
    for (const record of page.records) {
      if (record.target.kind !== target.kind || record.target.id !== target.id || record.status !== 'applied') continue
      // Each applied edit records its predecessor, including a retained launch name.
      const before = record.before?.trim()
      if (before && before !== current) { names.delete(before); names.add(before) }
      if (record.id === operationId) {
        if (record.actual === label.value && record.ownerRevision === nameRevision) return [...names].reverse()
        throw new Error('The recorded name does not match the current revision.')
      }
    }
    afterId = page.nextCursor
    if (!afterId || cursors.has(afterId)) break
    cursors.add(afterId)
  } while (reading.listeners.size)
  throw new Error('The current Agent name change could not be confirmed in this history.')
}

function useFormerNames(context: FocusContext) {
  const { id, hostId, name } = context
  const target = nameTargetKey({ kind: 'agent-session', id })
  const label = useAppStore(useShallow(state => {
    const value = state.nameLabels[target]
    if (!value || value.nameRevision < 2 || value.target.kind !== 'agent-session' || value.target.id !== id ||
        (value.value !== null && value.value.trim() !== name)) return null
    if (sessionPresentationById(state.sessions).get(id)?.hostId !== hostId) return null
    return { operationId: value.operationId, nameRevision: value.nameRevision, value: value.value }
  }))
  const key = label && JSON.stringify([hostId, id, label.nameRevision, label.operationId, name])
  const [received, setReceived] = useState<{ key: string; result: Result }>()
  useEffect(() => {
    if (!key || !label) return
    const reading: Reading = readings.get(key) ?? { listeners: new Set() }
    const receive = (result: Result) => setReceived({ key, result })
    const publish = (result: Result) => {
      reading.result = result
      for (const listener of reading.listeners) listener(result)
    }
    let loading = false
    const load = () => {
      if (loading) return
      loading = true
      void formerNames(id, label, name, reading).then(names => publish({ names }), () => {
        loading = false
        publish({ retry: load })
      })
    }
    reading.listeners.add(receive)
    if (!readings.has(key)) { readings.set(key, reading); load() }
    else if (reading.result) receive(reading.result)
    return () => {
      reading.listeners.delete(receive)
      if (!reading.listeners.size) readings.delete(key)
    }
  }, [key, label, name, id])
  return received?.key === key ? received.result : undefined
}

export function AgentFormerNames({ context, reader = false }: { context: FocusContext; reader?: boolean }) {
  const result = useFormerNames(context)
  if (!result) return null
  if ('retry' in result) return reader ? <div className="agent-former-names">
    Name history unavailable <button type="button" onClick={result.retry}>Retry</button>
  </div> : null
  const { names } = result
  if (!names.length) return null
  if (!reader) return <span className="focus-context__former">
    <span><History size={11} aria-hidden="true" /><span>{names[0]}</span></span>
  </span>
  const latest = <><History size={12} aria-hidden="true" /><span>Previously</span><bdi>{names[0]}</bdi></>
  return names.length === 1 ? <div className="agent-former-names">{latest}</div> :
    <details className="agent-former-names">
      <summary>{latest}<span>+{names.length - 1}</span></summary>
      <ul>{names.slice(1).map(name => <li key={name}><bdi>{name}</bdi></li>)}</ul>
    </details>
}
