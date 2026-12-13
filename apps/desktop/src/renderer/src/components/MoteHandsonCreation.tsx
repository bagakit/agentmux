import { SemanticIcon } from '@agentmux/client-ui/icons'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { mintObjectId } from '@agentmux/core/object-id'
import { sameHandsonProject, type MoteHandsonOpen, type MoteHandsonThread } from '@agentmux/core/mote-dialogue'
import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { Button } from '@agentmux/client-ui/components/Button'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { TextInput, Textarea } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { SelectionField } from './SelectionField'
import { api } from '../lib/api'
import { defaultExecutorChoice, executorsForHost } from '../lib/executors'
import { checkpointLauncherState, useLauncherState } from '../lib/launcher-state'
import { handsonProjectChoices, type MoteHandsonDraft } from '../lib/mote-handson'
import { moteDefaultExecutor } from '../lib/mote-quick-preferences'
import type { MoteWorkfaceScope } from '../lib/mote-workface'
import { workbenchNavigationTabs } from '../lib/workbench-navigation-catalog'
import { useAppStore } from '../store'

type Request = Extract<MoteHandsonOpen, { kind: 'create' }>
// A reopened form must await the first submitter’s checkpoint before it can send the same request.
const firstCheckpoints = new Map<string, Promise<void>>()
const emptyDraft: MoteHandsonDraft = { title: '', prompt: '' }
export const handsonDraftKey = (target: MotePreferencesTarget) => JSON.stringify(['mote-handson', target.spaceId, target.zoneId, target.expectedResource.hostId, target.expectedResource.workspaceId, target.expectedResource.workspacePath])

