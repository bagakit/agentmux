import { useRef, useState } from 'react'
import { supportsAgentDerivedActionSources } from '@agentmux/core/agent-derived-actions'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { FocusContext } from '../lib/focus-context'
import type { FocusScanLane } from '../lib/focus-collection-lanes'
import { FOCUS_GROUP_TASKS, focusGroupProjectKey, focusGroupTaskPrompt, focusGroupTaskScopeKey } from '../lib/focus-group-task'
import { moteTaskPacketKey } from '../lib/mote-task-packet'
import { openFocusGroupAgentLauncher, type FocusGroupLauncher } from '../lib/focus-group-launcher'
import { useAppStore } from '../store'
import { MoteTaskAction, type MoteTaskRecipient } from './MoteTaskAction'
import { SelectionField } from './SelectionField'
import { focusContextIdentityKey } from '../lib/focus-context-identity'
import { focusGroupTaskReference } from '../lib/focus-group-reference'

const taskIcons = { organize: 'object.list', analyze: 'action.inspect', learn: 'object.notebook' } as const

/** The menu owns one retained discussion. It consumes loaded members, not a second directory. */
export function FocusGroupDiscussion({ lane, contexts, selection, active, container }: {
  lane: FocusScanLane; contexts: readonly FocusContext[]
  selection?: ReadonlySet<string> | undefined
  active: boolean; container: HTMLElement | null
}) {
  const workspaces = useAppStore(state => state.config?.workspaces)
  const hosts = useAppStore(state => state.config?.hosts)
  const customActions = useAppStore(state => state.config?.agentDerivedActions?.actions)
  const [choice, setChoice] = useState<{ scopeKey: string; projectKey: string } | null>(null)
  const prepared = useRef(new Map<string, { target: FocusGroupLauncher; projectKey: string }>())
  const original = useRef<{
    active: boolean; restricted: boolean; laneId: string; hostId: string; scopeKey: string;
    project: (NonNullable<typeof workspaces>)[number] | undefined;
    members: FocusScanLane['contextRefs']; reference: ReturnType<typeof focusGroupTaskReference> | Error;
    actions: typeof customActions
  } | null>(null)
  const projects = active ? (workspaces ?? []).filter(project => project.id !== SCRATCH_WORKSPACE_ID && !project.closeout) : []
  if (active && (!original.current?.active || original.current.laneId !== lane.id || original.current.hostId !== lane.hostId)) {
    const contextRefs = selection?.size ? lane.contextRefs.filter(reference => selection.has(focusContextIdentityKey(reference.hostId, reference.id))) : lane.contextRefs
    const scoped = contextRefs === lane.contextRefs ? lane : { ...lane, contextRefs }
    const resources = [...workspaces ?? [], ...contexts.flatMap(context => context.workspace ? [context.workspace] : [])]
    let reference: ReturnType<typeof focusGroupTaskReference> | Error
    try { reference = focusGroupTaskReference(scoped, resources) }
    catch (error) { reference = error instanceof Error ? error : new Error(String(error)) }
    original.current = { active, restricted: Boolean(selection?.size), laneId: lane.id, hostId: lane.hostId,
      scopeKey: focusGroupTaskScopeKey(scoped, resources), members: contextRefs, reference, actions: customActions,
      project: lane.collection ? undefined : projects.find(project => project.id === lane.projectId && project.hostId === lane.hostId) }
  }
  const source = original.current
  if (!source) return null
  if (!active) source.active = false
  const { scopeKey, project: exactProject } = source
  const sourceCount = source.members.length
  const currentMembers = active ? new Set(lane.contextRefs.map(reference => focusContextIdentityKey(reference.hostId, reference.id))) : null
  const sourceChanged = currentMembers !== null && ((!source.restricted && sourceCount !== lane.contextRefs.length) || source.members.some(reference =>
    !currentMembers.has(focusContextIdentityKey(reference.hostId, reference.id))))
  const selectedKey = exactProject ? focusGroupProjectKey(exactProject) : choice?.scopeKey === scopeKey ? choice.projectKey : ''
  const project = exactProject ?? projects.find(project => focusGroupProjectKey(project) === selectedKey)
  const projectLocation = ({ hostId, path }: typeof projects[number]) => `${hosts?.find(host => host.id === hostId)?.label ?? hostId} · ${path}`
  const packet = (prompt: string) => {
    if (source.reference instanceof Error) throw source.reference
    return { prompt, focusTask: source.reference }
  }
  return <MoteTaskAction scopeKey={scopeKey} orientation="vertical" active={active && !sourceChanged} portalContainer={container} sourceCount={sourceCount} sourceChanged={sourceChanged}
    actions={!active || sourceCount === 0 || sourceChanged ? [] : [...FOCUS_GROUP_TASKS.map(action => ({ ...action, icon: taskIcons[action.id],
      previewPrompt: (recipient: MoteTaskRecipient) => focusGroupTaskPrompt(action.id, recipient),
      createTask: async (recipient: MoteTaskRecipient) => packet(focusGroupTaskPrompt(action.id, recipient)) })),
      ...(source.actions ?? []).filter(action => action.base === 'new-agent' && supportsAgentDerivedActionSources(action, sourceCount)).map(action => ({
        id: `custom:${action.id}`, label: action.label, icon: 'action.derived-action' as const, executorId: action.executorId,
        previewPrompt: () => action.instruction,
        createTask: async () => packet(action.instruction)
      }))]}
    newAgent={{ key: selectedKey || JSON.stringify(['unselected-project', scopeKey]), label: '新 Agent',
      details: <div className="focus-group-discussion__project">{exactProject ? <div className="focus-group-discussion__destination" role="group" aria-label="Launcher destination">
        <strong>{exactProject.name}</strong><small>{projectLocation(exactProject)}</small>
      </div> : <SelectionField label="Project for new Agent" value={selectedKey} menuContainer={container}
        options={projects.map(project => ({ value: focusGroupProjectKey(project), label: project.name, description: projectLocation(project) }))}
        missingOptionLabel="Choose a project" missingOptionDescription="Choose the exact project and Host for this new Agent."
        onValueChange={projectKey => setChoice({ scopeKey, projectKey })} />}
        <small>The task opens in this project’s Launcher. Choose an Executor there to start.</small></div>,
      onTask(prompt, current, focusTask, executorId) {
        if (!project) throw new Error('Choose the exact project for this new Agent. Nothing was started; the group and its task are kept.')
        const target = openFocusGroupAgentLauncher(project, prompt, current, focusTask, executorId)
        if (target) prepared.current.set(moteTaskPacketKey(prompt, focusTask), { target, projectKey: focusGroupProjectKey(project) })
      },
      onOpen(prompt, focusTask) {
        const original = prepared.current.get(moteTaskPacketKey(prompt, focusTask)), target = original?.target, state = useAppStore.getState()
        const tab = target ? state.tabs[target.tabId] : undefined
        const resources = state.config?.workspaces.filter(workspace => workspace.id === target?.workspaceId) ?? []
        if (!target || !tab?.regions[target.regionId] || tab.workspaceId !== target.workspaceId || resources.length !== 1 || focusGroupProjectKey(resources[0]!) !== original?.projectKey) {
          state.reportError(new Error('The original project Launcher is no longer open. Its task was not sent again; use the original project to review it.'))
          return
        }
        state.focusRegion(target.workspaceId, target.tabId, target.regionId, 'navigation', target.groupId)
        state.setMainSurface('workbench')
      }
    }} />
}
