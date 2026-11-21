import { goalConclusion } from '@agentmux/demand/goals'
import { MobileNotice } from '../notices/MobileNotice'
import { randomClientRequestId } from '@agentmux/core/relay-hosted'
import { TextInput } from '@agentmux/client-ui/input'
import { useEffect, useMemo, useRef, useState } from 'react'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { MobileGoalEvidence } from '../goals/MobileGoalEvidence'
import { mobileGoalConclusion, mobileGoalClosedUnverified, mobileGoalOutcome } from '../goals/presentation'
import type { AgentMuxRpcGoal, ContinuousProgressLoop } from '@agentmux/core'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { getDeviceWorkface, type GoalWorkSelection, type MobileGoalOperation } from '../recovery/device-workface'
import { admitsGoalWorkTarget, assertGoalAssociation, goalWorkTarget, inspectGoal, sendGoalOperation, type MobileGoalDetail } from './goal-work'

const statusText = { active: '持续推进中', paused: '已暂停', stopped: '已停止' }
const actionText = { pause: '暂停', resume: '恢复', stop: '停止续跑', check: '检查进度' }

/** This surface reads and controls the original Host Goal. It owns no clock or execution lifecycle. */
export function MobileGoalWork({ client, agentSessionId, connected, visible }: {
  client: AgentMuxHostedClient | null; agentSessionId: string | null; connected: boolean; visible: boolean
}) {
  const owner = getDeviceWorkface()
  const [selection, setSelection] = useState<GoalWorkSelection | null>(null)
  const goalId = selection?.sessionId === agentSessionId ? selection.goalId : null
  const [goals, setGoals] = useState<{ sessionId: string; runtimeId: string; deviceHostId: string | null; rows: AgentMuxRpcGoal[] }>()
  const [detail, setDetail] = useState<{ target: GoalWorkSelection; value: MobileGoalDetail }>()
  const [minutes, setMinutes] = useState('30')
  const [notice, setNotice] = useState<string>()
  const [pending, setPending] = useState(owner.snapshot().record.goalWork?.pending ?? [])
  const [working, setWorking] = useState<object | null>(null)
  const occurrence = useMemo(() => ({}), [client, agentSessionId, selection, connected, visible])
  const current = useRef(occurrence); current.current = occurrence
  const flight = useRef<object | null>(null)
  const busy = working === occurrence
  const isCurrent = () => current.current === occurrence && connected && visible
  const actual = detail && selection && selection.sessionId === agentSessionId && admitsGoalWorkTarget(selection, detail.target) ? detail.value : null
  const saved = pending.filter(op => selection && selection.sessionId === agentSessionId
    && (admitsGoalWorkTarget(op, selection) || admitsGoalWorkTarget(selection, op)))
  const loops = actual?.goalContinuations.filter(loop => loop.agentSessionId === agentSessionId) ?? []
  let sourceConfirmed = false, listConfirmed = false
  try {
    const runtime = connected ? client?.runtimeOwnerIdentity() : null
    const hostId = owner.snapshot().record.host?.hostId ?? null
    sourceConfirmed = Boolean(runtime?.availability === 'connected' && selection?.sessionId === agentSessionId && selection.runtimeId === runtime.runtimeId && (selection.deviceHostId === null || selection.deviceHostId === hostId))
    listConfirmed = Boolean(runtime?.availability === 'connected' && goals?.runtimeId === runtime.runtimeId && goals.deviceHostId === hostId)
  } catch { /* Keep the original read projection; its service state is unconfirmed. */ }

  useEffect(() => {
    const saved = owner.snapshot().record.goalWork?.selection
    // Observation loss cannot erase the saved original selection or redirect it to a new Host.
    setSelection(saved?.sessionId === agentSessionId ? saved : null)
  }, [agentSessionId, owner])

  const read = async () => {
    if (!client?.forwardRpc || !agentSessionId || !isCurrent()) return
    const token = occurrence
    try {
      const runtime = client.runtimeOwnerIdentity()
      if (!runtime || runtime.availability !== 'connected') throw new Error('Mac 还没确认，暂时无法读取目标。')
      const deviceHostId = owner.snapshot().record.host?.hostId ?? null
      const result = await client.forwardRpc('goal.ls', { agentSessionId })
      const ids = new Set<string>()
      if (!Array.isArray(result.goals)) throw new Error('Mac 上的目标列表还没确认。')
      for (const goal of result.goals) {
        assertGoalAssociation(goal, goal.id, agentSessionId)
        if (ids.has(goal.id)) throw new Error('Mac 上的目标列表有重复项，请刷新后重试。')
        ids.add(goal.id)
      }
      if (current.current !== token) return
      if (client.runtimeOwnerIdentity()?.runtimeId !== runtime.runtimeId || (owner.snapshot().record.host?.hostId ?? null) !== deviceHostId) throw new Error('读取期间 Mac 已变化，请刷新后重试。')
      setGoals({ sessionId: agentSessionId, runtimeId: runtime.runtimeId, deviceHostId, rows: result.goals })
      if (selection && selection.sessionId === agentSessionId) {
        if (selection.runtimeId !== runtime.runtimeId || selection.deviceHostId !== null && selection.deviceHostId !== deviceHostId) throw new Error('已保存的目标属于另一台 Mac，不能在当前 Mac 上打开。')
        const value = await inspectGoal(client, selection.goalId, agentSessionId)
        if (current.current !== token) return
        if (client.runtimeOwnerIdentity()?.runtimeId !== runtime.runtimeId || (owner.snapshot().record.host?.hostId ?? null) !== deviceHostId) throw new Error('读取期间 Mac 已变化，请刷新后重试。')
        setDetail({ target: goalWorkTarget(client, owner, agentSessionId, selection.goalId), value })
      }
      setPending(owner.snapshot().record.goalWork?.pending ?? [])
      setNotice(owner.snapshot().issue ?? undefined)
    } catch (error) { if (current.current === token) setNotice(error instanceof Error ? error.message : String(error)) }
  }
  useEffect(() => { if (connected && visible) void read() }, [occurrence])

  const choose = async (id: string) => {
    if (!client || !agentSessionId || !connected) return
    try {
      const target = goalWorkTarget(client, owner, agentSessionId, id)
      setSelection(target)
      await owner.selectGoal(target); setNotice(undefined)
    } catch (error) { setNotice(error instanceof Error ? error.message : String(error)) }
  }
  const showList = async () => {
    setSelection(null)
    try { await owner.selectGoal(null) } catch (error) { setNotice(error instanceof Error ? error.message : String(error)) }
  }
  const perform = async (operation: MobileGoalOperation) => {
    if (!client || !sourceConfirmed || !selection || operation.sessionId !== agentSessionId
      || !(admitsGoalWorkTarget(operation, selection) || admitsGoalWorkTarget(selection, operation)) || !isCurrent() || flight.current === occurrence) return
    const token = occurrence
    flight.current = token; setWorking(token)
    try {
      await owner.retainGoalOperation(operation)
      setPending(owner.snapshot().record.goalWork?.pending ?? [])
      const value = await sendGoalOperation(client, owner, operation, () => current.current === token && connected && visible)
      if (current.current === token) {
        setDetail({ target: goalWorkTarget(client, owner, operation.sessionId, operation.goalId), value })
        const retained = owner.snapshot().record.goalWork?.pending ?? []
        setPending(retained)
        setNotice(retained.some(op => op.operationId === operation.operationId)
          ? '开始还没确认，持续推进保持暂停；可以检查后重试。' : owner.snapshot().issue ?? undefined)
      }
    } catch (error) {
      if (current.current === token) {
        setPending(owner.snapshot().record.goalWork?.pending ?? [])
        setNotice(`${error instanceof Error ? error.message : String(error)} 不会自动重发。`)
      }
    } finally { if (flight.current === token) flight.current = null; if (current.current === token) setWorking(null) }
  }
  const start = () => {
    if (!client || !agentSessionId || !actual?.goal || actual.goal.alignment?.confirmedAt == null || saved.length) return
    const intervalMs = Number(minutes) * 60000
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 60000) return
    try { void perform({ ...goalWorkTarget(client, owner, agentSessionId, actual.goal.id), kind: 'start',
      operationId: randomClientRequestId(), intervalMs, alignmentRevision: actual.goal.alignment.revision }) }
    catch (error) { setNotice(error instanceof Error ? error.message : String(error)) }
  }
  const action = (loop: ContinuousProgressLoop, action: 'pause' | 'resume' | 'stop' | 'check') => {
    if (!client || !agentSessionId || !goalId || saved.length || !loop.revision) return
    try { void perform({ ...goalWorkTarget(client, owner, agentSessionId, goalId), kind: 'action', loopId: loop.loopId,
      operationId: randomClientRequestId(), action, expectedRevision: loop.revision }) }
    catch (error) { setNotice(error instanceof Error ? error.message : String(error)) }
  }
  const retryStart = (loop: ContinuousProgressLoop) => {
    if (!client || !agentSessionId || !goalId || !loop.creationOperationId || loop.taskSource?.kind !== 'goal') return
    try { void perform({ ...goalWorkTarget(client, owner, agentSessionId, goalId), kind: 'start',
      operationId: loop.creationOperationId, intervalMs: loop.intervalMs, alignmentRevision: loop.taskSource.alignmentRevision }) }
    catch (error) { setNotice(error instanceof Error ? error.message : String(error)) }
  }
  const focusOriginal = async () => {
    if (!client?.forwardRpc || !agentSessionId || !goalId || !sourceConfirmed || !isCurrent()) return
    const token = occurrence
    try {
      await inspectGoal(client, goalId, agentSessionId)
      if (current.current !== token || !isCurrent()) return
      if (!selection || !admitsGoalWorkTarget(selection, goalWorkTarget(client, owner, agentSessionId, goalId))) throw new Error('Mac 已变化，不能在当前 Mac 上打开这个目标。')
      await client.forwardRpc('goal.focus', { goalId, input: 'preserve' })
    } catch (error) { if (current.current === token) setNotice(error instanceof Error ? error.message : String(error)) }
  }

  const conclusion = actual?.goal ? goalConclusion(actual.goal) : undefined
  const grounding = actual?.goal?.grounding
  const alignment = actual?.goal?.alignment
  const closingReasons = new Map(grounding?.unknownDecision?.checks.map(check => [check.criterionId, check.reason]))
  const goalResults = actual?.goal ? (<section key="results" className="mobile-goal-section"><h2><SemanticIcon name="object.goal" size={16} />成果与验收</h2>
    {grounding ? <>
      <p className="mobile-goal-summary">{grounding.summary}</p>
      <p className="mobile-goal-meta">{grounding.unknownDecision ? mobileGoalClosedUnverified : grounding.acceptedAt != null ? '已由人确认验收' : '成果已提交，等待人验收'}
        {' · '}范围 v{grounding.alignmentRevision}{alignment?.revision !== grounding.alignmentRevision ? '（与当前范围不同）' : ''}</p>
      {grounding.checks.map(item => <div className="mobile-goal-result" key={item.criterionId}>
        <strong>{(alignment?.revision === grounding.alignmentRevision ? alignment.criteria.find(criterion => criterion.id === item.criterionId)?.text : undefined) ?? item.criterionId}</strong>
        <small>{mobileGoalOutcome[item.outcome]}</small><p>{item.note}</p>
        {closingReasons.has(item.criterionId) && <p>结案原因 · {closingReasons.get(item.criterionId)}</p>}
        <MobileGoalEvidence evidence={item.evidence} client={client} />
      </div>)}
    </> : <p className="mobile-goal-meta">尚未提交验收成果。</p>}
          {conclusion?.kind === 'closed' && <p className="mobile-goal-meta">结案原因 · {conclusion.closure.reason}</p>}
          {actual.goal.activityLog?.length ? <details><summary>最近工作记录</summary>{actual.goal.activityLog.slice(-5).map((item, index) => <p key={index}>{item}</p>)}</details> : null}</section>) : null

  return <div className="mobile-goal-work">
    <div className="mobile-section-heading"><div><h1>{goalId ? actual?.goal?.title ?? '目标' : '目标与结果'}</h1>{!connected || selection && !sourceConfirmed ? <p>{!connected ? 'Mac 连接中断 · 已读内容保留' : selection && !sourceConfirmed ? '连接身份待确认 · 已读内容保留' : null}</p> : null}</div><button className="mobile-icon-button" aria-label="刷新目标状态" disabled={!connected || busy} onClick={() => { void read() }}><SemanticIcon name="action.refresh" size={18} /></button></div>
    {goalId ? <>
      <button className="mobile-text-button" onClick={showList}><SemanticIcon name="navigation.back" size={15} />全部目标</button>
      {actual?.goal ? <>
        <section className="mobile-goal-section"><div className="mobile-goal-kicker"><SemanticIcon name="object.goal" size={14} /><span>{mobileGoalConclusion(actual.goal)} · {actual.goal.alignment?.confirmedAt != null ? `范围已确认 · v${actual.goal.alignment.revision}` : '范围待确认'}</span></div>
          <p className="mobile-goal-summary">{actual.goal.alignment?.summary || actual.goal.description}</p>
          {actual.goal.alignment?.criteria.length ? <ul className="mobile-goal-criteria">{actual.goal.alignment.criteria.map(item => <li key={item.id}>{item.text}</li>)}</ul> : null}
          <button className="mobile-text-button" disabled={!sourceConfirmed} onClick={() => { void focusOriginal() }}><SemanticIcon name="action.open-external" size={14} />在 Mac 查看目标</button></section>
        {actual.goal.grounding ? goalResults : null}
        <details key="continuation" className="mobile-goal-section" open={loops.some(loop => loop.status !== 'stopped')}><summary>持续推进</summary><p className="mobile-goal-meta">Mac 在线且此对话可用时推进；关闭页面不会停止。</p>
          {loops.map(loop => <div className="mobile-goal-loop" key={loop.loopId}><strong>{statusText[loop.status]}</strong><small>每 {loop.intervalMs / 60000} 分钟检查 · v{loop.revision ?? '未确认'}</small>
            {loop.lastDecision && <p>{loop.lastDecision}</p>}
            {loop.initialDelivery?.state !== 'confirmed' && loop.status !== 'stopped' ? <p className="mobile-goal-meta">开始还没确认，持续推进保持暂停。</p> : null}
            <div className="mobile-goal-actions">{(['pause', 'resume', 'check', 'stop'] as const).filter(value => value === 'stop' ? loop.status !== 'stopped' : value === 'resume' ? loop.status === 'paused' && loop.initialDelivery?.state === 'confirmed' : loop.status === 'active').map(value => <button key={value} disabled={!sourceConfirmed || busy || saved.length > 0 || !loop.revision} onClick={() => action(loop, value)}>{actionText[value]}</button>)}
              {!saved.length && loop.status !== 'stopped' && loop.creationOperationId && loop.initialDelivery?.state !== 'confirmed' ? <button disabled={!sourceConfirmed || busy} onClick={() => retryStart(loop)}>检查并重试开始</button> : null}</div></div>)}
          {!loops.some(loop => loop.status !== 'stopped') && !saved.length ? <form className="mobile-goal-start" onSubmit={event => { event.preventDefault(); start() }}><label>检查间隔<TextInput aria-label="目标检查间隔（分钟）" type="number" min="1" value={minutes} onChange={event => setMinutes(event.target.value)} /><span>分钟</span></label><button disabled={!sourceConfirmed || busy || actual.goal.alignment?.confirmedAt == null || actual.goal.status === 'done' || actual.goal.status === 'cancelled' || !Number.isSafeInteger(Number(minutes) * 60000) || Number(minutes) < 1}>开始并持续推进</button></form> : null}
        </details>
        {!actual.goal.grounding ? goalResults : null}

      </> : <p className="mobile-spatial-notice">连接恢复后会读取这个目标。</p>}
      {saved.map(operation => <aside className="mobile-goal-pending" key={operation.operationId}><strong>{operation.kind === 'start' ? '开始' : actionText[operation.action]}操作待确认</strong><p>重试会先核对目标和版本，不会重复执行。</p><button disabled={!sourceConfirmed || busy} onClick={() => { void perform(operation) }}>检查并重试{operation.kind === 'start' ? '开始' : actionText[operation.action]}</button></aside>)}
    </> : <ul className="mobile-goal-list">{goals?.sessionId === agentSessionId ? goals.rows.map(goal => <li key={goal.id}><button aria-label={`查看目标 ${goal.title}`} disabled={!connected || !listConfirmed} onClick={() => choose(goal.id)}><SemanticIcon name="object.goal" size={18} /><span><strong>{goal.title}</strong><small>{goal.alignment?.summary || goal.description || goal.status}</small></span></button></li>) : null}
      {goals?.sessionId === agentSessionId && !goals.rows.length ? <li className="mobile-spatial-empty">此对话还没有目标，可在 Mac 上关联。</li> : null}</ul>}
    {!goalId && pending.filter(op => op.sessionId === agentSessionId).map(op => <aside className="mobile-goal-pending" key={op.operationId}><strong>目标操作待确认</strong><p>打开目标后可以核对并重试。</p><button onClick={() => {
      setSelection({ runtimeId: op.runtimeId, deviceHostId: op.deviceHostId, sessionId: op.sessionId, goalId: op.goalId })
    }}>查看待确认目标</button></aside>)}
    {notice && <MobileNotice kind="feedback" identity={[agentSessionId,notice]} className="mobile-goal-notice" role="status">{notice}</MobileNotice>}
  </div>
}
