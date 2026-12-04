import { useMemo, useRef, useState } from 'react'
import { supportsAgentDerivedActionSources } from '@agentmux/core/agent-derived-actions'
import { parseFocusTaskReference, type AgentMuxFocusContextReference } from '@agentmux/core/focus-control'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { FocusContext } from '../lib/focus-context'
import type { FocusScanLane } from '../lib/focus-collection-lanes'
import { FOCUS_GROUP_TASKS, focusGroupProjectKey, focusGroupTaskPrompt, focusGroupTaskScopeKey } from '../lib/focus-group-task'
import { FocusGroupLauncherRefused, openFocusGroupAgentLauncher } from '../lib/focus-group-launcher'
import { useAppStore } from '../store'
import { MoteTaskAction, type MoteTaskRecipient } from './MoteTaskAction'
import { SelectionField } from './SelectionField'
import { focusContextIdentityKey } from '../lib/focus-context-identity'
import { focusGroupTaskReference } from '../lib/focus-group-reference'

/** The menu owns one retained discussion. It consumes loaded members, not a second directory. */
export function FocusGroupDiscussion({ active, container, ...input }: {
  active: boolean; container: HTMLElement | null
} & ({ lane: FocusScanLane; contexts: readonly FocusContext[]; selection?: Pick<ReadonlySet<string>, 'size' | 'has'> }
  | { references: readonly AgentMuxFocusContextReference[] })) {
  const lane = 'lane' in input ? input.lane : undefined
  const laneMembers = lane?.contextRefs
  const workspaces = useAppStore(state => state.config?.workspaces)
  const hosts = useAppStore(state => state.config?.hosts)
  const customActions = useAppStore(state => state.config?.agentDerivedActions?.actions)
  const [choice, setChoice] = useState<{ scopeKey: string; projectKey: string } | null>(null)
  const original = useRef<{
    active: boolean; restricted: boolean; laneId?: string | undefined; hostId?: string | undefined; scopeKey: string;
    project: (NonNullable<typeof workspaces>)[number] | undefined;
    members: FocusScanLane['contextRefs']; sourceCount: number; reference: ReturnType<typeof focusGroupTaskReference> | Error;
    actions: typeof customActions
  } | null>(null)
  const projects = active ? (workspaces ?? []).filter(project => project.id !== SCRATCH_WORKSPACE_ID && !project.closeout) : []
  if (active && (!original.current?.active || original.current.laneId !== lane?.id || original.current.hostId !== lane?.hostId)) {
    if ('references' in input) {
      const task = { scope: { kind: 'selection' as const }, selection: { kind: 'members' as const, references: input.references } }
      original.current = { active, restricted: true, scopeKey: JSON.stringify(task), members: [],
        sourceCount: input.references.length, reference: readReference(() => parseFocusTaskReference(task)), actions: customActions, project: undefined }
    } else {
      const { lane, selection, contexts } = input
      const contextRefs = selection?.size ? lane.contextRefs.filter(reference => selection.has(focusContextIdentityKey(reference.hostId, reference.id))) : lane.contextRefs
      const scoped = contextRefs === lane.contextRefs ? lane : { ...lane, contextRefs }
      const resources = [...workspaces ?? [], ...contexts.flatMap(context => context.workspace ? [context.workspace] : [])]
      original.current = { active, restricted: Boolean(selection?.size), laneId: lane.id, hostId: lane.hostId,
        scopeKey: focusGroupTaskScopeKey(scoped, resources), members: contextRefs, sourceCount: contextRefs.length,
        reference: readReference(() => focusGroupTaskReference(scoped, resources)), actions: customActions,
        project: lane.collection ? undefined : projects.find(project => project.id === lane.projectId && project.hostId === lane.hostId) }
    }
  }
  const source = original.current
  const sourceChanged = useMemo(() => {
    if (!active || !source || !laneMembers) return false
    if (!source.restricted && source.members.length !== laneMembers.length) return true
    if (source.members === laneMembers) return false
    const members = new Set(laneMembers.map(reference => focusContextIdentityKey(reference.hostId, reference.id)))
    return source.members.some(reference => !members.has(focusContextIdentityKey(reference.hostId, reference.id)))
  }, [active, source, laneMembers])
  if (!source) return null
  if (!active) source.active = false
  const { scopeKey, project: exactProject } = source
  const { sourceCount } = source
  const selectedKey = exactProject ? focusGroupProjectKey(exactProject) : choice?.scopeKey === scopeKey ? choice.projectKey : ''
  const project = exactProject ?? projects.find(project => focusGroupProjectKey(project) === selectedKey)
  const projectLocation = ({ hostId, path }: typeof projects[number]) => `${hosts?.find(host => host.id === hostId)?.label ?? hostId} · ${path}`
  const packet = (prompt: string) => {
    if (source.reference instanceof Error) throw source.reference
    return { prompt, focusTask: source.reference }
  }
  return <MoteTaskAction scopeKey={scopeKey} orientation="vertical" active={active && !sourceChanged} portalContainer={container} sourceCount={sourceCount} sourceChanged={sourceChanged}
    existingAgentSources={!(source.reference instanceof Error) && source.reference.selection.kind === 'members' ? source.reference.selection.references : undefined}
    actions={!active || sourceCount === 0 || sourceChanged ? [] : [...FOCUS_GROUP_TASKS.map(action => ({ ...action,
      previewPrompt: (recipient: MoteTaskRecipient) => focusGroupTaskPrompt(action.id, recipient.kind),
      createTask: async (recipient: MoteTaskRecipient) => packet(focusGroupTaskPrompt(action.id, recipient.kind)) })),
      ...(source.actions ?? []).filter(action => action.base === 'new-agent' && supportsAgentDerivedActionSources(action, sourceCount)).map(action => ({
        id: `custom:${action.id}`, label: action.label, icon: 'action.derived-action' as const, executorId: action.executorId, allowedExecutorIds: action.allowedExecutorIds,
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
      onTask(prompt, current, focusTask, executorId, allowedExecutorIds) {
        if (!project) return { kind: 'refused', detail: 'Choose the exact project for this new Agent. Nothing was started; the group and its task are kept.' }
        try {
          const target = openFocusGroupAgentLauncher(project, prompt, current, focusTask, executorId, allowedExecutorIds)
          if (!target) return
          const projectKey = focusGroupProjectKey(project)
          return { kind: 'prepared', open() {
            const state = useAppStore.getState(), tab = state.tabs[target.tabId]
            const resources = state.config?.workspaces.filter(workspace => workspace.id === target.workspaceId) ?? []
            const groups = state.layouts[target.workspaceId]?.groups.filter(group => group.tabOrder.includes(target.tabId)) ?? []
            const group = groups.find(group => group.id === target.groupId) ?? (groups.length === 1 ? groups[0] : undefined)
            if (!tab?.regions[target.regionId] || tab.workspaceId !== target.workspaceId || !group || resources.length !== 1 || focusGroupProjectKey(resources[0]!) !== projectKey) {
              state.reportError(new Error('The original Launcher location could not be confirmed. Review the original project to find its task.'))
              return
            }
            state.focusRegion(target.workspaceId, target.tabId, target.regionId, 'navigation', group.id)
            state.setMainSurface('workbench')
          } }
        } catch (error) {
          if (error instanceof FocusGroupLauncherRefused) return { kind: 'refused', detail: error.message }
          throw error
        }
      }
    }} />
}

function readReference(read: () => ReturnType<typeof focusGroupTaskReference>) {
  try { return read() }
  catch (error) { return error instanceof Error ? error : new Error(String(error)) }
}
