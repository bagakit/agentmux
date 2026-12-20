import { isKnownAgentTime, projectAgentTimelineTimes } from '@agentmux/core/agent-time'
import { agentInteractionActiveRequest, type AgentMuxClient, type AgentMuxAgentSession, type AgentMuxRpcServiceOptions, type AgentSessionDirectoryEntry } from '@agentmux/core'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import type { AgentMuxAgentPresentation } from '@agentmux/core/control'
import { displayLabelDocument, nameTargetKey } from '@agentmux/core/spatial-graph'
import { currentAgentSemanticStatus, nativeActivitySourceConflicted } from '@agentmux/core/agent-status'
import { projectRunProcessStatus, runExitFacts } from '@agentmux/core/run-status'
import { projectConversationSummary } from '@agentmux/core/conversation'
import { resolveAgentPresentationName, firstPromptFromTimeline } from '@agentmux/client-ui/display-name'
import { launcherTimelineRecap } from '@agentmux/client-ui/conversation-recap'
import { focusRecoveryState, focusTaskPresentation } from '@agentmux/client-ui/agent-presentation'
import { focusStateMarkKind } from '@agentmux/client-ui/focus-state-mark'
import { orderFocusPresentation, resolveFocusRecentActivityHours } from '@agentmux/client-ui/focus-order'
import { configuredAgentFallbackLabel, readPresentationConfiguration, type PresentationConfiguration } from './presentation-configuration.js'
import { ScratchTopics } from './mote-resources.js'
import { SCRATCH_WORKSPACE_ID, workspaceOwnsSessionPath } from './mote-topic-model.js'
import { directoryIdentity, homeZoneId } from './mote-model.js'
import type { HostWorkspaceResources } from './workspace-resources.js'
import { withDirectory } from './folder-directory-owner.js'
import { projectAppearance } from './project-appearance.js'
import { resizeRaster } from './raster-resize.js'
import { createHostMoteAvatarRead } from './mote-avatar-read.js'

