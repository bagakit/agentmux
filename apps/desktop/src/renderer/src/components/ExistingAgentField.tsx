import { useMemo, useState } from 'react'
import { allowsAgentDerivedExecutor, type AgentDeriveSource } from '@agentmux/core/agent-derived-actions'
import { useAppStore, type AppState } from '../store'
import { createAgentDirectorySelector, filterAgentDirectory } from '../lib/agent-directory'
import { createConversationSpeakerMetadataReader } from '../lib/conversation-sender-details'
import { deriveRuntimeRoutes, deriveSourceMatcher, matchesDeriveRuntime } from '../lib/derive-source-identity'
import { originalSessionNameMetadata } from '../lib/session-name-metadata'
import { selectedAgentSession, type ExistingAgentTarget } from '../lib/session-presentation'
import { SelectionField } from './SelectionField'
import './existing-agent-field.css'

const labels = {
  zh: {
    placeholder: '选择已有 Agent', search: '搜索名称、Host、会话 ID 或路径',
    noMatch: '没有匹配的 Agent', empty: '当前没有其他 Agent', unavailable: '暂时无法确认原目标，请重新选择',
    sourceOnly: '仅有来源记录，无法投递', missingSession: '无法确认原会话身份', unsupported: '此动作不支持 '
  },
  en: {
    placeholder: 'Choose an Agent', search: 'Search by name, Host, Session ID or path',
    noMatch: 'No matching Agents', empty: 'No other Agents available', unavailable: 'Agent unavailable. Choose another Agent.',
    sourceOnly: 'Source only. Cannot receive requests.', missingSession: 'Session identity unconfirmed', unsupported: 'Unsupported configuration · '
  }
} as const

const key = (hostId: string, sid: string) => JSON.stringify([hostId, sid])

// A closed picker follows only its own presentation. Never resolve a replacement by name or SID.
function currentLabel(target: ExistingAgentTarget) {
  let previous: unknown[] = [], label: string | undefined
  return (state: AppState) => {
    if (!matchesDeriveRuntime(state, target)) return
    const agent = selectedAgentSession(state.sessions, target)
    if (!agent) return
    const timeline = state.timelines[agent.id]
    const prompt = originalSessionNameMetadata(state.sessionNameMetadata, agent.control)?.promptTitle
    const deps = [agent, prompt, state.agentNames[agent.id], timeline, state.config?.workspaces,
      state.spaceZoneBindings, state.scratchTopicSnapshots, state.spaceObjectIcons]
    if (!previous.length || !deps.every((v, index) => previous[index] === v)) {
      const timelines = timeline?.agentSessionId === target.sessionId && (!timeline.sourceHostId || timeline.sourceHostId === target.hostId)
        ? { [agent.id]: timeline } : {}
      const identity = createConversationSpeakerMetadataReader({ ...state, timelines, workspaces: state.config?.workspaces ?? [] })(agent.id, prompt)
      label = identity?.mote?.name ?? identity?.label ?? prompt ?? agent.label
      previous = deps
    }
    return label
  }
}

export function ExistingAgentField({ sources, target, onSelect, container, busy, allowedExecutorIds, language = 'zh' }: {
  language?: keyof typeof labels
  sources: readonly AgentDeriveSource[]; target: ExistingAgentTarget | null; allowedExecutorIds?: readonly string[] | undefined
  onSelect(target: ExistingAgentTarget): void; container: HTMLElement | null | undefined; busy: boolean
}) {
  const text = labels[language]
  const [open, setOpen] = useState(false)
  const select = useMemo(() => open ? createAgentDirectorySelector() : null, [open])
  const entries = useAppStore(state => select?.(state))
  const sessions = useAppStore(state => open ? state.sessions : null)
  const readLabel = useMemo(() => !open && target ? currentLabel(target) : null, [open, target])
  const label = useAppStore(state => readLabel?.(state))
  const routes = useAppStore(state => sources.length && (open || target) ? deriveRuntimeRoutes(state) : undefined)
  const excluded = useMemo(() => deriveSourceMatcher(sources, routes), [sources, routes])
  const options = useMemo(() => {
    if (!sessions || !entries) return []
    const action = { allowedExecutorIds: allowedExecutorIds && [...allowedExecutorIds] }
    return entries.flatMap(entry => {
      const { hostId, agentSessionId, presentationSessionId, name, searchText, hostLabel, workspacePath } = entry
      const value = key(hostId, agentSessionId)
      if (excluded(hostId, agentSessionId, entry.runtimeId ?? undefined)) return []
      const target = { hostId, sessionId: agentSessionId, presentationSessionId, ...(entry.runtimeId ? { runtimeId: entry.runtimeId } : {}) }
      const agent = selectedAgentSession(sessions, target)
      // A published reference grants no input capability. Sending still requires the owner's validation.
      const reason = entry.origin === 'source' ? text.sourceOnly : !agent ? text.missingSession
        : !allowsAgentDerivedExecutor(action, agent.executorId) ? text.unsupported + agent.executorId : undefined
      const host = entry.origin === 'source' ? entry.runtimeId : hostId
      const description = [reason, hostLabel !== host && hostLabel, host, agentSessionId, workspacePath].filter(Boolean).join(' · ')
      return [{ value, target, label: name, description, disabled: !!reason, reason, name, agentSessionId, searchText }]
    })
  }, [entries, sessions, excluded, allowedExecutorIds, text])
  const value = target && key(target.hostId, target.sessionId)
  const selected = options.find(option => option.value === value && option.target.presentationSessionId === target?.presentationSessionId &&
    (target?.runtimeId === undefined || target.runtimeId === option.target.runtimeId))
  const closed = label && target && value && !excluded(target.hostId, target.sessionId) ? [{ value, label }] : []
  const warning = selected?.reason ?? (selected || closed.length ? null : text.unavailable)
  return <div className="existing-agent-field">
    <SelectionField label="Existing Agent" searchable disabled={busy} menuContainer={container ?? null} open={open} onOpenChange={setOpen}
      value={selected?.value ?? closed[0]?.value ?? null} options={open ? options : closed}
      filterOptions={query => filterAgentDirectory(options, query)}
      placeholder={text.placeholder} searchPlaceholder={text.search}
      emptyMessage={options.length ? text.noMatch : text.empty}
      onValueChange={value => {
        const option = options.find(option => option.value === value)
        if (option && !option.disabled && matchesDeriveRuntime(useAppStore.getState(), option.target)) onSelect(option.target)
      }} />
    {target ? <small role="status">{[warning, target.hostId, target.sessionId].filter(Boolean).join(' · ')}</small>
      : open && !options.length ? <small role="status">{text.empty}</small> : null}
  </div>
}
