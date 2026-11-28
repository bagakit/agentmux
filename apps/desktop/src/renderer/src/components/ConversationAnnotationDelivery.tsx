import { formatConversationQuote } from '@agentmux/core/conversation-quote'
import { mintObjectId } from '@agentmux/core/object-id'
import { SelectionField, type SelectionOption } from './SelectionField'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { uniqueSessionPresentation } from '../lib/session-presentation'
import { workspaceAgentOrderKey } from '../lib/workspace-agent-key'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { ComposerEditFooter } from '@agentmux/client-ui/components/ComposerEditFooter'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { ConversationAnnotation } from '@agentmux/client-ui/components/ConversationMessage'
import type { AgentMuxSpaceControlRequest, AgentMuxSpaceMutationReport } from '@agentmux/core/control'
import type { OpenHttpLinkOrigin } from '../lib/open-destination'
import { annotationCreationRequest, annotationRecipientOrder, annotationRecipients, type AnnotationRecipient } from '../lib/conversation-annotation-delivery'
import { executorsForHost } from '../lib/executors'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { useAppStore } from '../store'
import { AgentExecutorPicker } from './AgentExecutorPicker'
import { ConversationMessageAvatar } from './ConversationMessageAvatar'

const ThemeActionCreateAgentIcon = semanticIconComponent('action.create-agent')
const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeActionSendIcon = semanticIconComponent('action.send')
const ThemeActionCopyIcon = semanticIconComponent('action.copy')


type NewRequest = Extract<AgentMuxSpaceControlRequest, { operation: 'agent.open' }>
type Recipient = { kind: 'agent'; id: string; subject?: string | undefined; name?: string } | { kind: 'new' }
const groups = [['project', '本项目'], ['mote', 'Mote'], ['other', '其他']] as const
function recipientFacts(state: ReturnType<typeof useAppStore.getState>) {
  return { config: state.config, sessions: state.sessions, agentNames: state.agentNames,
    timelines: state.timelines, scratchTopicSnapshots: state.scratchTopicSnapshots, spaceObjectIcons: state.spaceObjectIcons,
    executorDetections: state.executorDetections, hostExecutorInventories: state.hostExecutorInventories }
}

function RecipientAvatar({ recipient }: { recipient: AnnotationRecipient }) {
  return <ConversationMessageAvatar speaker={{ role: 'agent', id: recipient.id }} name={recipient.name}
    providerId={recipient.metadata?.providerId} project={recipient.metadata?.project} mote={recipient.metadata?.mote} size={22} />
}