type Client = AgentMuxClient | AgentMuxHostedClient
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const emptyConfiguration = (): PresentationConfiguration => ({ workspaces: [], executors: {}, appearance: {} })
/** Original durable positions + fresh Core facts. This owner has no screen or configuration store. */
export function createHostSpatialPresentation(options: { configurationPath?: string; resources?: HostWorkspaceResources; clients(): readonly { hostId: string; client: Client }[] }): NonNullable<AgentMuxRpcServiceOptions['spatialPresentation']> {
  const topics = new ScratchTopics()
  // Share only an in-flight read. A stuck title source must neither delay status
  // nor accumulate another read or listener on every refresh.
  type TitleRead = { entries?: AgentSessionDirectoryEntry[]; issue?: string }
  const titleReads = new WeakMap<Client, TitleRead>()
  const readTitles = (client: Client): TitleRead => {
    const pending = titleReads.get(client)
    if (pending) return pending
    const read: TitleRead = {}
    titleReads.set(client, read)
    void (async () => {
      try { read.entries = await client.sessionDirectory('local') }
      catch (error) { read.issue = `Original Session titles unavailable: ${message(error)}. Refresh this directory to retry.` }
      finally { titleReads.delete(client) }
    })()
    return read
  }
  return async (input, context) => {
    const { catalog, target, imageSpaceId, presentation: requestedPresentation = true } = input
    context.signal?.throwIfAborted()
    // An independent Host may have no Agent presentation configuration. Resolve
    // Folder artwork and its local choice from the same original resource read.
    if (input.presentation === 'appearance' && catalog.spaces[0]?.kind === 'folder') {
      const { spaceId } = catalog.spaces[0]
      if (options.resources && spaceId === imageSpaceId) {
        try {
          const result = await readFolderAppearance(options.resources, catalog, context)
          if (result) return { appearance: [{ spaceId, ...result }] }
        } catch { context.signal?.throwIfAborted() }
      }
      return { appearance: [{ spaceId, issue: 'The original Folder resource or image is unconfirmed. Refresh its registration on this device.' }] }
    }
    let configuration = emptyConfiguration(), configurationIssue: string | undefined
    if (requestedPresentation !== 'titles') try {
      if (options.configurationPath) configuration = await readPresentationConfiguration(options.configurationPath)
      else configurationIssue = 'The original Workspace presentation configuration is unavailable. Original spatial references and Agent input remain available.'
    } catch (error) { configurationIssue = message(error) }
    context.signal?.throwIfAborted()
    const readAppearance = () => Promise.all(catalog.spaces.map(async space => {
      context.signal?.throwIfAborted()
      const choice = configuration.appearance.spaceObjectIcons?.[space.spaceId]
      const base = { spaceId: space.spaceId, ...(configurationIssue ? { issue: configurationIssue } : {}) }
      if (typeof choice === 'string') return { ...base, glyph: choice }
      if (choice && typeof choice === 'object' && !Array.isArray(choice)) {
        const value = choice as Record<string, unknown>
        if (value.kind === 'face') return { ...base, parts: Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) }
        const image = value.kind === 'series' ? value.image : choice
        if (image && typeof image === 'object' && !Array.isArray(image) && typeof (image as Record<string, unknown>).fileName === 'string') {
          const revision = (image as Record<string, unknown>).fileName as string
          if (imageSpaceId === space.spaceId && options.configurationPath && space.topicId) {
            try {
              const workspace = configuration.workspaces.find(value => value.id === SCRATCH_WORKSPACE_ID && value.hostId === space.hostId)
              if (workspace) {
                const read = await createHostMoteAvatarRead({ configurationPath: options.configurationPath }).read({ workspaceId: workspace.id, topicId: space.topicId, objectKey: space.spaceId })
                context.signal?.throwIfAborted()
                return { ...base, image: { dataUrl: read.image?.dataUrl ?? null, revision }, ...(read.issues.length ? { issue: read.issues.join('\n') } : {}) }
              }
            } catch (error) { context.signal?.throwIfAborted(); return { ...base, image: { dataUrl: null, revision }, issue: message(error) } }
          }
          return { ...base, image: { dataUrl: null, revision } }
        }
      }
      return { ...base, ...(space.kind === 'folder' ? { preset: 'project' } : {}) }
    }))
    if (input.presentation === 'appearance') return { appearance: await readAppearance() }
    const { graph } = input
    const names = displayLabelDocument(graph).labels
    const zones = new Map(catalog.zones.map(zone => [zone.zoneId, zone])), tabs = new Map(catalog.tabs.map(tab => [tab.tabId, tab]))
    const spaces = new Map(catalog.spaces.map(space => [space.spaceId, space]))
    type ObjectPresentation = { group: NonNullable<AgentMuxAgentPresentation['projectGroup']>; issue?: string }
    const objectReads = new Map<string, Promise<ObjectPresentation | undefined>>()
    const objectForZone = (zoneId: string): Promise<ObjectPresentation | undefined> => {
      const zone = zones.get(zoneId), source = graph.resources['zone:' + zoneId]
      if (!zone?.hostId || !source || typeof source !== 'object' || Array.isArray(source)
        || (source.contentKind !== 'topic' && source.contentKind !== 'mote') || source.workspaceId !== zone.workspaceId
        || typeof source.topicId !== 'string' || typeof source.spaceId !== 'string') return Promise.resolve(undefined)
      const objectHostId = zone.hostId, contentId = source.spaceId, topicId = source.topicId
      const key = JSON.stringify([objectHostId, zone.workspaceId, contentId, topicId])
      const previous = objectReads.get(key)
      if (previous) return previous
      const read = (async (): Promise<ObjectPresentation | undefined> => {
        const original = spaces.get(contentId)
        if (original && original.hostId === objectHostId && original.topicId === topicId) return { group: {
          key: original.spaceId, projectId: original.spaceId, hostId: original.hostId, name: original.name, spaceId: original.spaceId } }
        const group = { key: contentId, projectId: contentId, hostId: objectHostId, name: '名称未确认的 Topic', spaceId: null }
        const workspace = configuration.workspaces.find(value => value.id === zone.workspaceId && value.hostId === objectHostId)
        try {
          const copy = workspace ? await topics.readDisplayCopy(workspace, topicId) : null
          context.signal?.throwIfAborted()
          if (!copy?.identityDirectoryPath || directoryIdentity(objectHostId, copy.identityDirectoryPath) !== contentId) {
            return { group, issue: copy?.readError ?? 'The original Topic name and directory identity are unconfirmed. Refresh this same directory; its workface is retained.' }
          }
          return { group: { ...group, name: copy.title }, ...(copy.readError ? { issue: copy.readError } : {}) }
        } catch (error) { context.signal?.throwIfAborted(); return { group, issue: message(error) } }
      })()
      objectReads.set(key, read)
      return read
    }
    type Subject = { hostId: string | null; agentSessionId: string; regions: typeof catalog.regions; local?: AgentMuxAgentSession }
    const bySession = new Map<string, Subject>()
    const namedHosts = new Map<string, Set<string | null>>()
    if (Object.keys(names).length) for (const region of graph.regions) {
      const id = region.agentSessionId
      if (!id || !names[nameTargetKey({ kind: 'agent-session', id })]) continue
      const hosts = namedHosts.get(id) ?? new Set()
      hosts.add(region.execution?.hostId ?? null)
      namedHosts.set(id, hosts)
    }
    const placed = (hostId: string | null, agentSessionId: string) => {
      const key = JSON.stringify([hostId, agentSessionId]), original = bySession.get(key)
      if (original) return original
      const subject: Subject = { hostId, agentSessionId, regions: [] }
      bySession.set(key, subject)
      namedHosts.get(agentSessionId)?.add(hostId)
      return subject
    }
    for (const region of catalog.regions) if (region.agentSessionId) placed(region.execution?.hostId ?? null, region.agentSessionId).regions.push(region)
    const labelFor = (id: string) => (namedHosts.get(id)?.size ?? 0) <= 1 ? names[nameTargetKey({ kind: 'agent-session', id })] : undefined
    // Resolve retained names from the same graph as the routes. The inventory,
    // retired Session history and presentation files belong to later reads.
    if (requestedPresentation === 'titles') {
      const spacesByZone = new Map<string, string | null>()
      for (const { zoneId, spaceId } of catalog.bindings) {
        spacesByZone.set(zoneId, spacesByZone.has(zoneId) ? null : spaceId)
      }
      const agentPresentation: AgentMuxAgentPresentation[] = []
      for (const { hostId, agentSessionId, regions } of bySession.values()) {
        const placements = regions.map(region => tabs.get(region.tabId)).filter(tab => tab !== undefined)
        const tabNames = new Set(placements.map(tab => tab.name?.trim()).filter(Boolean))
        const fallback = tabNames.size === 1 ? [...tabNames][0] : undefined
        const durableLabel = labelFor(agentSessionId)
        if (!durableLabel?.value && !fallback) continue
        const title = resolveAgentPresentationName({ durableLabel, fallback: fallback ?? '' })
        const ids = new Set(placements.map(tab => tab.zoneId && spacesByZone.get(tab.zoneId)))
        const ownerId = ids.size === 1 && [...ids][0]
        const owner = ownerId ? spaces.get(ownerId) : undefined
        const workspaceIds = new Set(placements.map(tab => tab.workspaceId))
        const workspaceId = owner?.kind === 'folder' && workspaceIds.size === 1 ? [...workspaceIds][0] : undefined
        const projectGroup = owner && { key: workspaceId ? JSON.stringify([owner.hostId, workspaceId]) : owner.spaceId,
          projectId: owner.projectId ?? workspaceId ?? owner.spaceId, hostId: owner.hostId, name: owner.name, spaceId: owner.spaceId }
        agentPresentation.push({ hostId, agentSessionId, ...title, ...(projectGroup ? { projectGroup } : {}),
          project: owner?.name ?? 'Project unconfirmed', providerId: '', detail: '', group: 'unknown', state: 'unknown',
          stateMark: 'unknown', presenceUnknown: true, recap: null })
      }
      return { agentPresentation }
    }
    const clients = options.clients()
    let titles: TitleRead | undefined
    const unnamed = new Map<string, AgentMuxAgentPresentation>()
    // The complete Focus directory includes original unplaced local Sessions.
    // A scoped Space/Tab read never discovers or reads these unrelated histories.
    if (Object.keys(target).length === 0) {
      const local = clients.filter(route => route.hostId === 'local')
      if (local.length === 1) try {
        const inventory = await local[0]!.client.readAgentSessions()
        context.signal?.throwIfAborted()
        // Keep the inventoried binding for this read. statusAgent must still confirm that same Run.
        for (const session of inventory) if (session.hostId === 'local') placed('local', session.agentSessionId).local = session
        if (requestedPresentation === 'status' && inventory.some(session => session.hostId === 'local' && !labelFor(session.agentSessionId)?.value))
          titles = readTitles(local[0]!.client)
      } catch (error) { configurationIssue = [configurationIssue, message(error)].filter(Boolean).join('\n') }
    }
    const agentPresentation = await Promise.all([...bySession.values()].map(async ({ hostId, agentSessionId, regions, local }) => {
      context.signal?.throwIfAborted()
      const routes = hostId === null ? [] : clients.filter(route => route.hostId === hostId)
      const client = routes.length === 1 ? routes[0]!.client : undefined
      let session: AgentMuxAgentSession | null = null, issue: string | undefined
      try {
        if (client) session = local ?? await client.readAgentSession(agentSessionId)
        if (!client || !session || session.agentSessionId !== agentSessionId || session.hostId !== 'local' && session.hostId !== hostId) {
          session = null; issue = 'The original execution Host observation is unconfirmed. Original positions and Session identity are retained; reconnect its exact Host.'
        }
      } catch (error) { issue = message(error) }
      context.signal?.throwIfAborted()
      const known = session
      const [observed, conversation] = await Promise.allSettled([
        client && known ? client.statusAgent(agentSessionId) : Promise.resolve(null),
        client && known && requestedPresentation !== 'status' ? client.sessionTimeline(agentSessionId, { processDetails: 'deferred' }) : Promise.resolve(undefined)
      ])
      context.signal?.throwIfAborted()
      const status = observed.status === 'fulfilled' ? observed.value : null
      if (observed.status === 'rejected') issue = message(observed.reason)
      const exact = status?.session.agentSessionId === agentSessionId && status.session.hostId === known?.hostId
        && status.session.run.runId === known?.run.runId ? status : null
      if (status && !exact) issue = 'The original Session changed during this observation. Its directory and input remain available; refresh this same Session.'
      const original = exact?.session ?? known
      const conflicted = original && nativeActivitySourceConflicted(original)
      const captured = conversation.status === 'fulfilled' ? conversation.value : undefined
      const preview = original && captured?.agentSessionId === agentSessionId &&
        (captured.sourceHostId === undefined || captured.sourceHostId === original.hostId) ? captured : undefined
      if (captured && !preview) issue = [issue, 'The conversation belongs to another source. Refresh the original Session.'].filter(Boolean).join('\n')
      // Keep process positions and activity evidence in this local summary only.
      const timeline = preview && { ...preview, items: preview.items.map(item => item.kind === 'captured' ? item.item : item) }
      if (conversation.status === 'rejected') issue = [issue, message(conversation.reason)].filter(Boolean).join('\n')
      const resource = original ? configuration.workspaces.find(workspace => workspaceOwnsSessionPath(workspace, { ...original, hostId: hostId! })) : undefined
      const ownerZoneIds = new Set(regions.flatMap(region => {
        const zoneId = tabs.get(region.tabId)?.zoneId
        return zoneId ? [zoneId] : []
      }))
      const ownerSpaces = [...new Set(catalog.bindings.filter(binding => ownerZoneIds.has(binding.zoneId)).map(binding => binding.spaceId))]
        .flatMap(id => spaces.get(id) ? [spaces.get(id)!] : [])
      const objects = [...new Map((await Promise.all([...ownerZoneIds].map(objectForZone))).flatMap(value => value ? [[value.group.key, value] as const] : [])).values()]
      context.signal?.throwIfAborted()
      const originalObject = objects.length === 1 ? objects[0] : undefined
      if (originalObject?.issue) issue = [issue, originalObject.issue].filter(Boolean).join('\n')
      // A unique durable object binding survives unavailable execution metadata.
      // Do not collapse Topics/Motes into their shared Scratch resource or select a first placement.
      const objectOwner = ownerSpaces.length === 1 && (ownerSpaces[0]!.kind === 'topic' || ownerSpaces[0]!.kind === 'mote') ? ownerSpaces[0] : undefined
      const project = objects.length > 1 ? '对象归属未确认' : originalObject?.group.name ?? objectOwner?.name ?? resource?.name ?? (ownerSpaces.length === 1 ? ownerSpaces[0]!.name : 'Project unconfirmed')
      const statusFact = exact ? exact.run.state === 'running' ? currentAgentSemanticStatus(exact.session.semanticStatus, exact.session)
        ?? projectRunProcessStatus({ state: exact.run.state, source: 'run-process', observedAt: exact.run.observedAt, ...runExitFacts(exact.run) })
        : projectRunProcessStatus({ state: exact.run.state, source: 'run-process', observedAt: exact.run.observedAt, ...runExitFacts(exact.run) })
        : { state: 'disconnected' as const, source: 'run-process' as const, observedAt: 0 }
      const records = timeline ? projectConversationSummary({ agentSessionId, timeline }) : []
      const latest = records.filter(record => record.role === 'message' || record.role === 'observation').at(-1)
      const latestItem = timeline?.items.filter(item => item.kind !== 'lifecycle').at(-1)
      const result = Boolean(!conflicted && latest && (latest.role === 'observation' || latest.author?.kind === 'agent') && latest.rawId === latestItem?.id
        && latest.original.kind === 'captured' && latest.original.item.status === 'complete' &&
        (!latest.original.item.turnOutcome || latest.original.item.turnOutcome.status === 'completed') && latest.content.trim())
      const facts = { kind: 'agent' as const, status: statusFact, processState: exact?.run.state ?? 'interrupted' as const,
        runUnobserved: !exact, pendingInteraction: original ? agentInteractionActiveRequest(original.pendingInteraction) : undefined,
        currentActivity: original?.currentActivity, semanticStatus: original?.semanticStatus, retainedTaskIdle: original?.retainedTaskIdle }
      const presentation = focusTaskPresentation(facts, exact?.observation, result)
      const recovery = original ? focusRecoveryState(agentSessionId, original.run.runId, facts.processState, !exact, original.continuity) : undefined
      const recap = launcherTimelineRecap(records)
      const projectRoot = resource ? configuration.workspaces.find(workspace => workspace.hostId === resource.hostId && workspace.path === (resource.repoPath ?? resource.path)) ?? resource : undefined
      const boundOwner = objectOwner ?? (!projectRoot && ownerSpaces.length === 1 ? ownerSpaces[0] : undefined)
      const projectGroup = objects.length > 1 ? undefined : originalObject?.group ?? (boundOwner ? { key: boundOwner.spaceId, projectId: boundOwner.projectId ?? boundOwner.spaceId,
        hostId: boundOwner.hostId, name: boundOwner.name, spaceId: boundOwner.spaceId }
        : projectRoot ? { key: JSON.stringify([projectRoot.hostId, projectRoot.id]), projectId: projectRoot.id, hostId: projectRoot.hostId, name: projectRoot.name, spaceId: directoryIdentity(projectRoot.hostId, projectRoot.repoPath ?? projectRoot.path) } : undefined)
      const now = Date.now()
      const lastActivityAt = original && !conflicted ? Math.max(
        projectAgentTimelineTimes(original, timeline, original.semanticStatus, now).lastActivityAt ?? 0,
        isKnownAgentTime(original.retainedTaskActivityAt, now) ? original.retainedTaskActivityAt : 0,
        isKnownAgentTime(original.retainedTaskCompletedAt, now) ? original.retainedTaskCompletedAt : 0
      ) || null : null
      const executor = original ? configuration.executors[original.executorId] : undefined
      const avatar = executor?.avatar ?? (original ? configuration.appearance.agentAvatars?.[original.executorId] : undefined)
      const durableLabel = labelFor(agentSessionId)
      const retainedNames = [...new Set(regions.flatMap(region => tabs.get(region.tabId)?.name ? [tabs.get(region.tabId)!.name!] : []))]
      const fallback = original ? configuredAgentFallbackLabel(configuration, { ...original, hostId: hostId! }, projectGroup?.name)
        : retainedNames.length === 1 ? retainedNames[0]! : '会话信息未确认'
      const { name, nameSource } = resolveAgentPresentationName({ durableLabel, firstPrompt: firstPromptFromTimeline(timeline), fallback })
      const row = { hostId, agentSessionId, name, ...(nameSource ? { nameSource } : {}),
        project, detail: issue ?? statusFact.detail ?? recap?.text ?? presentation.stateLabel, group: presentation.bucket,
        state: presentation.state, providerId: original?.providerId ?? '', recap: recap ? { text: recap.text, source: recap.source } : null,
        stateLabel: presentation.stateLabel, ...(recovery ? { recovery } : {}), presenceUnknown: !exact, lastActivityAt,
        stateMark: focusStateMarkKind({ ...presentation, activitySemantic: exact?.observation.semantic, runUnobserved: !exact, processState: exact?.run.state }),
        ...(avatar ? { avatar } : {}), ...(projectGroup ? { projectGroup } : {}) }
      if (titles && local && nameSource === 'fallback') unnamed.set(agentSessionId, row)
      return row
    }))
    context.signal?.throwIfAborted()
    const motePresentation = await Promise.all(catalog.spaces.filter(space => space.kind === 'mote').map(async space => {
      const workspace = configuration.workspaces.find(value => value.id === SCRATCH_WORKSPACE_ID && value.hostId === space.hostId)
      const home = catalog.zones.find(zone => zone.zoneId === homeZoneId(space.spaceId) && zone.workspaceId === workspace?.id && zone.hostId === workspace.hostId)
      const content = workspace && home ? { zoneId: home.zoneId, hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path } : null
      try {
        const topic = workspace && space.topicId ? await topics.read(workspace, space.topicId) : null
        context.signal?.throwIfAborted()
        const quickMode = topic?.quickMode ?? { status: 'unconfirmed' as const, message: 'The original MOTE.md preferences are unconfirmed. Original conversations and manual navigation remain available.' }
        const saved = quickMode.status === 'saved' ? quickMode.defaults.conversation : undefined
        const region = saved && catalog.regions.find(region => region.regionId === saved.regionId && region.tabId === saved.tabId)
        const confirmed = saved && region?.agentSessionId === saved.sessionId && (!region.execution || region.execution.hostId === saved.hostId)
          && catalog.locations.some(location => location.spaceId === space.spaceId && location.displayWorkspaceId === saved.displayWorkspaceId
            && location.groupId === saved.groupId && location.tabId === saved.tabId && location.regionId === saved.regionId)
        return { spaceId: space.spaceId, quickMode, content,
          conversation: confirmed ? saved : null, ...(saved && !confirmed ? { issue: 'The saved default conversation is unconfirmed at its original location. Keep its original reference and refresh the same Mote.' } : {}) }
      } catch (error) { context.signal?.throwIfAborted(); return { spaceId: space.spaceId, content, quickMode: { status: 'unconfirmed' as const, message: message(error) }, conversation: null, issue: message(error) } }
    }))
    context.signal?.throwIfAborted()
    const appearance = await readAppearance()
    context.signal?.throwIfAborted()
    // Only enhance confirmed local identities, never discover members or infer Run state from this directory.
    for (const entry of titles?.entries ?? []) {
      if (entry.hostId !== 'local' || entry.state !== 'active' || !entry.promptTitle) continue
      const row = unnamed.get(entry.agentSessionId)
      if (row) Object.assign(row, resolveAgentPresentationName({ promptTitle: entry.promptTitle, fallback: row.name }))
    }
    if (titles?.issue) for (const row of unnamed.values()) row.detail = [row.detail, titles.issue].join('\n')
    return { agentPresentation: orderFocusPresentation(agentPresentation, resolveFocusRecentActivityHours(configuration.focus?.recentActivityHours) * 3_600_000), motePresentation, appearance }
  }
}

