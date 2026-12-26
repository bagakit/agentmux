import { goalText } from '../lib/goal-text'
import { civilClock } from "../lib/civil-clock"
import { TextInput } from '@agentmux/client-ui/input'
import { useMemo, useState } from 'react'
import type { DemandProjection, DemandPriority, DemandStatus } from '../lib/global-demand-board'
import { DEMAND_PRIORITY_IDS, DEMAND_STATUS_IDS, DEMAND_STATUS_LABELS } from '../lib/global-demand-board'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { useAppStore } from '../store'
import { projectWorkspaces } from '../lib/workspace-projects'
import { useGoalAgentName } from '../lib/goal-discussion-recipient'
import { SelectionField } from './SelectionField'
import { editGoalDraft, saveGoalDrafts } from '../lib/goal-edit-drafts'

const statusNames: Record<DemandStatus, string> = { backlog: '待安排', todo: '待处理', in_progress: '进行中', in_review: '待审阅', blocked: '受阻', done: '已完成', cancelled: '已取消' }
const priorityNames: Record<DemandPriority, string> = { low: '低', normal: '普通', high: '高', urgent: '紧急' }

function localDateInput(timestamp: number | null | undefined): string {
  if (timestamp == null) return ''
  const date = new Date(timestamp)
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

type Props = { demand: DemandProjection; onUpdate: (patch: Parameters<ReturnType<typeof useAppStore.getState>['updateDemand']>[1]) => void }
export function GoalCommonProperties({ demand, onUpdate }: Props) {
  const workspaces = useAppStore(state => state.config?.workspaces)
  const projects = useMemo(() => projectWorkspaces((workspaces ?? []).filter(workspace => workspace.id !== SCRATCH_WORKSPACE_ID)), [workspaces])
  const unavailableProject = Boolean(demand.projectId && !projects.some(project => project.id === demand.projectId))
  return <div className="goals-common-properties" aria-label={goalText('Common Goal properties', '常用目标属性')}>
    <label>{goalText('Work status', '工作状态')}<SelectionField label={goalText('Goal work status', '目标工作状态')} value={demand.status} options={DEMAND_STATUS_IDS.map(value => ({ value, label: goalText(DEMAND_STATUS_LABELS[value], statusNames[value]) }))} onValueChange={status => onUpdate({ status: status as DemandStatus })} /></label>
    <label>{goalText('Priority', '优先级')}<SelectionField label={goalText('Goal priority', '目标优先级')} value={demand.priority} options={DEMAND_PRIORITY_IDS.map(value => ({ value, label: goalText(value[0]!.toUpperCase() + value.slice(1), priorityNames[value]) }))} onValueChange={priority => onUpdate({ priority: priority as DemandPriority })} /></label>
    <label>{goalText('Project', '项目')}<SelectionField key={demand.id} label={goalText('Goal project', '目标所属项目')} value={demand.projectId ?? ''} options={[{ value: '', label: goalText('Unassigned', '未分配') }, ...(unavailableProject ? [{ value: demand.projectId!, label: goalText(`${demand.projectName ?? 'Bound Project'} · Unavailable`, `${demand.projectName ?? '已绑定的项目'} · 不可用`), disabled: true }] : []), ...projects.map(project => ({ value: project.id, label: project.name }))]}
      onValueChange={id => { if (!id) onUpdate({ projectId: null, projectName: null }); else { const project = projects.find(project => project.id === id); if (project) onUpdate({ projectId: project.id, projectName: project.name }) } }} /></label>
  </div>
}
export function GoalProperties(props: Props) {
  const [open, setOpen] = useState(false)
  return <details className="goals-properties" onToggle={event => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open) }}><summary>{goalText('More properties', '更多属性')}</summary>{open ? <GoalMoreProperties {...props} /> : null}</details>
}
function GoalMoreProperties({ demand, onUpdate }: Props) {
  // The open parent picker deliberately consumes the Goal inventory; participant names do not.
  const demands = useAppStore(state => state.demands)
  const tagsDraft = useAppStore(state => state.goalEditDrafts[demand.id]?.tags)
  const tags = tagsDraft?.value ?? (demand.tags ?? []).join(', ')
  return <div className="goals-properties__groups">
    <fieldset><legend>{goalText('Planning', '计划')}</legend><div className="goals-properties__fields">
      <label>{goalText('Planned start', '计划开始')}<TextInput type="date" aria-label={goalText('Goal planned start', '目标计划开始日期')} value={localDateInput(demand.plannedStartAt)} onChange={event => onUpdate({ plannedStartAt: event.target.value ? Date.parse(`${event.target.value}T${civilClock(0, 0, 0)}`) : null })} /></label>
      <label>{goalText('Batch', '批次')}<TextInput type="number" min={0} step={1} aria-label={goalText('Goal batch', '目标批次')} value={demand.phaseIndex ?? ''} onChange={event => { const value = event.target.value; if (value === '' || Number.isSafeInteger(Number(value)) && Number(value) >= 0) onUpdate({ phaseIndex: value === '' ? null : Number(value) }) }} /></label>
      <label>{goalText('Target date', '截止日期')}<TextInput type="date" aria-label={goalText('Goal target date', '目标截止日期')} value={localDateInput(demand.targetAt)} onChange={event => onUpdate({ targetAt: event.target.value ? Date.parse(`${event.target.value}T${civilClock(0, 0, 0)}`) : null })} /></label>
    </div></fieldset>
    <fieldset><legend>{goalText('Classification', '分类')}</legend><div className="goals-properties__fields">
      <label>{goalText('Tags', '标签')}<TextInput aria-label={goalText('Goal tags', '目标标签')} value={tags} onChange={event => editGoalDraft(demand.id, 'tags', event.target.value)} onBlur={() => { void saveGoalDrafts(demand.id, ['tags']) }} /></label>

    </div></fieldset>
    <fieldset><legend>{goalText('Relationships', '关系')}</legend><div className="goals-properties__fields">
      <label>{goalText('Parent goal', '上级目标')}<SelectionField key={demand.id} label={goalText('Parent goal', '上级目标')} value={demand.parentDemandId ?? ''} options={[{ value: '', label: goalText('None', '无') }, ...Object.values(demands).filter(item => item.id !== demand.id).map(item => ({ value: item.id, label: item.title }))]} onValueChange={parentDemandId => onUpdate({ parentDemandId: parentDemandId || null })} /></label>
    </div><div className="goals-properties__references">
      {demand.participations?.map(source => <GoalParticipation key={source.id} source={source} />)}
      {demand.alignment ? <span>{goalText('Goal version ·', '目标版本 ·')} {demand.alignment.revision}</span> : null}
      {demand.grounding ? <span>{goalText('Report ·', '报告 ·')} {demand.grounding.submissionId}</span> : null}
      <span title={demand.id}>ID · {demand.id}</span>
    </div></fieldset>
  </div>
}

function GoalParticipation({ source }: { source: NonNullable<DemandProjection['participations']>[number] }) {
  const name = useGoalAgentName(source.agentSessionId, source.hostId)
    ?? goalText(`${source.agentSessionId} · ${source.hostId} · Presentation unavailable`, `${source.agentSessionId} · ${source.hostId} · 暂无显示名称`)
  return <div><strong>{name}</strong><span>{source.kind} · {source.entryPoint} · {source.hostId}</span><span>{source.agentSessionId}</span>{source.mote ? <span>Mote · {source.mote.topicId} · {source.mote.identityDirectoryPath}</span> : null}<time dateTime={new Date(source.recordedAt).toISOString()}>{new Date(source.recordedAt).toLocaleString()}</time></div>
}