/** Mounted only by the explicit editor. Queue and creation owners retain delivery facts. */
export function ConversationAnnotationDelivery({ sessionId, origin, annotation, onAccepted, onError, onPendingChange, active = true, renderFooter }: {
  sessionId: string
  origin: OpenHttpLinkOrigin
  annotation: ConversationAnnotation
  onAccepted(status: string): void
  onError(message: string): void
  onPendingChange?: ((pending: boolean) => void) | undefined
  active?: boolean | undefined
  renderFooter?: (send: ReactNode) => ReactNode
}) {
  const retainedFacts = useRef<ReturnType<typeof recipientFacts> | null>(null)
  const activeRef = useRef(active); activeRef.current = active
  const facts = useAppStore(useShallow(state => {
    if (active || retainedFacts.current === null) retainedFacts.current = recipientFacts(state)
    return retainedFacts.current
  }))
  const [recipient, setRecipient] = useState<Recipient>(() => {
    const current = uniqueSessionPresentation(facts.sessions, sessionId)
    return { kind: 'agent', id: sessionId, subject: current?.kind === 'agent' ? workspaceAgentOrderKey(current) : undefined }
  })
  const [executor, setExecutor] = useState<string | null>(null)
  const [request, setRequest] = useState<NewRequest | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const document = useWorkbenchDocument()
  const [menu, setMenu] = useState<ReturnType<typeof annotationRecipients> | null>(null)
  const selectedId = recipient.kind === 'agent' ? recipient.id : sessionId
  const selected = useMemo(() => annotationRecipients(facts, sessionId, { only: selectedId }), [facts, sessionId, selectedId])
  const { workspace, sourceSessionId } = selected
  const recipientOpen = menu !== null
  const recipients = menu?.recipients ?? selected.recipients
  const selectedSubject = recipients.find(item => item.id === selectedId)?.subject
  const value = recipient.kind === 'new' ? 'new-agent'
    : recipient.subject !== undefined && selectedSubject !== recipient.subject ? 'original-agent:' + recipient.id
    : 'agent:' + recipient.id
  function setRecipientOpen(open: boolean) {
    if (!open || !activeRef.current) { setMenu(null); return }
    const state = useAppStore.getState()
    const saved = origin.workspaceId ? state.workspaceAgentOrder[origin.workspaceId] ?? [] : []
    const order = annotationRecipientOrder(document, origin.workspaceId, saved)
    setMenu(annotationRecipients(state, sessionId, { order }))
  }
  useEffect(() => { if (!active) setMenu(null) }, [active])
  const flight = useRef(false), accepted = useRef(false), mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const options = useMemo(() => {
    const labels = new Set<string>(), repeated = new Set<string>()
    for (const item of recipients) { if (labels.has(item.name)) repeated.add(item.name); labels.add(item.name) }
    const result: SelectionOption[] = []
    for (const [id, label] of groups) {
      const group = { id, label }
      for (const item of recipients) {
        if (item.group !== id) continue
        const context = item.current ? '当前 Agent' : item.metadata?.mote?.name ?? item.metadata?.project?.name
        result.push({ value: 'agent:' + item.id, label: item.name, group,
          description: repeated.has(item.name) && context ? context + ' · ' + item.id : context ?? item.id,
          icon: <span title={item.id}><RecipientAvatar recipient={item} /></span> })
      }
      if (id === 'project') result.push({ value: 'new-agent', label: '新建 Agent', group, disabled: !workspace,
        description: workspace?.name ?? '原执行项目未确认', icon: <ThemeActionCreateAgentIcon size={16} /> })
    }
    return result
  }, [recipients, workspace])
  const choices = executorsForHost(facts.config, workspace?.hostId, facts.executorDetections,
    workspace ? facts.hostExecutorInventories[workspace.hostId] : undefined)
  const locked = busy || request !== null

  function retainUnknown(report: AgentMuxSpaceMutationReport | null) {
    const detail = report?.issues.map(item => item.message).join(' ')
    onError(`新 Agent 的创建或首条批注尚未确认。原请求已保留；请检查同一请求，不会再次创建或发送。${detail ? ` ${detail}` : ''}`)
  }
  function acceptCreation(report: AgentMuxSpaceMutationReport) {
    if (report.requestId !== request?.requestId && request) { retainUnknown(null); return }
    if (!report.agent || report.agent.initialPrompt !== 'confirmed' || report.agent.creationPersistence === 'unconfirmed' || report.agent.creationFailure) { retainUnknown(report); return }
    accepted.current = true
    onPendingChange?.(false)
    onAccepted(report.outcome === 'opened' ? '已创建 Agent 并提交批注' : '批注已提交给新 Agent；显示状态待确认')
  }
  async function send() {
    if (!activeRef.current || flight.current || accepted.current || !annotation.note.trim()) return
    if (request) { await inspect(); return }
    if (recipient.kind === 'agent') {
      const current = uniqueSessionPresentation(useAppStore.getState().sessions, recipient.id)
      if (current === null || (recipient.subject !== undefined && (current?.kind !== 'agent' || workspaceAgentOrderKey(current) !== recipient.subject))) {
        onError('所选 Agent 的原身份尚未确认；批注已保留，请重新打开名单核对接收者。')
        return
      }
      flight.current = true
      try {
        const admitted = useAppStore.getState().send(recipient.id, formatConversationQuote({ ...annotation, sourceSessionId }), undefined, 'manual', undefined, { sourceChannel: 'message-tool' })
        if (!admitted) { onError('批注未进入发送队列，原文和批注已保留。'); return }
        accepted.current = true
        onAccepted('已加入发送队列')
      } catch (error) { onError(error instanceof Error ? error.message : String(error)) }
      finally { flight.current = false }
      return
    }
    if (!executor || !choices.some(item => item.id === executor)) { onError('请先选择这个项目执行设备上的 Agent 配置。'); return }
    let creation: NewRequest
    try { creation = annotationCreationRequest(sessionId, origin, executor, annotation, `annotation:${mintObjectId()}`) }
    catch (error) { onError(error instanceof Error ? error.message : String(error)); return }
    flight.current = true; setBusy(true); setRequest(creation); onPendingChange?.(true)
    try {
      const result = await useAppStore.getState().executeControl(creation)
      if (!mounted.current) return
      if (result.operation === 'agent.open') {
        // The returned report is bound to the exact original request, including first-prompt receipt.
        if (result.requestId !== creation.requestId) retainUnknown(null)
        else acceptCreation(result)
      } else retainUnknown(null)
    } catch (error) { if (mounted.current) onError(`创建结果未确认，原请求已保留：${error instanceof Error ? error.message : String(error)}`) }
    finally { flight.current = false; if (mounted.current) setBusy(false) }
  }
  async function inspect() {
    if (!activeRef.current || !request || flight.current || accepted.current) return
    flight.current = true; setBusy(true)
    try {
      const result = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: `inspect:${mintObjectId()}`,
        operation: 'space.inspect', target: { requestId: request.requestId } })
      if (!mounted.current) return
      if (result.operation === 'space.inspect' && result.request?.requestId === request.requestId && result.request.report) acceptCreation(result.request.report)
      else retainUnknown(null)
    } catch (error) { if (mounted.current) onError(`原请求检查失败；批注仍保留：${error instanceof Error ? error.message : String(error)}`) }
    finally { flight.current = false; if (mounted.current) setBusy(false) }
  }
  const submit = <Button variant="primary" aria-label={request ? '检查原批注请求' : '发送批注'} aria-busy={busy || undefined}
    disabled={!active || busy || !annotation.note.trim() || (recipient.kind === 'new' && !request && !executor)} onClick={() => void send()}>
    {busy ? <ThemeStatusLoadingIcon animation="spin" size={14} aria-hidden="true" /> : <ThemeActionSendIcon size={14} aria-hidden="true" />}{request ? '检查原请求' : '发送'}
  </Button>
  return <div className="conversation-annotation-delivery">
    <SelectionField label="选择批注接收者" appearance="identity" options={options}
      value={value}
      disabled={locked || !active} open={active && recipientOpen} onOpenChange={setRecipientOpen}
      searchable={options.length > 8} searchPlaceholder="查找接收者" emptyMessage="没有匹配的接收者"
      missingOptionLabel={recipient.kind === 'agent' ? recipient.name ?? recipient.id : undefined}
      onValueChange={choice => {
        if (locked || !activeRef.current) return
        if (choice === 'new-agent') {
          setRecipient({ kind: 'new' })
          if (workspace) void useAppStore.getState().detectExecutors(workspace.hostId)
          return
        }
        const row = menu?.recipients.find(item => 'agent:' + item.id === choice)
        if (row) setRecipient({ kind: 'agent', id: row.id, name: row.name, subject: row.subject })
      }} />
    {recipient.kind === 'new' && active ? <AgentExecutorPicker presentation="field" label="新 Agent 配置" unsetLabel="选择 Agent 配置" executors={choices}
      selected={executor} onSelect={value => { if (activeRef.current) setExecutor(value || null) }} disabled={locked || !active} /> : null}
    {request ? <div className="conversation-annotation-delivery__request" role="status"><span>创建待确认</span><code title={request.requestId}>{request.requestId}</code>
      <IconButton aria-label="复制批注请求 ID" title={copied ? '已复制' : '复制请求 ID'} onClick={() => {
        void copyTextToClipboard(request.requestId, error => onError(`复制失败：${error instanceof Error ? error.message : String(error)}`)).then(success => { if (mounted.current) setCopied(success) })
      }}><ThemeActionCopyIcon size={12} aria-hidden="true" /></IconButton>
    </div> : null}
    {renderFooter ? renderFooter(submit) : <ComposerEditFooter>{submit}</ComposerEditFooter>}
  </div>
}
