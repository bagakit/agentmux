import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { mintObjectId } from '@agentmux/core/object-id'
import { focusTaskTopics, type FocusTaskTopics } from '../lib/focus-task-topics'
import { uniqueSessionPresentation } from '../lib/session-presentation'
import { parseFocusTaskReference, type AgentMuxFocusContextReference } from '@agentmux/core/focus-control'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { FocusContext } from '../lib/focus-context'
import type { FocusScanLane } from '../lib/focus-collection-lanes'
import { focusGroupProjectKey, focusGroupTaskScopeKey, sharedTaskProject } from '../lib/focus-group-task'
import { FocusGroupLauncherRefused, openFocusGroupAgentLauncher, prepareFocusTopicLauncher } from '../lib/focus-group-launcher'
import { useAppStore } from '../store'
import { AgentTaskAction, deriveTaskActions } from './AgentTaskAction'
import { FocusSourceActions, type FocusDiscussionOrigin } from './FocusAgentDerive'
import { FocusWorkspaceStage } from './FocusWorkspaceStage'
import { SelectionField } from './SelectionField'
import { focusContextIdentityKey } from '../lib/focus-context-identity'
import { focusGroupTaskReference } from '../lib/focus-group-reference'

/** The menu owns one retained discussion. It consumes loaded members, not a second directory. */
export function FocusGroupDiscussion({ active, container, origin, ...input }: {
  active: boolean; container: HTMLElement | null; origin?: FocusDiscussionOrigin
} & ({ lane: FocusScanLane; contexts: readonly FocusContext[]; selection?: Pick<ReadonlySet<string>, 'size' | 'has'> }
  | { references: readonly AgentMuxFocusContextReference[] })) {
  const lane = 'lane' in input ? input.lane : undefined
  const laneMembers = lane?.contextRefs
  const [review, setReview] = useState<{ id: string; edit: boolean } | null>(null)
  const reviewing = review !== null
  // Reopening this group's menu returns to its actions, retaining the previous task receipt.
  useLayoutEffect(() => { if (active) setReview(null) }, [active])
  const available = active || reviewing
  const workspaces = useAppStore(state => state.config?.workspaces)
  const hosts = useAppStore(state => state.config?.hosts)
  const customActions = useAppStore(state => state.config?.agentDerivedActions?.actions)
  const [choice, setChoice] = useState<{ scopeKey: string; projectKey: string } | null>(null)
  const topicRequests = useRef(new Map<string, string>())
  const original = useRef<{
    active: boolean; name: string; restricted: boolean; laneId?: string | undefined; hostId?: string | undefined; scopeKey: string;
    topics: FocusTaskTopics | undefined; collection?: boolean
    project: (NonNullable<typeof workspaces>)[number] | undefined;
    members: FocusScanLane['contextRefs']; sourceCount: number; reference: ReturnType<typeof focusGroupTaskReference> | Error;
    actions: typeof customActions
  } | null>(null)
  const projects = available ? (workspaces ?? []).filter(project => project.id !== SCRATCH_WORKSPACE_ID && !project.closeout) : []
  if (active && (!original.current?.active || original.current.laneId !== lane?.id || original.current.hostId !== lane?.hostId)) {
    if ('references' in input) {
      const task = { scope: { kind: 'selection' as const }, selection: { kind: 'members' as const, references: input.references } }
      const { sessions } = useAppStore.getState()
      const members = input.references.flatMap(reference => {
        const session = uniqueSessionPresentation(sessions, reference.contextId)
        return session?.kind === 'agent' && session.hostId === reference.hostId && session.control.hostId === reference.hostId ? [session] : []
      })
      original.current = { active, name: 'Selected Agents', restricted: true, scopeKey: JSON.stringify(task), members: [],
        sourceCount: input.references.length, reference: readReference(() => parseFocusTaskReference(task)), actions: customActions,
        topics: members.length === input.references.length ? focusTaskTopics(useAppStore.getState(), members) : undefined,
        project: members.length === input.references.length ? sharedTaskProject(projects, members) : undefined }
    } else {
      const { lane, selection, contexts } = input
      const contextRefs = selection?.size ? lane.contextRefs.filter(reference => selection.has(focusContextIdentityKey(reference.hostId, reference.id))) : lane.contextRefs
      const scoped = contextRefs === lane.contextRefs ? lane : { ...lane, contextRefs }
      const resources = [...workspaces ?? [], ...contexts.flatMap(context => context.workspace ? [context.workspace] : [])]
      const keys = new Set(contextRefs.map(ref => focusContextIdentityKey(ref.hostId, ref.id)))
      const members = lane.collection && !lane.collection.confirmed ? contexts.filter(context => keys.has(focusContextIdentityKey(context.hostId, context.id))) : []
      original.current = { active, name: lane.name, restricted: Boolean(selection?.size), laneId: lane.id, hostId: lane.hostId,
        scopeKey: focusGroupTaskScopeKey(scoped, resources), members: contextRefs, sourceCount: contextRefs.length,
        reference: readReference(() => focusGroupTaskReference(scoped, resources)), actions: customActions,
        topics: focusTaskTopics(useAppStore.getState(), members, scoped), collection: !!lane.collection?.confirmed,
        project: lane.collection ? (members.length === keys.size ? sharedTaskProject(projects, members) : undefined)
          : projects.find(project => project.id === (lane.projectWorkspaceId ?? lane.projectId) && project.hostId === lane.hostId) }
    }
  }
  const source = original.current
  const sourceChanged = useMemo(() => {
    if (!available || !source || !laneMembers) return false
    if (!source.restricted && source.members.length !== laneMembers.length) return true
    if (source.members === laneMembers) return false
    const members = new Set(laneMembers.map(reference => focusContextIdentityKey(reference.hostId, reference.id)))
    return source.members.some(reference => !members.has(focusContextIdentityKey(reference.hostId, reference.id)))
  }, [available, source, laneMembers])
  const originals = useMemo(() => {
    const reference = source?.reference
    if (!reference || reference instanceof Error || reference.selection.kind !== 'members') return undefined
    const { sessions, agentNames } = useAppStore.getState()
    const sources = reference.selection.references.map(({ hostId, contextId }) => {
      const member = uniqueSessionPresentation(sessions, contextId)
      return { hostId, agentSessionId: member?.kind === 'agent' && member.control.hostId === hostId ? member.control.agentSessionId : contextId }
    })
    const only = reference.selection.references.length === 1 ? reference.selection.references[0] : undefined
    const member = only && uniqueSessionPresentation(sessions, only.contextId)
    const single = member?.kind === 'agent' && member.hostId === only?.hostId && member.control.hostId === only.hostId
      ? { session: member, name: agentNames[member.id] ?? member.label } : undefined
    return { sources, single }
  }, [source])
  if (!source) return null
  if (!active) source.active = false
  const { scopeKey, project: exactProject } = source
  const { sourceCount } = source
  const single = origin && originals?.single && { ...originals.single, origin }
  const { topics } = source
  const topic = topics?.topics.length === 1 ? topics.topics[0] : undefined
  const selection = choice?.scopeKey === scopeKey ? choice.projectKey : ''
  const category = topics?.categories.length === 1 ? topics.categories[0] : topics?.categories.find(item => item.spaceId === selection)
  const project = topics?.workspace ?? exactProject ?? (source.collection ? undefined : projects.find(project => focusGroupProjectKey(project) === selection))
  const selectedKey = topics ? JSON.stringify([focusGroupProjectKey(topics.workspace), topic?.zoneId, category?.spaceId])
    : exactProject ? focusGroupProjectKey(exactProject) : selection
  const hasDestination = topics ? Boolean(topic || category) : Boolean(project)
  const projectLocation = ({ hostId, path }: typeof projects[number]) => `${hosts?.find(host => host.id === hostId)?.label ?? hostId} · ${path}`
  const choose = (projectKey: string) => setChoice({ scopeKey, projectKey })
  const destination = () => {
    if (topics && !topic && topics.categories.length > 1) return <SelectionField label="Collection for new Topic" value={selection}
      options={topics.categories.map(item => ({ value: item.spaceId, label: item.title, description: item.directoryPath }))}
      missingOptionLabel="Choose a Collection" missingOptionDescription="Create a Topic in one of the original Collections."
      onValueChange={choose} />
    if (topics || exactProject) {
      const host = topics && (hosts?.find(host => host.id === topics.workspace.hostId)?.label ?? topics.workspace.hostId)
      return <div className="focus-group-discussion__destination" role="group" aria-label="Launcher destination">
        <strong>{topics ? topic?.title ?? 'New Topic' : exactProject!.name}</strong>
        <small>{topics ? [host, category?.title ?? source.name].join(' · ') : projectLocation(exactProject!)}</small>
      </div>
    }
    if (source.collection) return <small>Original Collection unavailable. Check its Host and reopen this group.</small>
    return <SelectionField label="Project for new Agent" value={selection}
      options={projects.map(project => ({ value: focusGroupProjectKey(project), label: project.name, description: projectLocation(project) }))}
      missingOptionLabel="Choose a project" missingOptionDescription="Choose the exact project and Host for this new Agent."
      onValueChange={choose} />
  }
  const packet = (prompt: string) => {
    if (source.reference instanceof Error) throw source.reference
    return { prompt, focusTask: source.reference }
  }
  const close = () => setReview(null)
  return <>
    {/* Keep the original group mounted while its review is in the workspace portal. */}
    {reviewing && source.collection ? <span hidden data-focus-collection-review="" /> : null}
    <AgentTaskAction scopeKey={scopeKey} orientation="vertical" active={available && !sourceChanged} portalContainer={container}
    review={{ actionId: review?.id ?? null, edit: review?.edit === true, sourceName: source.name, trigger: origin?.trigger ?? null, close,
      open(id, edit = false) { setReview({ id, edit }); origin?.dismiss() },
      present: page => origin ? <FocusWorkspaceStage trigger={origin.trigger} onNavigateAway={close}>{page}</FocusWorkspaceStage> : page }} sourceCount={sourceCount} sourceChanged={sourceChanged}
    existingAgentSources={originals?.sources}
    actions={!available || sourceChanged && !reviewing ? [] : deriveTaskActions(source.actions ?? [], sourceCount, packet, Boolean(single))}
    newAgent={{ key: selectedKey || JSON.stringify(['unselected-project', scopeKey]), label: '新 Agent', ready: hasDestination,
      details: <div className="focus-group-discussion__project">{destination()}
        <small>{topics && !topic ? 'Prepare creates a Topic here and opens its Launcher.' : 'The task opens in the original Launcher.'} Choose an Executor there to start.</small></div>,
      async onTask({ prompt, focusTask }, current, actionId, executorId, allowedExecutorIds) {
        if (!project) return { kind: 'refused', detail: 'Choose the exact project for this new Agent. Nothing was started; the group and its task are kept.' }
        try {
          const requestKey = JSON.stringify([scopeKey, selectedKey, actionId])
          const topicId = topic?.topicId ?? (topics ? topicRequests.current.get(requestKey) ?? mintObjectId() : undefined)
          if (topicId && !topic) topicRequests.current.set(requestKey, topicId)
          const target = topics && topicId
            ? await prepareFocusTopicLauncher(topics, category, topicId, prompt, current, focusTask, executorId, allowedExecutorIds)
            : openFocusGroupAgentLauncher(project, prompt, current, focusTask, executorId, allowedExecutorIds)
          if (!target) return
          topicRequests.current.delete(requestKey)
          const projectKey = focusGroupProjectKey(project)
          return { kind: 'prepared', open() {
            const state = useAppStore.getState(), tab = state.tabs[target.tabId]
            const resources = state.config?.workspaces.filter(workspace => workspace.id === target.workspaceId) ?? []
            const groups = state.layouts[target.workspaceId]?.groups.filter(group => group.tabOrder.includes(target.tabId)) ?? []
            const group = groups.find(group => group.id === target.groupId) ?? (groups.length === 1 ? groups[0] : undefined)
            if (!tab?.regions[target.regionId] || tab.topicId !== target.topicId || tab.workspaceId !== target.workspaceId || !group || resources.length !== 1 || focusGroupProjectKey(resources[0]!) !== projectKey) {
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
    {single ? <FocusSourceActions {...single}
      container={active && !reviewing && !sourceChanged ? container : null} /> : null}</>
}

function readReference(read: () => ReturnType<typeof focusGroupTaskReference>) {
  try { return read() }
  catch (error) { return error instanceof Error ? error : new Error(String(error)) }
}
