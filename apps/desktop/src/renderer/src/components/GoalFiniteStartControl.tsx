import { goalText } from '../lib/goal-text'
import { demandAgentReferenceKey, mergeDemandAgentReferences } from '@agentmux/demand/relations'
import type { DemandDispatch } from '@agentmux/demand'
import { goalWorkEnded } from '@agentmux/demand/goals'
import type { GoalInspectionAccess } from '@agentmux/core/goal-agent-reference'
import type { DemandSpaceMemberReference } from '@agentmux/demand/relations'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { mintObjectId } from '@agentmux/core/object-id'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core/control'
import { Button } from '@agentmux/client-ui/components/Button'
import { clearGoalFiniteStartIntent, retainGoalFiniteStartIntent, useAppStore } from '../store'
import { api } from '../lib/api'
import type { DemandRecord } from '../lib/global-demand-board'
import { goalFiniteStartAccess, goalFiniteStartInspection, goalFiniteStartSubmission, readGoalFiniteStartIntent, type GoalFiniteStartIntent, type GoalFiniteStartInput, type GoalFiniteStartAccessSelection } from '../lib/goal-finite-start'
import { goalAgentRows, goalAgentRowReference } from '../lib/goal-agent-selection'
import { agentSessionPresentationIndex } from '../lib/session-presentation'
import { firstPromptFromTimeline } from '@agentmux/client-ui/display-name'
import { GoalAgentFace, GoalAgentPicker } from './GoalAgentPicker'
import { GoalRelationAccessFields } from './GoalRelationAccessFields'

