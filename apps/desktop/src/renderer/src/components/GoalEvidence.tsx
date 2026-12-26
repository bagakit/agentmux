import { goalText } from '../lib/goal-text'
import { useState } from 'react'
import { demandEvidenceLabel, demandEvidenceText, type DemandEvidence, type DemandFileEvidence } from '@agentmux/demand/goals'
import { readGoalFileEvidence } from '@agentmux/core/goal-evidence'
import { parseHttpLinkUrl } from '@agentmux/client-ui/link-url'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { documentKey } from '../lib/workbench-tabs'

const OpenIcon = semanticIconComponent('action.open-external')
export function canOpenGoalEvidence(reference: DemandEvidence) {
  return typeof reference !== 'string' || /^[a-z][a-z0-9+.-]*:\/\//iu.test(reference) && !/^file:\/\//iu.test(reference)
}

export function GoalEvidence({ evidence, criterion }: { evidence: readonly DemandEvidence[]; criterion: string }) {
  return <div className="goals-evidence" aria-label={goalText(`Reported evidence for ${criterion}`, `${criterion}的证据`)}>
    {evidence.map((reference, index) => <Evidence key={`${index}:${demandEvidenceText(reference)}`} reference={reference} />)}
  </div>
}
function Evidence({ reference }: { reference: DemandEvidence }) {
  const [issue, setIssue] = useState(''), [busy, setBusy] = useState(false), [changed, setChanged] = useState(false)
  const label = demandEvidenceLabel(reference), original = demandEvidenceText(reference)
  const sourceName = useAppStore(state => {
    if (typeof reference === 'string') return ''
    const workspace = state.config?.workspaces.find(value => value.id === reference.resource.workspaceId && value.hostId === reference.resource.hostId && value.path === reference.resource.workspacePath)
    const host = state.config?.hosts.find(value => value.id === reference.resource.hostId)
    return `${host?.label || reference.resource.hostId} · ${workspace?.name || reference.resource.workspaceId}`
  })
  const external = typeof reference === 'string' && canOpenGoalEvidence(reference)
  async function openFile(evidence: DemandFileEvidence) {
    const { resource } = evidence
    function exactWorkspace() {
      const state = useAppStore.getState(), workspace = state.config?.workspaces.find(value => value.id === resource.workspaceId)
      if (!workspace || workspace.hostId !== resource.hostId || workspace.path !== resource.workspacePath)
        throw new Error(goalText('The original Host or Workspace is unavailable or changed. Restore this exact source to open it.', '原主机或工作区不可用或已变化。请先恢复原位置。'))
      return state
    }
    const before = exactWorkspace()
    if (!before.layouts[resource.workspaceId]) await before.selectWorkspace(resource.workspaceId)
    const state = exactWorkspace()
    // openFile synchronously captures this checked resource and watches rebindings
    // throughout its asynchronous read. No Project or display Workspace supplies it.
    if (!await state.openFile(resource.path, undefined, evidence.location, resource.workspaceId))
      throw new Error(goalText('The original file could not be opened. Its reference and report are preserved.', '无法打开原文件，已保留引用和报告。'))
    const current = useAppStore.getState(), key = documentKey(resource.workspaceId, resource.path)
    if (current.dirtyDocuments[key]) return goalText('Opened the original file with your unsaved changes. This draft is not the reported evidence.', '已打开原文件，当前有未保存的修改。这份草稿不代表报告中的证据。')
    const problem = current.documentIssues[key], revision = current.documents[key]?.revision ?? (problem?.kind === 'binary' ? problem.revision : null)
    if (problem && problem.kind !== 'binary') return goalText('Opened the original file with a file service notice. Its displayed content is not confirmed as the reported revision.', '已打开原文件，文件服务有提示，尚未确认显示的内容与报告版本一致。')
    if (evidence.revision === null) return goalText('Opened the current file. This report did not record a file revision.', '已打开当前文件，报告未记录文件版本。')
    if (!revision) return goalText('Opened the original file. Its displayed revision is not confirmed; the reported revision is retained.', '已打开原文件，尚未确认显示的版本。报告所记版本已保留。')
    return revision === evidence.revision ? '' : goalText('Opened the current file. Its content differs from the reported revision.', '已打开当前文件，内容与报告版本不同。')
  }
  async function open(allowCurrent = false) {
    setBusy(true); setIssue('')
    try {
      if (typeof reference === 'string') {
        if (!external) return
        const http = parseHttpLinkUrl(reference), state = useAppStore.getState(), workspaceId = state.activeWorkspaceId
        if (http && workspaceId && state.layouts[workspaceId]) await state.openHttpLink({ workspaceId, tabGroupId: state.layouts[workspaceId]!.activeGroupId }, http, 'tab')
        else await api.ui.openExternal(http ?? reference)
      } else {
        const read = await readGoalFileEvidence(reference, params => api.files.readPublic(params)), result = read.observation.result
        if (result.status !== 'read' && result.status !== 'binary') throw new Error(result.status === 'error' || result.status === 'unknown' ? result.message : goalText(`Original file is ${result.status}.`, `原文件状态为 ${result.status}。`))
        setChanged(read.version === 'changed')
        if (read.version === 'changed' && !allowCurrent) { setIssue(goalText('This file has changed since the report. The reported revision is retained.', '报告提交后文件有变化，已保留报告中的版本信息。')); return }
        setIssue(await openFile(reference))
      }
    } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  async function copy() {
    try { await api.ui.writeClipboardText(original) } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
  }
  return <span>
    {typeof reference !== 'string' || external ? <button type="button" className="goals-evidence__open" title={label} disabled={busy} onClick={() => void open()}>{label}<OpenIcon size={11} /></button> : <code title={label}>{label}</code>}
    <button type="button" className="goals-evidence__copy" aria-label={goalText(`Copy evidence location ${label}`, `复制证据位置 ${label}`)} title={goalText('Copy full location', '复制完整位置')} onClick={() => void copy()}>{goalText('Copy', '复制')}</button>
    {typeof reference === 'string' && !external ? <small>{goalText('Original reference · File source not recorded', '原始引用 · 未记录文件来源')}</small> : null}
    {typeof reference !== 'string' ? <details><summary>{sourceName}</summary><code>{reference.resource.workspacePath}</code><small>{reference.resource.hostId} · {reference.resource.workspaceId} · {reference.revision ?? goalText('Revision not recorded', '未记录版本')}</small></details> : null}
    {issue ? <span className="goals-service" role="status">{issue}{changed ? <Button type="button" disabled={busy} onClick={() => void open(true)}>{goalText('View current file', '查看当前文件')}</Button> : null}</span> : null}
  </span>
}