/** The original Launcher draft holds this form until the Handson owner can read the same operation. */
export function MoteHandsonCreation({ scope, target, onClose, onRecord, returnFocus }: {
  scope: MoteWorkfaceScope; target: MotePreferencesTarget; onClose(): void; onRecord(thread: MoteHandsonThread): void; returnFocus: HTMLButtonElement | null
}) {
  const id = useId(), draftKey = handsonDraftKey(target)
  const draft = useLauncherState(state => state.drafts[draftKey]?.moteHandson)
  const storedIssue = useLauncherState(state => state.persistenceIssue)
  const value = draft ?? emptyDraft, frozen = value.request
  const facts = useAppStore(useShallow(state => ({ config: state.config, tabs: workbenchNavigationTabs(state.tabs), layouts: state.layouts,
    spaceZoneBindings: state.spaceZoneBindings, topicCategories: state.topicCategories, projectGroups: state.projectGroups,
    scratchTopicSnapshots: state.scratchTopicSnapshots })))
  const projects = useMemo(() => handsonProjectChoices(facts), [facts])
  const projectKey = value.project ? JSON.stringify(value.project) : ''
  const choice = projects.find(project => project.key === projectKey)
  const hostId = choice?.hostId
  const { detections, detect } = useAppStore(useShallow(state => ({ detections: state.executorDetections, detect: state.detectExecutors })))
  const executors = useMemo(() => executorsForHost(facts.config, hostId, detections, undefined).filter(item => item.detection?.state !== 'missing'),
    [facts.config, hostId, detections])
  const preferred = moteDefaultExecutor(facts, scope.workspace.id, scope.topic.id)
  const executorId = value.executorId ?? defaultExecutorChoice(executors, preferred)?.id
  const ready = choice && executorId && executors.some(item => item.id === executorId) && value.title.trim() && value.prompt.trim()
  const [busy, setBusy] = useState<'submit' | 'check' | null>(null), [issue, setIssue] = useState('')
  const [reselect, setReselect] = useState(false)
  const inFlight = useRef(false), live = useRef(false), heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])

  function edit(patch: Partial<MoteHandsonDraft>) {
    if (!frozen && !inFlight.current) useLauncherState.getState().setMoteHandsonDraft(draftKey, { ...value, ...patch }, draft)
  }

  async function run(action: 'submit' | 'check') {
    if (inFlight.current) return
    const request: Request | undefined = frozen ?? (ready && choice && executorId && action === 'submit' ? { kind: 'create', target, operationId: mintObjectId(),
        title: value.title.trim(), prompt: value.prompt, project: choice.value, executorId } : undefined)
    if (!request || !sameMotePreferencesTarget(request.target, target)) return
    inFlight.current = true
    if (live.current) { setBusy(action); setIssue('') }
    const editable = { ...value, executorId: request.executorId }
    const retained = frozen ? draft : { ...editable, request }
    try {
      if (!frozen) {
        if (!useLauncherState.getState().setMoteHandsonDraft(draftKey, retained, draft)) {
          useLauncherState.getState().setMoteHandsonDraft(draftKey, editable, retained)
          if (live.current) setIssue('草稿保存尚未确认，本次请求尚未发出。请核对原草稿后提交。')
          return
        }
      }
      if (action === 'submit') {
        const firstCheckpoint = firstCheckpoints.get(request.operationId)
        const checkpoint = firstCheckpoint ?? checkpointLauncherState()
        if (!frozen) firstCheckpoints.set(request.operationId, checkpoint)
        try { await checkpoint }
        catch (error) {
          if (!frozen) useLauncherState.getState().setMoteHandsonDraft(draftKey, editable, retained)
          if (live.current) setIssue((!frozen || firstCheckpoint ? '草稿保存失败，本次请求尚未发出。' : '原请求的保存尚未确认。') + presentError(error))
          return
        } finally { if (!frozen) firstCheckpoints.delete(request.operationId) }
      }
      const thread = action === 'submit' ? await api.moteDialogue.handson.open(request)
        : (await api.moteDialogue.handson.list({ target, operationId: request.operationId, limit: 1 })).threads[0]
      if (!thread || thread.operationId !== request.operationId || !sameMotePreferencesTarget(thread.target, target) ||
        thread.title !== request.title || !sameHandsonProject(thread.project, request.project)) {
        if (live.current) setIssue('原请求尚未确认。你可以保留草稿，或用同一个请求重试。')
        return
      }
      if (thread.state === 'rejected') {
        const restored = useLauncherState.getState().setMoteHandsonDraft(draftKey, { title: value.title, prompt: value.prompt, executorId: request.executorId }, retained)
        if (live.current && restored) setReselect(true)
        if (live.current && !restored) setIssue('这次请求未受理。重新打开草稿，继续使用已保留的首条任务。')
        return
      }
      useLauncherState.getState().setMoteHandsonDraft(draftKey, undefined, retained)
      if (thread.agent) void useAppStore.getState().refreshSpatialState().catch(() => { /* The original Thread can re-read its exact position on demand. */ })
      if (live.current) onRecord(thread)
    } catch (error) {
      if (live.current) setIssue(presentError(error))
    } finally {
      inFlight.current = false
      if (live.current) setBusy(null)
    }
  }

  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="dialog-scrim" />
      <Dialog.Content className="confirmation-dialog dialog-surface mote-handson-create" aria-busy={Boolean(busy)}
        onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus() }}
        onCloseAutoFocus={event => { event.preventDefault(); if (returnFocus?.isConnected && returnFocus.ownerDocument.activeElement === returnFocus.ownerDocument.body) returnFocus.focus({ preventScroll: true }) }}>
        <header className="mote-handson-create__header">
          <div><Dialog.Title ref={heading} tabIndex={-1}>{frozen ? '核对 Handson 创建' : '新建 Handson Thread'}</Dialog.Title>
            <Dialog.Description>{frozen ? '检查状态只读取原请求。继续提交会沿用同一次请求。' : `在项目中启动 Agent，在 ${scope.topic.title} 继续同一段对话。`}</Dialog.Description></div>
          <Dialog.Close asChild><button type="button" className="mote-handson-close icon-button" aria-label="关闭"><SemanticIcon name="action.close" size={14} /></button></Dialog.Close>
        </header>
        <form onSubmit={event => { event.preventDefault(); void run('submit') }}>
          <div className="mote-handson-create__fields">
            <label htmlFor={id + '-title'}>Thread 名称</label>
            <TextInput id={id + '-title'} value={value.title} onChange={event => edit({ title: event.target.value })} readOnly={Boolean(frozen)} required />
            <label htmlFor={id + '-project'}>项目位置</label>
            <SelectionField id={id + '-project'} label="项目位置" value={projectKey || null} triggerLabel={projectKey ? undefined : '选择项目'} disabled={Boolean(frozen)}
              missingOptionLabel={frozen ? '原请求中的项目' : '原项目位置尚未确认'} options={projects.map(project => ({ value: project.key, label: project.label, description: project.description }))}
              onValueChange={key => { edit({ project: projects.find(project => project.key === key)?.value }); setReselect(false) }} />
            {reselect ? <p className="mote-handson-create__reselect" role="status">这次请求未受理。请改选项目位置，首条任务已保留。</p> : null}
            {choice ? <p className="mote-handson-create__directory"><span>执行目录</span> <code title={choice.description}>{choice.description}</code></p> : null}
            {!projects.length && !frozen ? <p role="status">当前运行环境中没有可选的本地项目。可在 Space 添加此环境的项目后回来选择。</p> : null}
            <label htmlFor={id + '-executor'}>Executor</label>
            <SelectionField id={id + '-executor'} label="Executor" value={choice || frozen ? executorId ?? null : null}
              triggerLabel={!choice && !frozen ? '选择项目后可选' : executorId ? undefined : '选择 Executor'} disabled={Boolean(frozen) || !choice}
              missingOptionLabel={frozen ? '原请求中的 Executor' : '原 Executor 尚未确认'} options={executors.map(item => ({ value: item.id, label: item.label }))}
              onValueChange={next => edit({ executorId: next })} />
            {choice && !executors.length && !frozen ? <Button type="button" onClick={() => { void detect(choice.hostId) }}>核对项目 Host 的 Executors</Button> : null}
            <label htmlFor={id + '-prompt'}>首次任务</label>
            <Textarea id={id + '-prompt'} rows={5} value={value.prompt} onChange={event => edit({ prompt: event.target.value })} readOnly={Boolean(frozen)} required />
            {storedIssue || issue ? <p role="status" className="mote-conversation__issue">{issue || storedIssue}</p> : null}
          </div>
          <footer className="mote-handson-create__actions">
            <Button type="button" onClick={onClose}>关闭</Button>
            {frozen ? <Button type="button" disabled={Boolean(busy)} onClick={() => void run('check')}>{busy === 'check' ? '检查中…' : '检查状态'}</Button> : null}
            <Button type="submit" variant="primary" disabled={Boolean(busy) || (!frozen && !ready)}>
              {busy === 'submit' ? '正在提交…' : frozen ? '继续提交' : '启动 Agent'}
            </Button>
          </footer>
        </form>
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
