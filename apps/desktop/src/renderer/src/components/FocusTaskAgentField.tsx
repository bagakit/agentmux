import { useMemo, useState } from 'react'
import type { AgentMuxFocusContextReference } from '@agentmux/core/focus-control'
import { useAppStore } from '../store'
import { focusContextIdentityKey } from '../lib/focus-context-identity'
import { originalSessionNameMetadata } from '../lib/session-name-metadata'
import { uniqueSessionPresentation } from '../lib/session-presentation'
import { agentDisplayName } from '../lib/workbench-tabs'
import type { TaskAgentTarget } from '../lib/mote-task-handoff'
import { SelectionField } from './SelectionField'

/** Mounted only while choosing an existing recipient. No history or remote directory reads. */
export function FocusTaskAgentField({ sources, target, onSelect, container, busy }: {
  sources: readonly AgentMuxFocusContextReference[]; target: TaskAgentTarget | null
  onSelect(target: TaskAgentTarget): void; container: HTMLElement | null | undefined; busy: boolean
}) {
  const [open, setOpen] = useState(false)
  const sessions = useAppStore(state => open ? state.sessions : null)
  const current = useAppStore(state => target ? uniqueSessionPresentation(state.sessions, target.presentationSessionId) : null)
  const names = useAppStore(state => state.agentNames)
  const metadata = useAppStore(state => state.sessionNameMetadata)
  const options = useMemo(() => {
    const seen = new Set<string>()
    if (sessions) for (const source of sources) {
      const original = uniqueSessionPresentation(sessions, source.contextId)
      if (original?.kind === 'agent' && original.control.hostId === source.hostId) {
        seen.add(focusContextIdentityKey(source.hostId, original.control.agentSessionId))
      }
    }
    const candidates = sessions ?? (current ? [current] : [])
    return candidates.flatMap(session => {
      if (session.kind !== 'agent' || sessions && uniqueSessionPresentation(sessions, session.id) !== session) return []
      const { hostId, agentSessionId } = session.control
      const key = focusContextIdentityKey(hostId, agentSessionId)
      if (seen.has(key) || session.hostId !== hostId) return []
      seen.add(key)
      const label = agentDisplayName({ userName: names[session.id], promptTitle: originalSessionNameMetadata(metadata, session.control)?.promptTitle,
        fallbackLabel: session.label, providerLabel: session.providerId })
      const target = { hostId, sessionId: agentSessionId, presentationSessionId: session.id }
      return [{ value: key, target, label, description: [hostId, agentSessionId, session.workspacePath].join(' · ') }]
    })
  }, [sessions, names, metadata, sources, current])
  const selected = target && options.find(option => option.target.hostId === target.hostId && option.target.sessionId === target.sessionId &&
    option.target.presentationSessionId === target.presentationSessionId)
  return <div className="focus-task-agent">
    <SelectionField label="Existing Agent" searchable disabled={busy} menuContainer={container ?? null} open={open} onOpenChange={setOpen}
      value={selected?.value ?? null} options={options} placeholder="选择已有 Agent" searchPlaceholder="搜索名称、Host、会话 ID 或路径"
      emptyMessage={options.length ? '没有匹配的 Agent' : '当前没有其他 Agent'}
      onValueChange={key => {
        const option = options.find(option => option.value === key)
        if (option) onSelect(option.target)
      }} />
    {target ? <small role="status">{selected ? '' : '暂时无法确认原目标，请重新选择。'}{target.hostId} · {target.sessionId}</small>
      : open && !options.length ? <small role="status">当前没有其他 Agent</small> : null}
  </div>
}
