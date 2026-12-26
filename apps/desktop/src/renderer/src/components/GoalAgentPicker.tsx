import { goalText } from '../lib/goal-text'
import type { GoalRelationAccess } from '@agentmux/core/control'
import { Button } from '@agentmux/client-ui/components/Button'
import { GoalRelationAccessFields } from './GoalRelationAccessFields'
import { demandAgentReferenceKey, mergeDemandAgentReferences, type DemandSpaceMemberReference } from '@agentmux/demand/relations'
import { mintObjectId } from '@agentmux/core/object-id'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { SearchInput } from '@agentmux/client-ui/input'
import { MoteIcon } from '@agentmux/client-ui/components/MoteIcon'
import { SegmentedControl } from '@agentmux/client-ui/components/SegmentedControl'
import { AGENTMUX_CONTROL_SCHEMA_VERSION, type AgentMuxSpaceMutationReport } from '@agentmux/core/control'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { clearGoalAgentCreationDraft, clearGoalAgentSelectionDraft, retainGoalAgentCreationDraft, retainGoalAgentSelectionDraft, useAppStore } from '../store'
import type { LauncherSourceExecution } from '../lib/launcher-source'
import type { DemandRecord } from '../lib/global-demand-board'
import { addedGoalSourceReferences, goalAgentRows, goalAgentRowReference, goalAgentSelectionKey, goalCreationDraftKey, readGoalAgentCreationDraft, readGoalAgentSelectionDraft, type GoalAgentCreationDraft, type GoalAgentSelectionDraft, type GoalAgentRole, type GoalAgentRow } from '../lib/goal-agent-selection'
import { moteDefaultExecutor } from '../lib/mote-quick-preferences'
import { scratchTopicKind, scratchTopicsForWorkspace } from '../lib/scratch-topic-snapshots'
import { scratchTopicIdentityPath } from '@agentmux/host/mote-model'
import { directoryIdentity, homeZoneId } from '../../../shared/space-addresses'
import { AgentAvatar } from './AgentAvatar'
import { GoalSourceCreation } from './GoalSourceCreation'
import type { GoalSourceCreationDraft } from '../lib/goal-source-creation-draft'
import { AgentWorkModeBadge } from './AgentWorkModeBadge'
import { SelectionField } from './SelectionField'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { useWorkbenchDocument } from '../lib/workbench-document'

const ThemeActionCloseIcon = semanticIconComponent('action.close')
const ThemeActionCreateAgentIcon = semanticIconComponent('action.create-agent')


export type GoalRelationSave = (patch: Parameters<ReturnType<typeof useAppStore.getState>['updateDemand']>[1], expectedUpdatedAt: number, relationAccess?: GoalRelationAccess[]) => Promise<boolean>
const labels = {
  get assignees() { return goalText('Assignees', '执行人') },
  get related() { return goalText('Related sessions', '相关会话') },
  get supervisor() { return goalText('Supervisor', '负责人') }
}
const agentSources = () => [
  { value: 'existing', label: goalText('Existing Agents', '现有 Agent') },
  { value: 'mote', label: goalText('Mote · new Session', 'Mote · 新会话') },
  { value: 'agent', label: goalText('New Agent', '新建 Agent') }
] as const
export function GoalAgentFace({ row }: { row: GoalAgentRow }) {
  const avatar = useAppStore(state => row.session?.executorId ? state.config?.executors[row.session.executorId]?.avatar ?? state.config?.appearance.agentAvatars?.[row.session.executorId] : undefined)
  return <span inert aria-hidden="true" className="goal-agent-face"><AgentAvatar size={22} label={row.name} providerId={row.session?.providerId} state={row.session?.status.state} executorId={row.session?.executorId} appearance={avatar} visible={false} /></span>
}

