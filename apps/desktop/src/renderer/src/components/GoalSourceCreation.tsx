import { goalText } from '../lib/goal-text'
import { useRef, useState } from 'react'
import { mintObjectId } from '@agentmux/core/object-id'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { compactReferenceId } from '@agentmux/client-ui/display-name'
import type { AgentMuxRpcResult } from '@agentmux/core'
import type { DemandSpaceMemberReference } from '@agentmux/demand/relations'
import type { GoalRelationAccess } from '@agentmux/core/control'
import { Button } from '@agentmux/client-ui/components/Button'
import type { AgentExecutionRecoveryReference, AgentLaunchResult, AppConfig } from '../../../shared/contracts'
import { api } from '../lib/api'
import { retainGoalAgentCreationDraft, useAppStore } from '../store'
import { goalCreationDraftKey } from '../lib/goal-agent-selection'
import { readGoalSourceCreationDraft, type GoalSourceCreationDraft } from '../lib/goal-source-creation-draft'
import { goalSourceReference } from '../lib/goal-source-reference'
import type { LauncherSourceExecution } from '../lib/launcher-source'
import { useSourceLauncher } from '../hooks/useSourceLauncher'
import { SourceAgentTargetSetup } from './SourceAgentTargetSetup'
import { AgentExecutorPicker } from './AgentExecutorPicker'
import { SourceAvailability } from './SourceAvailability'
import { useWorkbenchWindowDocument } from '../lib/workbench-document'
import { newSourceAgentInput } from '../lib/new-source-agent-input'

/** A Goal owns only its private intent. Main owns independent C; Source owns C/L
 * admission. Neither operation borrows a Launcher slot or changes navigation. */