/** A Space can group worktrees or link other Zones. Only a confirmed local
 * workspace rooted at this exact project can authorize reading its contents. */
async function readFolderAppearance(resources: HostWorkspaceResources, catalog: import('@agentmux/core').AgentMuxSpaceCatalog,
  context: import('@agentmux/core').AgentMuxRpcCallContext) {
  const space = catalog.spaces[0]
  if (catalog.spaces.length !== 1 || !space || space.issue || space.hostId !== 'local') return
  const root = space.directoryPath
  const matches = catalog.zones.filter(zone => !zone.issue && zone.hostId === 'local' && zone.kind === 'directory' &&
    zone.workspaceId !== SCRATCH_WORKSPACE_ID && zone.directoryPath === root)
  const zone = matches[0]
  if (matches.length !== 1 || !zone || !catalog.bindings.some(b => b.spaceId === space.spaceId && b.zoneId === zone.zoneId)) return
  const original = async () => {
    context.signal?.throwIfAborted()
    const { complete, workspaces, selectedFolder, selectedIcon } = await resources.read(zone.workspaceId, space.spaceId)
    const matching = workspaces.filter(item => item.id === zone.workspaceId)
    const workspace = matching[0]
    if (!complete || matching.length !== 1 || !workspace || workspace.hostId !== 'local' || workspace.closeout ||
        workspace.path !== root || (workspace.repoPath ?? workspace.path) !== root ||
        selectedFolder && (selectedFolder.spaceId !== space.spaceId || selectedFolder.zoneId !== zone.zoneId)) return
    return { witness: selectedFolder?.directory.witness, selectedIcon }
  }
  const resource = await original()
  if (!resource) return
  if (typeof resource.selectedIcon === 'string') return { glyph: resource.selectedIcon }
  if (resource.selectedIcon !== undefined) return
  return await withDirectory(root, context, async (directory, current) => {
    const same = ({ witness }: typeof resource) => !witness || witness.realPath === directory.realPath &&
      witness.device === directory.device && witness.inode === directory.inode
    if (!same(resource)) return
    const appearance = await projectAppearance(directory.realPath, resizeRaster, undefined, context.signal)
    const latest = await original()
    if (!latest || latest.selectedIcon !== undefined || !!latest.witness !== !!resource.witness || !same(latest)) return
    await current()
    return { preset: appearance.kind, image: { dataUrl: appearance.icon } }
  })
}
