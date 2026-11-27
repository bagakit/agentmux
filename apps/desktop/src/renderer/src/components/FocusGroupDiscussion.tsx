import { useRef, useState } from 'react'
import { supportsAgentDerivedActionSources } from '@agentmux/core/agent-derived-actions'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { FocusContext } from '../lib/focus-context'
import type { FocusScanLane } from '../lib/focus-collection-lanes'
import { FOCUS_GROUP_TASKS, focusGroupProjectKey, focusGroupTask, focusGroupTaskPrompt, focusGroupTaskScopeKey } from '../lib/focus-group-task'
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
  const projects = (workspaces ?? []).filter(project => project.id !== SCRATCH_WORKSPACE_ID && !project.closeout)
  const exactProject = !lane.collection ? projects.find(project => project.id === lane.projectId && project.hostId === lane.hostId) : undefined
  const original = useRef<{ active: boolean; restricted: boolean; lane: FocusScanLane; contexts: readonly FocusContext[]; actions: typeof customActions } | null>(null)
  if (!original.current || active && (!original.current.active || original.current.lane.id !== lane.id || original.current.lane.hostId !== lane.hostId)) {
    const contextRefs = selection?.size ? lane.contextRefs.filter(reference => selection.has(focusContextIdentityKey(reference.hostId, reference.id))) : lane.contextRefs
    original.current = { active, restricted: Boolean(selection?.size), lane: contextRefs === lane.contextRefs ? lane : { ...lane, contextRefs }, contexts, actions: customActions }
  }
  const source = original.current!
  if (!active) source.active = false
  const resources = [...workspaces ?? [], ...source.contexts.flatMap(context => context.workspace ? [context.workspace] : [])]
  const scopeKey = focusGroupTaskScopeKey(source.lane, resources)
  const sourceCount = source.lane.contextRefs.length
  const currentMembers = active ? new Set(lane.contextRefs.map(reference => focusContextIdentityKey(reference.hostId, reference.id))) : null
  const sourceChanged = currentMembers !== null && ((!source.restricted && sourceCount !== lane.contextRefs.length) || source.lane.contextRefs.some(reference =>
    !currentMembers.has(focusContextIdentityKey(reference.hostId, reference.id))))
  const [choice, setChoice] = useState<{ scopeKey: string; projectKey: string } | null>(null)
  const selectedKey = exactProject ? focusGroupProjectKey(exactProject) : choice?.scopeKey === scopeKey ? choice.projectKey : ''
  const project = projects.find(project => focusGroupProjectKey(project) === selectedKey)
  const projectLocation = ({ hostId, path }: typeof projects[number]) => `${hosts?.find(host => host.id === hostId)?.label ?? hostId} · ${path}`
  const prepared = useRef(new Map<string, { target: FocusGroupLauncher; projectKey: string }>())
  return <MoteTaskAction scopeKey={scopeKey} orientation="vertical" active={active && !sourceChanged} portalContainer={container} sourceCount={sourceCount} sourceChanged={sourceChanged}
    actions={sourceCount === 0 || sourceChanged ? [] : [...FOCUS_GROUP_TASKS.map(action => ({ ...action, icon: taskIcons[action.id],
      previewPrompt: (recipient: MoteTaskRecipient) => focusGroupTaskPrompt(action.id, recipient),
      createTask: async (recipient: MoteTaskRecipient) => focusGroupTask(action.id, source.lane, resources, recipient) })),
      ...(source.actions ?? []).filter(action => action.base === 'new-agent' && supportsAgentDerivedActionSources(action, sourceCount)).map(action => ({
        id: `custom:${action.id}`, label: action.label, icon: 'action.derived-action' as const, executorId: action.executorId,
        previewPrompt: () => action.instruction,
        createTask: async () => ({ prompt: action.instruction, focusTask: focusGroupTaskReference(source.lane, resources) })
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