export function GoalSourceCreation({ goalId, role, config, selection, onSelection, disabled, onBusy, onCreated }: {
  goalId: string; role: 'assignees' | 'related'; config: AppConfig; disabled: boolean
  selection: LauncherSourceExecution | undefined; onSelection(value: LauncherSourceExecution): void
  onBusy(value: boolean): void; onCreated(reference: DemandSpaceMemberReference, access: GoalRelationAccess, original: GoalSourceCreationDraft, receipt: AgentMuxRpcResult<'agent.open'>): void
}) {
  const key = goalCreationDraftKey(goalId, role), raw = useAppStore(state => state.goalAgentCreationDrafts[key])
  const draft = readGoalSourceCreationDraft(raw, goalId, role)
  const [editing, setEditing] = useState(!selection)
  const dialogDocument = useWorkbenchWindowDocument() ?? undefined
  const [chosenFolder, setChosenFolder] = useState<string>()
  const launcher = useSourceLauncher(selection, !draft && !editing && !disabled)
  const [issue, setIssue] = useState<string>(), [reading, setReading] = useState(false)
  const [observed, setObserved] = useState<AgentMuxRpcResult<'agent.open'>>()
  const [recovery, setRecovery] = useState<AgentExecutionRecoveryReference>()
  const producing = useRef(false), readGeneration = useRef(0)
  const current = () => readGoalSourceCreationDraft(useAppStore.getState().goalAgentCreationDrafts[key], goalId, role)
  async function chooseFolder() {
    try {
      const workspace = await api.workspaces.chooseLocalFolder(dialogDocument)
      if (!workspace) return
      useAppStore.setState(state => state.config && !state.config.workspaces.some(value => value.id === workspace.id)
        ? { config: { ...state.config, workspaces: [...state.config.workspaces, workspace] } } : state)
      setChosenFolder(workspace.id)
    } catch (cause) { setIssue(presentError(cause)) }
  }
  async function retain(next: GoalSourceCreationDraft, previous: unknown) {
    const saved = await retainGoalAgentCreationDraft(next, previous)
    if (!saved.clientStateWritten) throw Error(goalText(`Saving the original creation request or receipt is unconfirmed. ${saved.reason ?? 'Its complete input is retained.'}`, `原创建请求或回执是否已保存尚未确认。${saved.reason ?? '已保留完整输入。'}`))
    if (useAppStore.getState().goalAgentCreationDrafts[key] !== next) throw Error(goalText('The retained creation changed. No replacement request was sent.', '已保留的创建请求发生变更。未发送替代请求。'))
    return next
  }
  async function beforeDispatch(original: GoalSourceCreationDraft) {
    const dispatching = { ...original, submitted: true }
    try { return await retain(dispatching, original) }
    catch (cause) {
      // No external owner was called. Keep the same complete request eligible
      // for its first explicit send; an earlier possible send stays unknown.
      if (!original.submitted && useAppStore.getState().goalAgentCreationDrafts[key] === dispatching)
        await retainGoalAgentCreationDraft(original, dispatching)
      throw new Error(`${original.submitted ? goalText('This attempt was not sent; the earlier result remains unconfirmed.', '未发送本次请求。此前的结果尚未确认。') : goalText('This creation has not been sent.', '尚未发送此创建请求。')} ${presentError(cause)}`, { cause })
    }
  }
  async function locate(original: GoalSourceCreationDraft, receipt: AgentMuxRpcResult<'agent.open'>) {
    const operationId = original.kind === 'goal-source-create' ? original.operationId : original.association.operationId
    const snapshot = await api.spaceMounts.call('snapshot', { hostId: original.target.hostId, reference: original.target.reference })
    const reference = goalSourceReference(original.target, operationId, receipt, snapshot,
      original.kind === 'goal-coordinator-create' ? original.association.request : original.request)
    onCreated(reference, { reference, access: { source: { hostId: original.target.hostId }, ...(original.kind === 'goal-coordinator-create'
      ? { coordinator: { hostId: original.request.hostId } } : {}) } }, original, receipt)
  }
  async function acknowledge(original: Extract<GoalSourceCreationDraft, { kind: 'goal-coordinator-create' }>, result: AgentLaunchResult) {
    const created = result.created, request = original.request, tool = created.toolExecution
    if (created.agentSessionId !== request.agentSessionId || created.hostId !== request.hostId || created.creation?.createOperationId !== original.operationId ||
        !tool || tool.resourceHostId !== request.toolWorkspace.hostId || tool.resourceRuntimeId !== request.sourceCoordinator.resourceRuntimeId || tool.workspacePath !== request.toolWorkspace.path)
      throw Error(goalText('The original Coordinator creation and project binding are unconfirmed. The request and Agent are retained.', '尚未确认原协调器的创建结果与项目绑定。已保留请求和 Agent。'))
    return await retain({ ...original, acknowledged: { target: { coordinator: { hostId: request.hostId, runtimeId: request.sourceCoordinator.runtimeId },
      reference: { bindingId: tool.bindingId, agentSessionId: request.agentSessionId, createOperationId: request.createOperationId } }, run: { ...created.run } } }, original)
  }
  async function link(original: Extract<GoalSourceCreationDraft, { kind: 'goal-coordinator-create' }>) {
    if (!original.acknowledged) throw Error(goalText('Check the original Coordinator request before linking this project.', '关联此项目前，请先核对原协调器请求。'))
    const target = original.acknowledged.target, witness = (await api.sessions.executionBinding(target, 'association'))?.association
    if (!witness || witness.state !== 'confirmed' || witness.reference.bindingId !== target.reference.bindingId ||
        witness.reference.agentSessionId !== original.request.agentSessionId || witness.reference.createOperationId !== original.operationId ||
        witness.agentRuntimeId !== original.request.sourceCoordinator.runtimeId || witness.resourceRuntimeId !== original.target.reference.runtimeId ||
        witness.resourceWorkspacePath !== original.project.path) throw Error(goalText('The original Coordinator has not confirmed this project resource. Its Agent and link request are retained.', '原协调器尚未确认此项目资源。已保留 Agent 和关联请求。'))
    const request = original.association.request ?? { operationId: original.association.operationId,
      content: { kind: 'agent-session' as const, reference: { kind: 'coordinator-agent' as const, runtimeId: target.coordinator.runtimeId, binding: target.reference },
        expectedResource: { runtimeId: original.target.reference.runtimeId, workspaceId: original.target.workspaceId, workspacePath: original.project.path } },
      destination: { spaceId: original.target.reference.spaceId, zoneId: original.target.zoneId, newTab: true as const }, focus: false }
    const dispatching = await retain({ ...original, association: { ...original.association, request, submitted: true } }, original)
    if (dispatching.kind !== 'goal-coordinator-create') return
    const receipt = await api.spaceMounts.call('open', { hostId: original.target.hostId, reference: original.target.reference, request })
    if (receipt.operationId !== original.association.operationId) throw Error(goalText('The project link returned another operation. The original request is retained.', '项目关联返回了其他操作的结果。已保留原请求。'))
    const completed = await retain({ ...dispatching, association: { ...dispatching.association, receipt } }, dispatching)
    await locate(completed, receipt)
  }
  async function send(original: GoalSourceCreationDraft, continuing = false) {
    if (producing.current || disabled) return
    producing.current = true; onBusy(true); ++readGeneration.current; setIssue(undefined)
    try {
      if (original.submitted && !continuing) throw Error(goalText('Check the original request before explicitly continuing it. No new Agent was requested.', '请先核对原请求，再手动继续操作。未请求新建 Agent。'))
      let frozen = original
      if (current() !== original) frozen = await retain(original, undefined)
      if (frozen.kind === 'goal-source-create') {
        const dispatching = await beforeDispatch(frozen)
        if (dispatching.kind !== 'goal-source-create') return
        const receipt = await api.spaceMounts.call('open', { hostId: frozen.target.hostId, reference: frozen.target.reference, request: frozen.request })
        if (receipt.operationId !== frozen.operationId) throw Error(goalText('The creation returned another operation. The original request is retained.', '创建请求返回了其他操作的结果。已保留原请求。'))
        const confirmed = { ...dispatching, receipt }
        if (receipt.agent && (receipt.outcome === 'opened' || receipt.outcome === 'partial')) delete confirmed.issue
        const completed = await retain(confirmed, dispatching)
        await locate(completed, receipt)
      } else {
        if (!frozen.acknowledged) {
          const dispatching = await beforeDispatch(frozen)
          if (dispatching.kind !== 'goal-coordinator-create') return
          const result = continuing ? recovery ? await api.sessions.continueExecution(recovery)
            : (() => { throw Error(goalText('Check the original Coordinator to obtain its retained reference. No new creation was sent.', '请核对原协调器以获取已保留的引用。未发送新的创建请求。')) })()
            : await api.sessions.launchAgent(dispatching.request)
          const acknowledged = await acknowledge(dispatching, result)
          if (acknowledged.kind !== 'goal-coordinator-create') return
          frozen = acknowledged
        }
        await link(frozen)
      }
    } catch (cause) {
      const message = presentError(cause), retained = current()
      if (retained?.request === original.request) await retainGoalAgentCreationDraft({ ...retained, issue: message }, retained)
      setIssue(message)
    }
    finally { producing.current = false; onBusy(false) }
  }
  async function check(original: GoalSourceCreationDraft) {
    const generation = ++readGeneration.current; setReading(true); setIssue(undefined)
    try {
      if (original.kind === 'goal-coordinator-create' && !original.acknowledged) {
        const found = await api.sessions.resolveExecutionBinding({ hostId: original.request.hostId, agentSessionId: original.request.agentSessionId,
          createOperationId: original.operationId, toolWorkspace: original.request.toolWorkspace })
        if (found && (found.target.coordinator.hostId !== original.request.hostId || found.target.coordinator.runtimeId !== original.request.sourceCoordinator.runtimeId ||
            found.target.reference.agentSessionId !== original.request.agentSessionId || found.target.reference.createOperationId !== original.operationId))
          throw Error(goalText('The observation belongs to another original Coordinator request.', '读取的记录属于其他协调器请求。'))
        if (generation === readGeneration.current) setRecovery(found?.target)
        if (!found) throw Error(goalText('The original Coordinator request is currently unconfirmed. This read created no Agent and sent no task.', '原协调器请求尚未确认。本次读取未创建 Agent，也未发送任务。'))
      }
      const operationId = original.kind === 'goal-source-create' ? original.operationId : original.association.operationId
      const result = await api.spaceMounts.call('inspect', { hostId: original.target.hostId, reference: original.target.reference, requestId: operationId })
      if (!result.request?.known || !result.request.report) throw Error(goalText('The original project occurrence is currently unconfirmed. Its request is retained.', '原项目中的 Agent 记录尚未确认。已保留请求。'))
      if (generation !== readGeneration.current) return
      await locate(original, result.request.report); setObserved(result.request.report)
    } catch (cause) { if (generation === readGeneration.current) setIssue(presentError(cause)) }
    finally { if (generation === readGeneration.current) setReading(false) }
  }
  async function create() {
    if (producing.current || disabled || !selection || !launcher.ready || !launcher.selected) return
    producing.current = true; onBusy(true)
    try {
      const inputEpoch = selection.kind === 'source-coordinator' ? await api.sessions.readInputEpoch(selection.coordinator.hostId) ?? undefined : undefined
      const sourceInput = selection.kind !== 'source-coordinator' ? await newSourceAgentInput(selection.target, selection.agentTarget) : undefined
      const operationId = `goal-agent-create-${mintObjectId()}`, executorId = launcher.selected.executorId, executorRevision = launcher.selected.configRevision
      const scope = { goalId, role, operationId, submitted: false, project: selection.project, target: selection.target }
      producing.current = false
      await send(selection.kind === 'source-coordinator' ? { ...scope, kind: 'goal-coordinator-create',
        request: { executorId, executorRevision, hostId: selection.coordinator.hostId, workspacePath: selection.coordinator.homeDirectory,
          inputRuntimeId: selection.coordinator.runtimeId, ...(inputEpoch === undefined ? {} : { inputEpoch }),
          agentSessionId: mintObjectId(), createOperationId: operationId, toolWorkspace: { id: selection.project.id, hostId: selection.project.hostId, path: selection.project.path },
          sourceCoordinator: { hostId: selection.coordinator.hostId, runtimeId: selection.coordinator.runtimeId,
            resourceRuntimeId: selection.target.reference.runtimeId, workingDirectory: 'device-home' } },
        association: { operationId: `goal-agent-link-${mintObjectId()}`, submitted: false } }
        : { ...scope, ...(sourceInput?.issue ? { issue: sourceInput.issue } : {}), kind: 'goal-source-create', request: { operationId, content: { kind: 'new-agent', executorId, executorRevision, agentTarget: selection.agentTarget, ...sourceInput?.fields },
          destination: { spaceId: selection.target.reference.spaceId, zoneId: selection.target.zoneId, newTab: true }, focus: false } })
    } catch (cause) { setIssue(presentError(cause)) }
    finally { producing.current = false; onBusy(false) }
  }
  const receipt = draft?.kind === 'goal-source-create' ? draft.receipt : draft?.association.receipt
  const outcome = (observed ?? receipt)?.outcome, complete = outcome === 'opened' || outcome === 'retired'
  return <div className="goal-agent-picker__creation">
    {raw !== undefined ? draft ? <div className="goal-agent-picker__receipt" role="status">
      <strong>{outcome === 'retired' ? goalText('Original Agent retired; reference retained', '原 Agent 已停用，已保留引用') : complete ? observed ? goalText('Original project occurrence observed', '已找到原项目中的 Agent 记录') : goalText('Original creation receipt retained', '已保留原创建回执') : goalText('Original Agent request retained', '已保留原 Agent 请求')}</strong><span>{draft.project.path}</span>
      {draft.issue ? <p role="status">{draft.issue}</p> : null}
      <Button type="button" disabled={disabled || reading} onClick={() => void check(draft)}>{reading ? goalText('Checking…', '正在核对…') : goalText('Check original creation', '核对原创建结果')}</Button>
      {!complete ? <Button type="button" disabled={disabled || draft.kind === 'goal-coordinator-create' && draft.submitted && !draft.acknowledged && !recovery}
        onClick={() => void send(draft, draft.submitted)}>{draft.submitted ? goalText('Continue original creation', '继续原创建请求') : goalText('Save request and create once', '保存请求并创建一次')}</Button> : null}
      <details><summary>{goalText('Original request details', '原请求详情')}</summary><pre>{JSON.stringify({ draft, observation: observed }, null, 2)}</pre></details>
    </div> : <p className="goals-service" role="status">{goalText('The original creation uses an unreadable format. Its complete input is retained; no replacement Agent was requested.', '无法读取原创建请求的格式。已保留完整输入，未请求创建替代 Agent。')}</p>
      : editing ? <><Button type="button" disabled={disabled} onClick={() => void chooseFolder()}>{goalText('Choose local folder…', '选择本地文件夹…')}</Button>
        <SourceAgentTargetSetup key={chosenFolder} config={config} active={!disabled} actionLabel={goalText('Use project and Agent device', '使用所选项目和 Agent 设备')} preparationNote={goalText('Create the Agent next. Creation sends no task.', '接下来创建 Agent。创建时不会发送任务。')} disabled={disabled}
          initialSelection={chosenFolder ? { resourceWorkspaceId: chosenFolder, agentWorkspaceId: null }
            : selection ? { resourceWorkspaceId: selection.project.id, agentWorkspaceId: null, source: selection } : undefined}
          onApply={value => { if (!value.source) return false; onSelection(value.source); setEditing(false) }} /></>
      : <><div className="goal-agent-picker__locations"><strong>{selection?.project.path}</strong>
        <span>{selection?.kind === 'source-coordinator' ? goalText(`Reach · ${config.hosts.find(host => host.id === selection.coordinator.hostId)?.label ?? selection.coordinator.hostId}; files on the project device`, `Reach · ${config.hosts.find(host => host.id === selection.coordinator.hostId)?.label ?? selection.coordinator.hostId}，文件保留在项目设备上`)
          : selection?.agentTarget.runtimeId === selection?.target.reference.runtimeId ? goalText('Agent runs on the project device', 'Agent 在项目设备上运行')
            : `${goalText('Agent target', 'Agent 目标设备')} · ${selection?.agentTarget.hostId ?? goalText('Unconfirmed', '待确认')}${selection?.agentTarget.adoptedRoute ? goalText(` · ${selection.agentTarget.adoptedRoute.hops.length} hops`, ` · ${selection.agentTarget.adoptedRoute.hops.length} 跳`) : ''} · ${goalText('Runtime', '运行环境')} ${compactReferenceId(selection?.agentTarget.runtimeId ?? '')}`}</span>
        <details className="goal-team__identity-details"><summary>{goalText('Project and Agent references', '项目和 Agent 引用')}</summary><code>{JSON.stringify(selection)}</code></details>
        <Button type="button" disabled={disabled} onClick={() => setEditing(true)}>{goalText('Edit project and Agent device', '编辑项目和 Agent 设备')}</Button></div>
        <AgentExecutorPicker presentation="field" label={goalText('New Goal Agent configuration', '目标的新 Agent 配置')} unsetLabel={goalText('Choose Agent', '选择 Agent')}
          selected={launcher.executorId ?? null} disabled={disabled} executors={launcher.executors}
          onSelect={executorId => { if (selection) onSelection({ ...selection, executorId }) }} />
        {launcher.selected && !launcher.issue ? <SourceAvailability executor={launcher.selected} checking={launcher.checking} alternatives={launcher.hasAlternative}
          device={selection?.kind === 'source-coordinator' ? selection.coordinator.hostId : selection?.agentTarget.hostId} onCheck={launcher.checkAgain} /> : null}
        <Button type="button" disabled={disabled} onClick={launcher.refresh}>{goalText('Refresh configurations', '刷新配置')}</Button>
        <Button type="button" variant="primary" disabled={disabled || !launcher.ready} onClick={create}>{goalText('Create Agent', '创建 Agent')}</Button>
        {launcher.issue || launcher.inventoryIssue ? <p className="goals-service" role="status">{launcher.issue ?? launcher.inventoryIssue}</p> : null}</>}
    {raw === undefined || draft ? <p className="goals-caption">{goalText('Creation sends no task. Save this Agent’s relationship separately.', '创建时不会发送任务。请单独保存这个 Agent 的关联关系。')}</p> : null}
    {issue ? <p className="goals-service" role="status">{issue}</p> : null}
  </div>
}
