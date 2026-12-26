import { goalLanguage, goalText } from '../lib/goal-text'
import { useMemo, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { GoalVerificationTarget } from '@agentmux/demand/discussion'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { useScratchTopics } from '../hooks/useScratchTopics'
import { executorsForHost } from '../lib/executors'
import { useGoalAgentName, type useGoalDiscussionRecipient } from '../lib/goal-discussion-recipient'
import { goalDiscussionRequestKey, originalGoalDiscussionRequest, type GoalVerificationReceipt, type RequestGoalVerification } from '../lib/goal-discussion-request'
import { verificationAgent, verificationMote } from '../lib/goal-verification-target'
import { requestAgentConversationFloatingOpen } from '../lib/pmo-teams-topic-floating'
import { scratchMoteTopics } from '../lib/scratch-topic-snapshots'
import { selectedAgentSession, type ExistingAgentTarget } from '../lib/session-presentation'
import { currentCoreSpatialGraph, useAppStore } from '../store'
import { AgentExecutorPicker } from './AgentExecutorPicker'
import { ExistingAgentField } from './ExistingAgentField'
import { MoteActionChooser } from './MoteActionChooser'

type Selection =
  | { kind: 'original' }
  | { kind: 'mote'; topicId: string; target: GoalVerificationTarget | null }
  | { kind: 'new-agent'; topicId: string; location: ReturnType<typeof verificationMote>; target: GoalVerificationTarget | null }
  | { kind: 'agent'; agent: ExistingAgentTarget | null; target: GoalVerificationTarget | null }

function openVerified(receipt: GoalVerificationReceipt) {
  if (receipt.route === 'discussion' && receipt.agentSessionId && receipt.hostId)
    requestAgentConversationFloatingOpen(receipt.agentSessionId, receipt.hostId)
}

export function GoalVerificationRequest({ goalId, original, primary, busy, sending, scope, paused, onRequest, receipt, onReceipt }: {
  goalId: string; original: ReturnType<typeof useGoalDiscussionRecipient>; primary: boolean; busy: boolean
  receipt: GoalVerificationReceipt | undefined; onReceipt(receipt: GoalVerificationReceipt | null): void
  sending: boolean; scope: boolean; paused: boolean; onRequest: RequestGoalVerification
}) {
  const [selection, setSelection] = useState<Selection>({ kind: 'original' })
  const [unknown, setUnknown] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const flight = useRef(false)
  const key = goalDiscussionRequestKey(goalId, 'grounding')
  const saved = useAppStore(state => state.goalDiscussionRequests[key])
  const held = useMemo(() => {
    if (saved === undefined) return undefined
    try { return originalGoalDiscussionRequest(saved, goalId, 'grounding') }
    catch { return null }
  }, [saved, goalId])
  const confirmed = receipt?.route === 'discussion' ? receipt : undefined
  const locked = busy || held !== undefined || !!confirmed
  const workspaceHost = useAppStore(state => state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)?.hostId)
  const { topics } = useScratchTopics(SCRATCH_WORKSPACE_ID, choosing)
  const motes = useMemo(() => scratchMoteTopics(topics), [topics])
  const topicId = selection.kind === 'mote' || selection.kind === 'new-agent' ? selection.topicId : PMO_TEAMS_TOPIC_ID
  const title = motes.find(item => item.id === topicId)?.title
  const selected = selection.kind === 'original' ? undefined : selection.target
  const target = held !== undefined ? held?.verificationTarget : selected
  const agent = confirmed ?? (target?.kind === 'agent' ? target : undefined)
  const name = useGoalAgentName(agent?.agentSessionId, agent?.hostId ?? undefined)
  const ready = useAppStore(state => selection.kind !== 'agent' || !selection.agent || !!selectedAgentSession(state.sessions, selection.agent))
  const unavailable = !ready || selected === null && (selection.kind === 'mote' || selection.kind === 'agent' && !!selection.agent)
  const choose = (next: Selection) => {
    setSelection(next)
    if (receipt) onReceipt(null)
    setUnknown(false)
  }
  const chooseTopic = (id: string) => choose({ kind: 'mote', topicId: id, target: verificationMote(currentCoreSpatialGraph(), workspaceHost, id) })
  const chooseNewAgent = () => choose({ kind: 'new-agent', topicId, location: verificationMote(currentCoreSpatialGraph(), workspaceHost, topicId), target: null })
  const discussion = goalText('Goal discussion', '目标讨论')
  const label = original.kind === 'new' ? goalText('Primary Mote', '主 Mote') : original.name ?? discussion
  const location = title ?? goalText('the selected Mote', '所选 Mote')
  const pending = held !== undefined && !confirmed
  const hint = confirmed ? goalText(`Request sent to ${name ?? confirmed.agentSessionId}.`, `已向 ${name ?? confirmed.agentSessionId} 发送核验请求。`)
    : held === null ? goalText('The saved request cannot be read. The original recipient and request are kept.', '无法读取已保存的请求，原收件人和请求已保留。')
    : sending ? goalText('Waiting for the recipient to confirm delivery…', '等待收件人确认收到请求…')
    : pending ? goalText('Delivery is unconfirmed. Check the same request and continue only if it was not sent.', '尚未确认送达。先核对原请求，仅在确认未发送时继续。')
    : receipt?.route === 'rejected' ? receipt.reason === 'executor-conflict'
      ? goalText('Not sent. The original Mote uses a different Agent. Choose a recipient or use its saved configuration.', '未发送。原 Mote 使用其他 Agent，请选择收件人或使用已保存的配置。')
      : goalText('Not sent. This recipient is unavailable. Choose another Mote or Agent.', '未发送。收件人不可用，请选择其他 Mote 或 Agent。')
    : unknown ? goalText('Could not confirm the request. Check the original discussion before trying again.', '暂时无法确认请求，请先查看原讨论再重试。')
    : selection.kind === 'new-agent' && !selection.location ? goalText('Mote location unconfirmed. Open the Mote first or choose an existing Agent.', '尚未确认 Mote 的位置。请先打开该 Mote 或选择已有 Agent。')
    : selection.kind === 'agent' && !selection.agent ? goalText('Choose who should check the goal and its evidence.', '选择核验目标与证据的人。')
    : unavailable ? goalText('This location is unconfirmed. Open it or choose another recipient.', '尚未确认此位置，请先打开或另选收件人。')
    : selection.kind === 'original' ? original.description
    : selection.kind === 'mote' ? goalText(`Starts a separate check in ${location}. The original discussion stays in place.`, `在${location}中单独核验，原讨论保留。`)
    : selection.kind === 'agent' ? goalText('Sends the goal and evidence to the selected Agent.', '将目标和证据发给选定的 Agent。')
    : goalText(`Creates a new Agent in ${location} for this check.`, `在${location}中新建 Agent 进行核验。`)
  async function send(invoker: HTMLButtonElement) {
    if (flight.current || busy || held === null || confirmed) return
    flight.current = true
    if (receipt) onReceipt(null)
    setUnknown(false)
    try {
      const result = await onRequest(held ? undefined : selected ?? undefined)
      if (!result) { setUnknown(true); return }
      onReceipt(result)
      const doc = invoker.ownerDocument
      if (result.route === 'discussion' && invoker.isConnected && !invoker.closest('[hidden], [inert]') &&
          (doc.activeElement === invoker || doc.activeElement === doc.body)) openVerified(result)
    } catch { setUnknown(true) }
    finally { flight.current = false }
  }
  return <div className="goal-verification" data-goal-verification={confirmed ? 'sent' : sending ? 'sending' : pending ? 'unconfirmed' : receipt?.route ?? 'ready'}>
    <div className="goal-verification__route">
      <Button type="button" variant={primary ? 'primary' : 'secondary'} data-goal-grounding
        disabled={busy || !confirmed && (held === null || !pending && (unavailable || selected === null))}
        title={!pending && !confirmed && selection.kind === 'original' && original.name ? original.requestLabel('grounding') : undefined}
        aria-busy={sending || undefined} onClick={event => confirmed ? openVerified(confirmed) : void send(event.currentTarget)}>
        {sending ? goalText('Checking…', '正在核对…') : confirmed ? goalText('Open conversation', '打开对话') : pending ? goalText('Check and continue', '核对并继续') : scope ? goalText('Verify scope', '核验范围') : goalText('Request verification', '请求核验')}
      </Button>
      {confirmed ? <Button type="button" disabled={busy || held !== undefined} onClick={() => choose({ kind: 'original' })}>{goalText('New request', '新请求')}</Button>
        : pending && !sending ? <span className="goals-caption">{name ?? (target?.kind === 'agent' ? target.agentSessionId : target?.kind === 'new-agent' ? target.executorId : target?.kind === 'mote' ? goalText('Selected Mote', '所选 Mote') : label)}</span>
        : <MoteActionChooser motes={motes} topicId={topicId} pending={locked} onOpenChange={setChoosing} onSelect={chooseTopic}
            original={{ selected: selection.kind === 'original', label, groupLabel: goalText('Separate check in', '单独核验'),
              menuLabel: original.kind !== 'new' && !original.name ? discussion : `${discussion} · ${label}`, onSelect: () => choose({ kind: 'original' }) }}
            existingAgent={{ selected: selection.kind === 'agent', label: goalText('Existing Agent', '已有 Agent'), onSelect: () => choose({ kind: 'agent', agent: null, target: null }) }}
            newAgent={{ kind: 'new-agent', label: goalText('New Agent', '新建 Agent'), key: topicId, selected: selection.kind === 'new-agent', onSelect: chooseNewAgent }} />}
    </div>
    {!pending && !confirmed && selection.kind === 'agent' ? <ExistingAgentField language={goalLanguage()} sources={[]} container={null} busy={locked} target={selection.agent}
      onSelect={agent => choose({ kind: 'agent', agent, target: verificationAgent(currentCoreSpatialGraph(), agent) })} /> : null}
    {!pending && !confirmed && selection.kind === 'new-agent' && selection.location ? <VerificationExecutor hostId={workspaceHost} disabled={locked}
      selected={selected?.kind === 'new-agent' ? selected.executorId : null} onSelect={executorId => {
        const { location } = selection
        choose({ ...selection, target: location && executorId ? { ...location, kind: 'new-agent', executorId } : null })
      }} /> : null}
    <p className="goals-caption" role="status">{hint}{paused ? goalText(' Automatic follow-up stays paused.', '自动跟进仍处于暂停状态。') : ''}</p>
  </div>
}

function VerificationExecutor({ hostId, disabled, selected, onSelect }: {
  hostId: string | undefined; disabled: boolean; selected: string | null; onSelect(id: string): void
}) {
  const config = useAppStore(state => state.config)
  const detections = useAppStore(state => state.executorDetections)
  const inventory = useAppStore(state => hostId ? state.hostExecutorInventories[hostId] : undefined)
  const choices = config && hostId ? executorsForHost(config, hostId, detections, inventory) : []
  return <AgentExecutorPicker presentation="field" label={goalText('Verification Agent', '核验人')} appearance="compact" unsetLabel={goalText('Choose Agent configuration', '选择 Agent 配置')}
    executors={choices} selected={selected} onSelect={onSelect} disabled={disabled} />
}