/** One editor for explicit business relationships; creation uses the original spatial/Core owner. */
export function GoalAgentPicker({ demand, role, followUp, onSave, onClose }: { demand: DemandRecord; role: GoalAgentRole; followUp?: 'inspect' | 'advance' | undefined; onSave: GoalRelationSave; onClose(): void }) {
  const raw = useAppStore(state => state.goalAgentSelectionDrafts[goalCreationDraftKey(demand.id, role)])
  const saved = useMemo(() => readGoalAgentSelectionDraft(raw, demand.id, role), [raw, demand.id, role])
  if (raw !== undefined && !saved) return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}><DocumentOverlayPortal component={Dialog.Portal}><Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" /><Dialog.Content className="confirmation-dialog dialog-surface goal-agent-picker"><Dialog.Title className="confirmation-dialog__title">{goalText('Original selection retained', '已保留原选择')}</Dialog.Title><Dialog.Description>{goalText('This version cannot read the original selection. Its saved bytes and other drafts remain intact; no relationship or Agent action was submitted.', '当前版本无法读取原选择。原始数据和其他草稿均已保留，未提交关系变更或 Agent 操作。')}</Dialog.Description><details className="goal-team__identity-details"><summary>{goalText('Original selection details', '原选择详情')}</summary><code>{JSON.stringify(raw)}</code></details><footer><Button type="button" onClick={onClose}>{goalText('Close', '关闭')}</Button></footer></Dialog.Content></DocumentOverlayPortal></Dialog.Root>
  return <GoalAgentPickerEditor key={goalCreationDraftKey(demand.id, role)} demand={demand} role={role} followUp={followUp} saved={saved} onSave={onSave} onClose={onClose} />
}
function GoalAgentPickerEditor({ demand, role, followUp, saved, onSave, onClose }: { demand: DemandRecord; role: GoalAgentRole; followUp: 'inspect' | 'advance' | undefined; saved: GoalAgentSelectionDraft | undefined; onSave: GoalRelationSave; onClose(): void }) {
  const document = useWorkbenchDocument()
  const state = useAppStore(useShallow(state => ({ sessions: state.sessions, config: state.config, agentNames: state.agentNames,
    timelines: state.timelines, scratchTopicSnapshots: state.scratchTopicSnapshots, hostExecutorInventories: state.hostExecutorInventories,
    executorDetections: state.executorDetections })))
  const creationRaw = useAppStore(state => state.goalAgentCreationDrafts[goalCreationDraftKey(demand.id, role)])
  const draft = readGoalAgentCreationDraft(creationRaw, demand.id, role)
  const initialSelection = useRef<GoalAgentSelectionDraft>(saved ?? {
    goalId: demand.id, role, selected: role === 'assignees' ? demand.assigneeSessionIds ?? [] : role === 'related' ? demand.sessionIds : demand.supervisorSessionId ? [demand.supervisorSessionId] : [], expectedUpdatedAt: demand.updatedAt })
  const [selection, setSelection] = useState(initialSelection.current)
  const { selected, expectedUpdatedAt, replacement } = selection
  const selectionRef = useRef(selection)
  function changeSelection(patch: Partial<GoalAgentSelectionDraft>) {
    const next = { ...selectionRef.current, ...patch }; selectionRef.current = next; setSelection(next)
    void retainGoalAgentSelectionDraft(next)
  }
  function addCreatedSession(id: string) { changeSelection({ selected: mergeDemandAgentReferences(selectionRef.current.selected, [id]) }); setMode('existing') }
  useEffect(() => { void retainGoalAgentSelectionDraft(initialSelection.current) }, [])
  const [query, setQuery] = useState(''), [mode, setMode] = useState<'existing' | 'mote' | 'agent'>(creationRaw !== undefined && !draft ? 'agent' : 'existing')
  const [busy, setBusy] = useState(false), [issue, setIssue] = useState<string | null>(null)
  const [report, setReport] = useState<AgentMuxSpaceMutationReport | null>(null)
  const previousFocus = useRef<HTMLElement | null>(null), openedContent = useRef<Element | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const creating = useRef<string | null>(null)
  const [moteId, setMoteId] = useState(''), [executorId, setExecutorId] = useState('')
  const [sourceSelection, setSourceSelection] = useState<LauncherSourceExecution>()
  const [completedSourceCreation, setCompletedSourceCreation] = useState<{ original: GoalSourceCreationDraft; reference: DemandSpaceMemberReference }>()
  const scratch = state.config?.workspaces.find(workspace => workspace.id === '__scratch__')
  const observed = scratchTopicsForWorkspace(state.scratchTopicSnapshots, scratch)
  const motes = observed?.filter(topic => !topic.readError && scratchTopicKind(topic.id, observed) === 'mote') ?? []
  const rows = useMemo(() => goalAgentRows(state, demand, [...selected, ...(role === 'supervisor' ? demand.assigneeSessionIds ?? [] : [])]), [state, demand, selected, role])
    .filter(row => followUp ? row.selectable && row.session?.processState === 'running' && typeof row.reference === 'string'
      : role !== 'supervisor' || (demand.assigneeSessionIds ?? []).some(ref => demandAgentReferenceKey(ref) === demandAgentReferenceKey(goalAgentRowReference(row))))
  const filtered = rows.filter(row => `${row.name} ${row.context} ${row.status} ${row.id}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
  const requestTarget = followUp ? rows.find(row => row.reference === selected[0])?.reference : undefined
  const removingSupervisor = role === 'assignees' && demand.supervisorSessionId && !selected.some(ref => demandAgentReferenceKey(ref) === demandAgentReferenceKey(demand.supervisorSessionId!))
  const changed = expectedUpdatedAt !== demand.updatedAt

  function observe(result: AgentMuxSpaceMutationReport) {
    setReport(result)
    if (result.agent && result.agent.createOperationId === draft?.operationId) {
      const id = result.agent.agentSessionId
      addCreatedSession(id)
    }
  }
  async function inspectOriginal(original: GoalAgentCreationDraft) {
    setBusy(true); setIssue(null)
    try {
      const result = await useAppStore.getState().executeControl({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: `goal-agent-inspect-${mintObjectId()}`, operation: 'space.inspect', target: { requestId: original.operationId } })
      if (result.operation !== 'space.inspect' || !result.request?.report) { setIssue(goalText('The original creation is not yet observed. Its operation is retained; check it again.', '暂未查到原创建结果。已保留原操作，请重新核对。')); return }
      observe(result.request.report)
    } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  useEffect(() => { if (draft?.phase === 'may-have-dispatched' && creating.current !== draft.operationId) void inspectOriginal(draft) }, [draft?.operationId, draft?.phase])

  async function createSession() {
    if (creating.current) return
    if (draft) { if (draft.phase === 'not-dispatched') await dispatchOriginal(draft); else await inspectOriginal(draft); return }
    const config = useAppStore.getState().config
    const mote = motes.find(topic => topic.id === moteId), selectedExecutorId = executorId
    if (!selectedExecutorId || !config?.executors[selectedExecutorId]) { setIssue(goalText('Choose a saved Mote configuration.', '请选择已保存的 Mote 配置。')); return }
    if (!scratch || !mote) { setIssue(goalText('Choose a Mote from its original directory observation. Existing Agents remain available.', '请从已读取的原目录中选择 Mote。仍可使用现有 Agent。')); return }
    const spaceId = directoryIdentity(scratch.hostId, scratchTopicIdentityPath(scratch, mote))
    const operationId = `goal-agent-create-${mintObjectId()}`
    const original: GoalAgentCreationDraft = { goalId: demand.id, role: role as 'assignees' | 'related', operationId, phase: 'not-dispatched',
      request: { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: operationId, operation: 'agent.open', focus: false,
        content: { kind: 'new-agent', executorId: selectedExecutorId },
        destination: { spaceId, zoneId: homeZoneId(spaceId), newTab: true } } }
    await dispatchOriginal(original)
  }
  async function dispatchOriginal(original: GoalAgentCreationDraft) {
    if (creating.current) return
    creating.current = original.operationId; setBusy(true); setIssue(null)
    try {
      const retained = await retainGoalAgentCreationDraft(original, creationRaw)
      if (!retained.clientStateWritten) { setIssue(goalText(`Creation has not been dispatched. Save the retained selection and create once: ${retained.reason ?? 'Save acknowledgement unavailable'}.`, `未发出创建请求。请保存已保留的选择并创建一次。${retained.reason ?? '未收到保存回执'}`)); return }
      // Persist the uncertainty boundary before the first and only dispatch. Restoring this phase only inspects.
      const dispatching = { ...original, phase: 'may-have-dispatched' as const }
      const dispatchSaved = await retainGoalAgentCreationDraft(dispatching, original)
      if (!dispatchSaved.clientStateWritten) {
        await retainGoalAgentCreationDraft({ ...original, phase: 'not-dispatched' }, dispatching)
        setIssue(goalText('Creation has not been dispatched. Saving the original selection failed; retry its first creation.', '未发出创建请求。原选择保存失败，请重试首次创建。')); return
      }
      const result = await useAppStore.getState().executeControl(original.request)
      if (result.operation !== 'agent.open') throw new Error(goalText('The original Agent creation returned another operation. Inspect the retained request.', '原 Agent 创建请求返回了其他操作的结果，请核对已保留的请求。'))
      setReport(result)
      if (result.agent?.createOperationId === original.operationId) addCreatedSession(result.agent.agentSessionId)
      else setIssue(goalText('Creation is unconfirmed. Check the retained original operation; the request will not be repeated.', '尚未确认创建结果。请核对已保留的原操作，系统不会重发请求。'))
    } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { creating.current = null; setBusy(false) }
  }
  function relationshipPatch() {
    return role === 'supervisor' ? { supervisorSessionId: selected[0] ?? null }
      : role === 'related' ? { sessionIds: selected }
      : { assigneeSessionIds: selected, ...(removingSupervisor ? { supervisorSessionId: replacement || null } : {}) }
  }
  async function save() {
    if (followUp && !requestTarget) return
    if (removingSupervisor && replacement === undefined) { setIssue(goalText('Choose a replacement Supervisor or explicitly clear it before saving.', '保存前请选择新负责人或明确清空负责人。')); return }
    const patch = relationshipPatch()
    const submittedSelection = selectionRef.current
    setBusy(true); setIssue(null)
    try {
      if (!await onSave(patch, expectedUpdatedAt, submittedSelection.relationAccess)) { setIssue(goalText('Relationships are not saved. Your selected Agents and created Session are retained. Review the current Goal and retry.', '关系尚未保存。已保留所选 Agent 和新建的会话。请核对当前目标后重试。')); return }
      if (draft && report?.agent?.createOperationId === draft.operationId && report.agent.creationPersistence !== 'unconfirmed' && report.save.diskDurability === 'confirmed') await clearGoalAgentCreationDraft(demand.id, draft.role, draft)
      if (completedSourceCreation && submittedSelection.selected.some(reference => demandAgentReferenceKey(reference) === demandAgentReferenceKey(completedSourceCreation.reference)))
        await clearGoalAgentCreationDraft(demand.id, completedSourceCreation.original.role, completedSourceCreation.original)
      await clearGoalAgentSelectionDraft(demand.id, role, submittedSelection)
      onClose()
    } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  const location = mode === 'mote' && scratch ? motes.find(topic => topic.id === moteId) : undefined
  const executionPath = mode === 'mote' && scratch && location ? scratchTopicIdentityPath(scratch, location) : undefined
  return <Dialog.Root recoveryCloseDisabled={busy} open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DocumentOverlayPortal component={Dialog.Portal}><Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
      <Dialog.Content className="confirmation-dialog dialog-surface goal-agent-picker" aria-busy={busy} onOpenAutoFocus={event => { event.preventDefault(); previousFocus.current = document.activeElement?.nodeType === 1 ? document.activeElement as HTMLElement : null; openedContent.current = (event.target as Node | null)?.nodeType === 1 ? event.target as Element : null; search.current?.focus() }} onCloseAutoFocus={event => { event.preventDefault(); const original = previousFocus.current, active = document.activeElement; if (original?.isConnected && (active === document.body || active === original || !active?.isConnected || openedContent.current?.contains(active))) original.focus({ preventScroll: true }) }} onEscapeKeyDown={event => { if (busy) event.preventDefault() }} onInteractOutside={event => { if (busy) event.preventDefault() }}>
        <header className="confirmation-dialog__heading"><Dialog.Title className="confirmation-dialog__title">{labels[role]}</Dialog.Title><Dialog.Close className="icon-button" aria-label={goalText('Close Agent picker', '关闭 Agent 选择器')} disabled={busy}><ThemeActionCloseIcon size={15} /></Dialog.Close></header>
        <Dialog.Description className="confirmation-dialog__description">{demand.title}<br />{followUp === 'inspect' ? goalText('Choose a running Agent to verify this Goal’s existing work.', '选择一个运行中的 Agent 核验此目标的已有工作。') : followUp === 'advance' ? goalText('Choose a running Agent to check existing work and advance this Goal.', '选择一个运行中的 Agent 核对已有工作并推进此目标。') : role === 'assignees' ? goalText('Choose who advances this Goal. Their related history is retained.', '选择负责推进此目标的执行人。将保留相关历史记录。') : role === 'related' ? goalText('Keep the conversations involved in this Goal. Responsibilities are edited separately.', '保留与此目标有关的对话。职责可单独编辑。') : goalText('Choose a Supervisor from the assignees. To choose another Agent, add them as an assignee first. Saving does not start work or request an inspection.', '从执行人中选择目标负责人。要选择其他 Agent，请先将其添加为执行人。保存不会启动执行或发送巡查请求。')}</Dialog.Description>
        {role !== 'supervisor' ? <SegmentedControl className="goal-agent-picker__modes" aria-label={goalText('Agent source', 'Agent 来源')} value={mode}
          options={agentSources().map(source => ({ ...source, disabled: busy }))} onValueChange={value => {
            setMode(value)
            setIssue(null)
            if (value === 'mote' && scratch) void useAppStore.getState().refreshScratchTopics(scratch.id)
          }} /> : null}
        <form onSubmit={event => { event.preventDefault(); void save() }}>
          {mode === 'existing' ? <>
            <SearchInput className="goal-agent-picker__search" ref={search} aria-label={goalText('Search Agents', '搜索 Agent')} clearLabel={goalText('Clear Agent search', '清空 Agent 搜索')}
              value={query} onValueChange={setQuery} placeholder={goalText('Search name, Project or Session…', '搜索名称、项目或会话…')} />
            <div className="goal-agent-picker__rows" aria-label={goalText(`Choose ${labels[role].toLowerCase()}`, `选择${labels[role]}`)}>
              {role === 'supervisor' && !followUp ? <label className="goal-agent-picker__row"><input type="radio" name="goal-supervisor" checked={!selected.length} disabled={busy} onChange={() => changeSelection({ selected: [] })} /><span><strong>{goalText('No Supervisor', '不设负责人')}</strong><small>{goalText('Explicitly clear the selection', '清空当前选择')}</small></span></label> : null}
              {filtered.map(row => {
                const required = role === 'related' && (demand.assigneeSessionIds ?? []).some(ref => demandAgentReferenceKey(ref) === demandAgentReferenceKey(goalAgentRowReference(row)))
                return <label key={row.id} className="goal-agent-picker__row" data-goal-agent-key={row.id} data-session-id={typeof row.reference === 'string' ? row.reference : undefined}>
                  <input type={role === 'supervisor' ? 'radio' : 'checkbox'} name={role === 'supervisor' ? 'goal-supervisor' : undefined} checked={selected.some(ref => goalAgentSelectionKey(ref) === row.id)} disabled={busy || required || !row.selectable && !selected.some(ref => goalAgentSelectionKey(ref) === row.id)}
                    onChange={event => changeSelection({ selected: role === 'supervisor' ? [goalAgentRowReference(row)] : event.target.checked ? mergeDemandAgentReferences(selected, [goalAgentRowReference(row)]) : selected.filter(ref => goalAgentSelectionKey(ref) !== row.id) })} />
                  <GoalAgentFace row={row} /><span><strong>{row.name} {typeof row.reference === 'string' ? <AgentWorkModeBadge source={row.session} hosts={state.config?.hosts} embedded /> : null}</strong><small>{row.context}</small><small>{row.status}{required ? goalText(' · Assignee retains this relationship', ' · 执行人保留此关联') : row.related ? goalText(' · Related to this Goal', ' · 与此目标相关') : row.participated ? goalText(' · Participated in this Goal', ' · 参与过此目标') : row.project ? goalText(' · Bound Project', ' · 已绑定项目') : ''}</small>{typeof row.reference === 'string' ? <small className="goal-agent-picker__identity">{row.reference}</small> : <details className="goal-team__identity-details"><summary>{goalText('Reference details', '引用详情')}</summary><code>{JSON.stringify(row.reference)}</code></details>}</span>
                </label>
              })}
              {!filtered.length ? <p className="goals-muted">{query ? goalText('No matching Agents.', '没有匹配的 Agent。') : followUp ? goalText('No running Agent is available.', '暂无可用的运行中 Agent。') : role === 'supervisor' ? goalText('Choose an assignee first.', '请先选择执行人。') : goalText('No Agent Sessions are currently observed. Saved references remain.', '暂未观测到 Agent 会话。已保留原引用。')}</p> : null}
            </div>
          </> : <div className="goal-agent-picker__creation">
            {mode === 'mote' ? <>
              <label>Mote<SelectionField key={JSON.stringify([demand.id, role, mode])} label={goalText('Mote for new Session', '新会话使用的 Mote')} value={moteId} options={[
                { value: '', label: goalText('Choose a Mote…', '选择 Mote…') },
                ...motes.map(topic => ({ value: topic.id, label: topic.title, description: scratchTopicIdentityPath(scratch!, topic), icon: <MoteIcon /> }))
              ]}
                onValueChange={id => { setMoteId(id); setExecutorId(scratch ? moteDefaultExecutor(useAppStore.getState(), scratch.id, id) ?? '' : '') }} disabled={busy || creationRaw !== undefined} /></label>
              {!observed ? <p className="goals-service">{goalText('The original Mote directory is not yet observed.', '暂未读取到原 Mote 目录。')} <Button type="button" onClick={() => { if (scratch) void useAppStore.getState().refreshScratchTopics(scratch.id, true) }}>{goalText('Refresh Motes', '刷新 Mote')}</Button></p> : null}
              <p className="goals-muted">{goalText('A new Session uses this Mote’s original directory, Soul and Wiki.', '新会话将使用该 Mote 的原目录、Soul 和 Wiki。')}</p>
            </> : null}
            {mode === 'mote' ? <label>{goalText('Agent configuration', 'Agent 配置')}<SelectionField key={JSON.stringify([demand.id, role, mode])} label={goalText('New Session Agent configuration', '新会话的 Agent 配置')} value={executorId} options={[{ value: '', label: goalText('Choose a saved configuration…', '选择已保存的配置…') }, ...Object.entries(state.config?.executors ?? {}).map(([id, executor]) => ({ value: id, label: executor.label, description: `${executor.providerId} · ${executor.command}` }))]} onValueChange={setExecutorId} disabled={busy || creationRaw !== undefined} /></label> : null}
            {mode === 'agent' && !draft && state.config && role !== 'supervisor' ? <GoalSourceCreation goalId={demand.id} role={role} config={state.config} selection={sourceSelection} onSelection={setSourceSelection} disabled={busy} onBusy={setBusy}
              onCreated={(reference, access, original, receipt) => {
                if (receipt.outcome === 'opened' && receipt.save.diskDurability === 'confirmed' &&
                    (original.kind === 'goal-coordinator-create' || receipt.agent?.createOperationId === original.operationId && receipt.agent.creationPersistence !== 'unconfirmed'))
                  setCompletedSourceCreation({ original, reference })
                if (useAppStore.getState().goalAgentSelectionDrafts[goalCreationDraftKey(demand.id, role)] !== selection) {
                  setIssue(goalText('The Agent was created. Your newer relationship draft is retained; check the original creation to add this Agent explicitly.', 'Agent 已创建。已保留较新的关系草稿。请核对原创建结果后手动添加该 Agent。')); return
                }
                changeSelection({ selected: mergeDemandAgentReferences(selected, [reference]),
                  relationAccess: [...(selection.relationAccess ?? []).filter(value => demandAgentReferenceKey(value.reference) !== demandAgentReferenceKey(reference)), access] })
                setMode('existing')
              }} /> : null}
            {executionPath ? <p className="goal-agent-picker__path">{executionPath}</p> : null}
            {(mode === 'mote' && creationRaw === undefined) || draft ? <Button type="button" variant="primary" disabled={busy} onClick={() => void createSession()}><ThemeActionCreateAgentIcon size={13} />{draft ? draft.phase === 'not-dispatched' ? goalText('Save selection and create once', '保存选择并创建一次') : goalText('Check original creation', '核对原创建结果') : goalText('Create Mote Session', '创建 Mote 会话')}</Button> : null}
            {mode === 'mote' || draft ? <p className="goals-caption">{goalText('Creation sends no task. Save the relationship below; Continue is a separate action.', '创建时不会发送任务。请在下方保存关联关系，需要时再单独继续。')}</p> : null}
          </div>}
          {removingSupervisor ? <label className="goal-agent-picker__replacement">{goalText('Current Supervisor is being removed', '即将移除当前负责人')}<SelectionField key={JSON.stringify([demand.id, role])} label={goalText('Replacement Supervisor', '新负责人')} value={replacement === undefined ? '__choose__' : replacement === '' ? '' : goalAgentSelectionKey(replacement)} options={[{ value: '__choose__', label: goalText('Choose replacement or clear…', '选择新负责人或清空…'), disabled: true }, { value: '', label: goalText('Clear Supervisor', '清空负责人') }, ...rows.filter(row => selected.some(ref => goalAgentSelectionKey(ref) === row.id)).map(row => ({ value: row.id, label: row.name }))]} onValueChange={key => { const original = selected.find(ref => goalAgentSelectionKey(ref) === key); if (key === '') changeSelection({ replacement: '' }); else if (original !== undefined) changeSelection({ replacement: original }); else setIssue(goalText('The selected Supervisor reference changed. Keep the original draft and review the current selection.', '所选负责人的引用已变更。请保留原草稿并核对当前选择。')) }} /></label> : null}
          {draft ? <div className="goal-agent-picker__receipt" role="status"><strong>{report?.agent?.createOperationId === draft.operationId ? goalText('Original Session observed', '已找到原会话') : draft.phase === 'not-dispatched' ? goalText('Creation has not been dispatched', '未发出创建请求') : goalText('Creation confirmation pending', '待确认创建结果')}</strong>
            <span>{report?.agent?.agentSessionId ?? draft.operationId}</span><span>{goalText('Creation:', '创建')} {report?.agent ? report.agent.creationPersistence === 'unconfirmed' ? goalText('Saving unconfirmed', '保存待确认') : goalText('Recorded by Core', 'Core 已记录') : goalText('Unconfirmed', '待确认')} {goalText('· Task:', '· 任务')} {report?.agent?.initialPrompt === 'not-requested' ? goalText('Not sent', '未发送') : goalText('Not confirmed', '待确认')} {goalText('· Relationship: Save separately', '· 关联关系需单独保存')}</span>
            {report?.issues.map((entry, index) => <span key={index}>{entry.message}</span>)}<Button type="button" disabled={busy} onClick={() => { if (draft.phase === 'not-dispatched') void dispatchOriginal(draft); else void inspectOriginal(draft) }}>{draft.phase === 'not-dispatched' ? goalText('Save selection and create once', '保存选择并创建一次') : goalText('Check original operation', '核对原操作')}</Button></div> : null}
          <GoalRelationAccessFields references={addedGoalSourceReferences(demand, relationshipPatch())} hosts={state.config?.hosts ?? []} accesses={selection.relationAccess ?? []} disabled={busy} onChange={relationAccess => changeSelection({ relationAccess })} />
          {changed ? <div className="goals-service" role="status">{goalText('The Goal changed while this selection was open. Your draft is retained.', '选择期间目标已变更。已保留草稿。')}<Button type="button" disabled={busy} onClick={() => { changeSelection({ expectedUpdatedAt: demand.updatedAt }); setIssue(null) }}>{goalText('Use current Goal version for this draft', '将当前目标版本用于此草稿')}</Button></div> : null}
          {issue ? <p className="goals-service" role="status">{issue}</p> : null}
          <footer><span>{followUp ? requestTarget ? goalText('One Supervisor selected', '已选 1 位负责人') : goalText('Choose a running Agent', '请选择运行中的 Agent') : role === 'supervisor' ? selected.length ? goalText('One Supervisor selected', '已选 1 位负责人') : goalText('Supervisor cleared', '已清空负责人') : goalText(`${selected.length} selected`, `已选 ${selected.length} 项`)}</span><Button type="button" onClick={onClose} disabled={busy}>{goalText('Cancel', '取消')}</Button><Button type="submit" variant="primary" disabled={busy || followUp && !requestTarget}>{busy ? goalText('Working…', '处理中…') : followUp === 'inspect' ? goalText('Assign and inspect', '指派并检查') : followUp === 'advance' ? goalText('Assign and advance', '指派并推进') : goalText('Save relationships', '保存关系')}</Button></footer>
        </form>
      </Dialog.Content></DocumentOverlayPortal>
  </Dialog.Root>
}