/** An explicit one-time task. The existing Start owner retains all input and execution facts. */
type GoalFiniteStartProps = { demand: DemandRecord; primary?: boolean; embedded?: boolean; conclusion?: string | undefined; active?: boolean }
export function GoalFiniteStartControl(props: GoalFiniteStartProps) {
  return <GoalFiniteStartWorkface key={props.demand.id} {...props} />
}
function GoalFiniteStartWorkface({ demand, primary = false, embedded = false, conclusion, active = true }: GoalFiniteStartProps) {
  const ids = useMemo(() => mergeDemandAgentReferences(demand.assigneeSessionIds ?? []), [demand.assigneeSessionIds])
  const hasLegacy = ids.some(id => typeof id === 'string')
  const facts = useAppStore(useShallow(state => {
    const index = hasLegacy ? agentSessionPresentationIndex(state.sessions) : undefined
    return [state.config, state.scratchTopicSnapshots, ...ids.flatMap(id => typeof id !== 'string' ? [demandAgentReferenceKey(id)] : [id, state.agentNames[id], ...(index?.get(id) ?? []).flatMap(session => [session.id, session.label, session.providerId, session.executorId, session.workspacePath, session.hostId, session.status.state, Boolean(session.pendingInteraction), state.agentNames[session.id], firstPromptFromTimeline(state.timelines[session.id])])])]
  }))
  const rawIntent = useAppStore(s => s.goalFiniteStartIntents[demand.id])
  const savedInput = useMemo(() => readGoalFiniteStartIntent(rawIntent, demand.id), [rawIntent, demand.id])
  const selectionInput = savedInput?.phase === 'selecting-access' ? savedInput : undefined
  const intent = savedInput?.phase === 'selecting-access' ? undefined : savedInput
  const rows = useMemo(() => {
    const state = useAppStore.getState(), index = hasLegacy ? agentSessionPresentationIndex(state.sessions) : undefined
    return goalAgentRows({ ...state, sessions: [...new Set(ids.flatMap(id => typeof id === 'string' ? index?.get(id) ?? [] : []))] }, demand, ids).filter(row => ids.some(ref => demandAgentReferenceKey(ref) === demandAgentReferenceKey(goalAgentRowReference(row))))
  }, [facts, demand, ids, hasLegacy])
  const [selected, setSelected] = useState<string | null>(null), [picker, setPicker] = useState(false)
  const [busyScope, setBusyScope] = useState<string | null>(null), [message, setMessage] = useState<string | null>(null)
  const flight = useRef<{ scope: string; token: symbol } | null>(null)
  const target = rows.find(row => row.id === (selected ?? (rows.length === 1 ? rows[0]!.id : null)))
  const pending = intent ?? demand.dispatches?.find(item => item.execution === 'finite' && item.stage !== 'confirmed' && item.stage !== 'rejected')
  const originalDispatch = intent && demand.dispatches?.find(item => item.operationId === intent.operationId)
  const rejected = originalDispatch?.stage === 'rejected' ? originalDispatch : undefined
  const attempted = intent?.phase === 'may-have-dispatched' || Boolean(originalDispatch)
  const originalMember = intent ? intent.agentReference : pending && 'target' in pending ? pending.target : undefined
  const chosen = target && goalAgentRowReference(target)
  const member = originalMember ?? (!pending && typeof chosen !== 'string' ? chosen : undefined) ?? selectionInput?.agentReference
  const access = intent?.agentReference ? goalFiniteStartAccess(intent) : selectionInput && member && demandAgentReferenceKey(member) === demandAgentReferenceKey(selectionInput.agentReference) ? selectionInput.accessDraft : undefined
  const inputScope = JSON.stringify([demand.id, intent?.operationId, intent?.agentReference ? demandAgentReferenceKey(intent.agentReference) : intent?.sessionId, access])
  const scope = useRef(inputScope); scope.current = inputScope
  const busy = busyScope === inputScope
  const hasOriginalTask = Boolean(demand.dispatches?.some(item => item.execution === 'finite' && item.stage === 'confirmed'))
  const closed = goalWorkEnded(demand.status)
  async function inspect(operationId: string, originalIntent = intent, expected: unknown = rawIntent) {
    const goalId = demand.id, reference = { goalId, operationId }
    let original: DemandDispatch | null | undefined
    if (originalIntent?.agentReference && originalIntent.operationId === operationId) {
      const result = await useAppStore.getState().executeControl(goalFiniteStartInspection(goalId, operationId, goalFiniteStartAccess(originalIntent)))
      if (result.operation !== 'demand.show') throw Error(goalText('The original Goal Start observation belongs to another operation. Its input is retained.', '这条启动记录属于另一次操作，已保留原输入。'))
      if (result.demand?.id !== goalId) throw Error(goalText('This observation does not identify the original Goal. Its private input and Agent are retained.', '无法从这条记录确认原目标，已保留私有输入和原 Agent。'))
      original = result.demand?.dispatches?.find(item => item.operationId === operationId)
    } else if (demand.dispatches?.some(item => item.operationId === operationId && 'target' in item)) {
      setMessage(goalText('Choose current project or independent Coordinator access to check this original Start. Its input has not been resent.', '请选择当前项目连接或独立的协调服务连接，核对原启动请求。没有重发输入。')); return
    } else {
      original = await api.demands.inspectDispatch(reference)
      if (original && original.stage !== 'confirmed') {
        const receipt = await api.demands.reconcileDispatch(reference)
        original = receipt.demand.dispatches?.find(item => item.operationId === operationId) ?? original
      }
    }
    await useAppStore.getState().refreshDemand(goalId)
    if (originalIntent?.agentReference && original && (!('target' in original) || demandAgentReferenceKey(original.target) !== demandAgentReferenceKey(originalIntent.agentReference)))
      throw Error(goalText('This original Goal record names another Source member. The private input and Agent are retained.', '原目标记录指向另一位空间成员，已保留私有输入和原 Agent。'))
    if (original?.stage === 'confirmed') {
      await clearGoalFiniteStartIntent(goalId, operationId, expected)
      if (scope.current === inputScope) setMessage(goalText('Task delivered. Follow its original work record below.', '任务已送达，可在下方查看执行记录。'))
    } else if (original?.stage === 'requested' && scope.current === inputScope) setMessage(goalText('The original task is saved before input preparation. Choose current access and explicitly continue this same operation.', '任务已保存，尚未准备输入。请选择当前连接，再点击“继续原启动请求”。'))
    else if (original?.stage === 'rejected' && scope.current === inputScope) setMessage(goalText('The original business request was rejected. Review the rejection before explicitly preparing a current task.', '原任务请求被拒绝。请先查看拒绝原因，再准备当前任务。'))
    else if (scope.current === inputScope) setMessage(original ? goalText('Delivery is unconfirmed. Inspect this request in the original Agent’s input queue.', '尚未确认送达，请在原执行人的输入队列中核对。') : goalText('The original Start record is not yet observed. Its outcome remains unknown; keep checking the same request.', '暂未查到原启动记录，结果仍未知。请继续核对原请求。'))
  }
  async function run(action: () => Promise<void>) {
    if (flight.current?.scope === inputScope) return
    const token = Symbol(); flight.current = { scope: inputScope, token }; setBusyScope(inputScope)
    try { await action() }
    catch (error) { if (scope.current === inputScope) setMessage(error instanceof Error ? error.message : String(error)) }
    finally { if (flight.current?.token === token) { flight.current = null; setBusyScope(null) } }
  }
  useEffect(() => { setSelected(null); setMessage(null); setPicker(false) }, [demand.id])
  useEffect(() => { if (active && intent?.phase === 'may-have-dispatched') void run(() => inspect(intent.operationId)) }, [active, demand.id, intent?.operationId])
  async function start() {
    if (rawIntent !== undefined && !savedInput) { setMessage(goalText('Original Start input is retained but cannot be read. It has not been replaced or submitted again.', '原启动输入已保留，但暂时无法读取。没有替换或重发。')); return }
    if (selectionInput) {
      if (chosen && demandAgentReferenceKey(chosen) !== demandAgentReferenceKey(selectionInput.agentReference)) { setMessage(goalText('Choose connections for this selected Agent. The original connection draft is retained.', '请为所选 Agent 选择连接。原连接草稿已保留。')); return }
      if (selectionInput.accessDraft) await selectAccess(selectionInput.accessDraft)
      else setMessage(goalText('Choose the current project and Agent connections before preparing this task.', '请先选择当前项目和 Agent 的连接，再准备任务。'))
      return
    }
    if (!intent && target?.reference && typeof target.reference !== 'string') { setMessage(goalText('This Source-qualified Start needs its original current execution access. The selected relation and existing Agent are retained.', '此任务需要原执行环境的当前连接。已保留所选关系和原 Agent。')); return }
    const reference = target && goalAgentRowReference(target)
    const inputEpoch = !intent && typeof reference === 'string' && target?.session ? await api.sessions.readInputEpoch(target.session.control.hostId) ?? undefined : undefined
    const saved: GoalFiniteStartIntent | undefined = intent ?? (typeof reference === 'string' ? { goalId: demand.id, operationId: mintObjectId(), sessionId: reference, expectedUpdatedAt: demand.updatedAt, phase: 'not-attempted', ...(inputEpoch === undefined ? {} : { inputEpoch }) } : undefined)
    if (!saved) return
    if (attempted) { await inspect(saved.operationId); return }
    if (saved.agentReference && saved.expectedUpdatedAt !== demand.updatedAt) { setMessage(goalText('The Goal changed after this task selection. Review it and choose the current Goal version before submitting.', '选择任务后目标已变更。请核对并选择当前版本再提交。')); return }
    if (saved.agentReference && !goalFiniteStartAccess(saved)?.source) { setMessage(goalText('Choose current project access before submitting this task. Your selection is retained.', '请先选择当前项目连接再提交任务。已保留你的选择。')); return }
    if (saved.agentReference && saved.agentReference.source.admission.kind === 'association' && !goalFiniteStartAccess(saved)?.coordinator) { setMessage(goalText('Choose independent current Coordinator access for this original association. Project membership does not grant input access.', '请为原关联单独选择当前的协调服务连接。项目成员身份不授予输入权限。')); return }
    let persistence = await retainGoalFiniteStartIntent(saved, rawIntent)
    if (!persistence.clientStateWritten) { setMessage(goalText('The task has not been submitted. Its selection is retained; restore workface saving before submitting.', '任务尚未提交，已保留你的选择。请在工作区恢复保存后再提交。')); return }
    const dispatching = { ...saved, phase: 'may-have-dispatched' as const }
    persistence = await retainGoalFiniteStartIntent(dispatching, saved)
    if (!persistence.clientStateWritten) { await retainGoalFiniteStartIntent(saved, dispatching); setMessage(goalText('The request has not been submitted: saving its operation is unconfirmed. Restore saving before submitting.', '无法确认操作已保存，任务尚未提交。请在恢复保存后再提交。')); return }
    try {
      await useAppStore.getState().executeControl(goalFiniteStartSubmission(saved))
      await inspect(saved.operationId, dispatching, dispatching)
    } catch (error) {
      const failure = error as { controlFailure?: { disposition?: string } }
      if (failure.controlFailure?.disposition === 'not_applied' && !saved.agentReference) {
        await clearGoalFiniteStartIntent(saved.goalId, saved.operationId, dispatching)
        await useAppStore.getState().refreshDemand(saved.goalId)
      }
      // A qualified business OP may already be reserved by another Host. Only
      // its confirmed Domain rejection permits preparing a replacement task.
      throw error
    }
  }
  async function selectAccess(value: GoalInspectionAccess) {
    if (!member || rawIntent !== undefined && !savedInput) return
    try {
      let next: GoalFiniteStartInput
      if (intent?.agentReference) next = { ...intent, accessDraft: value }
      else if (pending) next = { goalId: demand.id, operationId: pending.operationId, agentReference: member, access: value,
        ...(pending.inputEpoch === undefined ? {} : { inputEpoch: pending.inputEpoch }),
        expectedUpdatedAt: 'stage' in pending && pending.stage === 'requested' ? pending.request.goalUpdatedAt : demand.updatedAt, phase: 'may-have-dispatched' }
      else { await prepareSelection(member, value, rawIntent, selectionInput?.expectedUpdatedAt ?? demand.updatedAt); return }
      const saved = await retainGoalFiniteStartIntent(next, rawIntent)
      setMessage(saved.clientStateWritten ? null : goalText('This access selection is retained in this view; saving it is unconfirmed. The original operation and Agent are retained.', '当前页面保留了所选连接，但尚未确认保存。原操作和 Agent 均保留。'))
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
  }
  async function prepareSelection(reference: DemandSpaceMemberReference, value: GoalInspectionAccess | undefined, expected: unknown, expectedUpdatedAt: number) {
    const draft: GoalFiniteStartAccessSelection = { goalId: demand.id, agentReference: reference,
      ...(value === undefined ? {} : { accessDraft: value }), expectedUpdatedAt, phase: 'selecting-access' }
    const retained = await retainGoalFiniteStartIntent(draft, expected)
    if (!retained.clientStateWritten) { setMessage(goalText('The connection draft is retained; saving it is unconfirmed. No task was prepared.', '连接草稿已保留，尚未确认保存。未准备任务。')); return }
    if (!value?.source || reference.source.admission.kind === 'association' && !value.coordinator) { setMessage(goalText('Choose the current project and Agent connections before preparing this task.', '请先选择当前项目和 Agent 的连接，再准备任务。')); return }
    let inputEpoch: string | undefined, observationIssue: string | undefined
    try {
      const qualified = await api.demands.inputEpoch({ agentReference: reference, access: value })
      if (qualified.runtimeId !== reference.execution.runtimeId) throw Object.assign(new Error(goalText('The input state reply belongs to another original Agent Runtime.', '这条输入状态来自另一运行环境。')), { code: 'RUNTIME_OWNER_MISMATCH' })
      inputEpoch = qualified.inputEpoch === null ? undefined : qualified.inputEpoch
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'RUNTIME_OWNER_MISMATCH') throw error
      observationIssue = `${goalText('The original Agent input state is unconfirmed. Its owner will decide this pinned request.', '原 Agent 的输入状态未确认。原执行环境将判断能否处理这条请求。')} ${error instanceof Error ? error.message : String(error)}`
    }
    const next: GoalFiniteStartIntent = { goalId: demand.id, agentReference: reference, access: value, expectedUpdatedAt,
      operationId: mintObjectId(), phase: 'not-attempted', ...(inputEpoch === undefined ? {} : { inputEpoch }) }
    const saved = await retainGoalFiniteStartIntent(next, draft)
    setMessage(saved.clientStateWritten ? observationIssue ?? null : goalText('The task selection is retained here; saving is unconfirmed. No input was submitted.', '本页已保留任务选择，尚未确认保存。未提交输入。'))
  }
  async function prepareCurrentTask() {
    if (!intent?.agentReference || !rejected) return
    const result = await useAppStore.getState().executeControl({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: rejected.operationId,
      operation: 'demand.show', demandId: demand.id, dispatchOperationId: rejected.operationId })
    if (result.operation !== 'demand.show' || result.demand?.id !== demand.id) throw Error(goalText('The original rejection is not confirmed. Keep this same task and inspect it.', '尚未确认原请求被拒绝，请保留并核对原任务。'))
    const original = result.demand.dispatches?.find(value => value.operationId === rejected.operationId)
    if (original?.stage !== 'rejected' || original.expectedUpdatedAt !== intent.expectedUpdatedAt || demandAgentReferenceKey(original.target) !== demandAgentReferenceKey(intent.agentReference))
      throw Error(goalText('The exact original business rejection is not confirmed. No replacement task was prepared.', '尚未确认原任务请求被拒绝，未准备替代任务。'))
    const selectedReference = target && goalAgentRowReference(target)
    if (!selectedReference || !result.demand.assigneeSessionIds?.some(value => demandAgentReferenceKey(value) === demandAgentReferenceKey(selectedReference))) {
      setPicker(true); setMessage(goalText('Choose a current assignee before preparing a new task. The original rejection is retained.', '请先选择当前执行人，再准备新任务。已保留原拒绝记录。')); return
    }
    const sameTargetAccess = demandAgentReferenceKey(selectedReference) === demandAgentReferenceKey(original.target) ? goalFiniteStartAccess(intent) : undefined
    if (typeof selectedReference !== 'string') { await prepareSelection(selectedReference, sameTargetAccess, rawIntent, result.demand.updatedAt); return }
    const inputEpoch = target?.session ? await api.sessions.readInputEpoch(target.session.control.hostId) ?? undefined : undefined
    const next: GoalFiniteStartIntent = { goalId: demand.id, operationId: mintObjectId(), expectedUpdatedAt: result.demand.updatedAt,
      phase: 'not-attempted', sessionId: selectedReference, ...(inputEpoch === undefined ? {} : { inputEpoch }) }
    const saved = await retainGoalFiniteStartIntent(next, rawIntent)
    setMessage(saved.clientStateWritten ? goalText('Current task prepared. Review it and explicitly submit; the original rejection remains in its Goal record.', '已准备好当前任务，请核对后提交。目标中保留了原拒绝记录。')
      : goalText('The current task selection is retained here; saving is unconfirmed and no input was submitted.', '本页已保留当前任务选择，尚未确认保存。未提交输入。'))
  }
  async function resumeOriginal() {
    if (!intent?.agentReference || !attempted || rejected) return
    if (useAppStore.getState().goalFiniteStartIntents[demand.id] !== rawIntent) { setMessage(goalText('The original Start input changed. Your newer private input is retained; review it before continuing.', '原启动输入已变更。已保留较新的私有输入，请核对后继续。')); return }
    if (!goalFiniteStartAccess(intent)?.source) { setMessage(goalText('Choose current project access before continuing this original Start. Independent Coordinator access remains available for Check.', '请先选择当前项目连接，再继续原启动请求。仍可通过独立的协调服务连接核对。')); return }
    if (intent.agentReference.source.admission.kind === 'association' && !goalFiniteStartAccess(intent)?.coordinator) { setMessage(goalText('Choose independent current Coordinator access for this original association. Project membership does not grant input access.', '请为原关联单独选择当前的协调服务连接。项目成员身份不授予输入权限。')); return }
    await useAppStore.getState().executeControl(goalFiniteStartSubmission(intent, undefined, true))
    await inspect(intent.operationId)
  }
  async function updateVersion() {
    if (!intent?.agentReference || attempted) return
    const saved = await retainGoalFiniteStartIntent({ ...intent, expectedUpdatedAt: demand.updatedAt }, rawIntent)
    setMessage(saved.clientStateWritten ? null : goalText('The current version is selected in this view; saving it is unconfirmed. This task has not been submitted.', '本页已选择当前版本，尚未确认保存。未提交任务。'))
  }
  async function discardUnsent() {
    if (!intent || attempted) return
    const result = await clearGoalFiniteStartIntent(demand.id, intent.operationId, rawIntent)
    setMessage(!result.cleared ? goalText('Your newer private input is retained.', '已保留较新的私有输入。') : result.save.clientStateWritten ? null : goalText('The unsent selection was removed from this view; saving its removal is unconfirmed. Its original durable input may return after restart.', '本页已移除尚未发送的选择，但尚未确认保存。重启后可能再次出现。'))
  }
  const connections = member && !(rawIntent !== undefined && !savedInput) ? <GoalRelationAccessFields purpose="input" reference={member} hosts={useAppStore.getState().config?.hosts ?? []}
    access={access} original={Boolean(pending && (!intent || attempted))} disabled={false} onChange={value => void selectAccess(value)} /> : null
  const recipients = <>{rows.length > 1 && !target ? <p className="goals-caption">{goalText('Choose who receives this task.', '选择任务接收者。')}</p> : null}<div className="goal-finite-start__recipients" role="radiogroup" aria-label={goalText('Agent for this task', '任务执行人')}>{rows.map(row => <label className="goal-collaboration__member" key={row.id} data-selected={target?.id === row.id}><input type="radio" name={`goal-task-recipient-${demand.id}`} checked={target?.id === row.id} onChange={() => setSelected(row.id)} /><GoalAgentFace row={row} /><span>{row.name}<small>{row.context}</small></span></label>)}</div></>
  const newTask = <>{recipients}{connections}
    <div className="goals-inline-actions"><button type="button" className={primary && !hasOriginalTask ? 'primary-button' : 'small-button'} disabled={busy || rows.length > 0 && !target} onClick={() => { if (!rows.length) setPicker(true); else void run(start) }}>{busy ? goalText('Submitting…', '正在提交…') : target ? goalText(`Start with ${target.name}`, `交给 ${target.name} 执行`) : rows.length ? goalText('Choose an Agent for this task', '选择任务执行人') : goalText('Choose execution Agent', '选择执行人')}</button>
      {rows.length ? <Button type="button" onClick={() => setPicker(true)}>{goalText('Manage assignees', '管理执行人')}</Button> : null}</div></>
  return <section className="goal-finite-start" data-goal-finite-start={demand.id} aria-label={goalText('One-time Goal execution', '一次性目标任务')}
    tabIndex={conclusion ? -1 : undefined} data-goal-retained-operation={conclusion ? pending?.operationId : undefined}>
    {!embedded ? <div className="goals-section-heading"><h2>{hasOriginalTask ? goalText('Task execution', '执行记录') : goalText('Execute task', '执行任务')}</h2><span className="goals-caption">{goalText('One-time task', '一次性任务')}</span></div> : null}
    {pending ? connections : null}
    {rejected ? recipients : null}
    {intent?.agentReference && !attempted && intent.expectedUpdatedAt !== demand.updatedAt ? <p className="goals-service" role="status">{goalText('The Goal changed after this task selection. Review its current content.', '选择任务后目标已变更，请核对当前内容。')}<Button type="button" disabled={busy} onClick={() => void run(updateVersion)}>{goalText('Use current Goal version for this task', '改用目标当前版本')}</Button></p> : null}
    {rawIntent !== undefined && !savedInput ? <p className="goals-service" role="status">{goalText('Original Start input is retained but cannot be read. It has not been replaced or submitted again. The Agent and its original work record are retained.', '已保留原启动输入、Agent 和执行记录。输入暂时无法读取，没有替换或重发。')}</p> : pending ? <div className="goals-inline-actions"><span className="goals-caption" data-goal-current-conclusion={conclusion ? true : undefined} data-goal-current-source={conclusion ? 'start' : undefined}>{conclusion ?? goalText('Original request retained', '已保留原请求')}</span><button className={primary ? 'primary-button' : 'small-button'} type="button" disabled={busy} onClick={() => void run(() => intent && !attempted ? start() : inspect(pending.operationId))}>{busy ? goalText('Checking…', '正在核对…') : intent && !attempted ? goalText('Submit retained task', '提交已保留的任务') : goalText('Inspect original Start', '核对原启动请求')}</button>{intent?.agentReference && rejected ? <Button type="button" disabled={busy} onClick={() => void run(prepareCurrentTask)}>{goalText('Prepare current task', '准备当前任务')}</Button> : intent?.agentReference && attempted ? <Button type="button" disabled={busy} onClick={() => void run(resumeOriginal)}>{goalText('Continue original Start', '继续原启动请求')}</Button> : intent && !attempted ? <Button type="button" disabled={busy} onClick={() => void run(discardUnsent)}>{goalText('Discard unsent selection', '放弃未发送的选择')}</Button> : null}</div>
      : closed ? null : hasOriginalTask ? <>{!embedded ? <a className="small-button" href={`#goal-work-${demand.id}`}>{goalText('View original work', '查看原执行记录')}</a> : null}<details className="goal-finite-start__another"><summary>{goalText('Start another one-time task', '再发起一次性任务')}</summary>{newTask}</details></> : newTask}
    {message ? <p className="goals-service" role="status">{message}</p> : null}
    {picker ? <GoalAgentPicker demand={demand} role="assignees" onSave={async (patch, expectedUpdatedAt, relationAccess) => { await useAppStore.getState().updateDemand(demand.id, patch, undefined, expectedUpdatedAt, relationAccess); return true }} onClose={() => setPicker(false)} /> : null}
  </section>
}
