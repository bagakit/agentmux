import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { AgentMuxError, spatialCatalog, type AgentMuxRpcResult, type AgentMuxSpatialStateStore } from '@agentmux/core'
import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { matchesHandsonAddress, sameHandsonAgent, type MoteDialogueIdentity, type MoteMainReader, type MoteMainSnapshot,
  type MoteHandsonCallContext, type MoteHandsonPort, type MoteHandsonProject, type MoteHandsonThread } from '@agentmux/core/mote-dialogue'
import type { MoteDialogueStore } from '@agentmux/core/mote-dialogue-store'

export function createHostMoteHandson(options: {
  main: MoteMainReader; spatial: AgentMuxSpatialStateStore; store: MoteDialogueStore
  authorizeRead(main: MoteMainSnapshot, context: MoteHandsonCallContext): Promise<void>
}): MoteHandsonPort {
  async function selectedMote(target: MotePreferencesTarget, context: MoteHandsonCallContext) {
    const main = await options.main.readCurrentMoteMain(target, context.signal)
    await context.assertCurrent()
    if (!main.identity) throw new AgentMuxError(main.issue ?? 'The original Mote could not be confirmed. Keep its Handson Thread.', 'MOTE_DIALOGUE_SOURCE_UNCONFIRMED')
    return { main, identity: main.identity }
  }

  async function assertProject(project: MoteHandsonProject) {
    const state = await options.spatial.read()
    if (!state) throw new AgentMuxError('The original project directory is still unavailable. Keep the original request and check its status.', 'CONTROL_UNAVAILABLE')
    const catalog = spatialCatalog(state.graph)
    const space = catalog.spaces.find(item => item.spaceId === project.spaceId)
    const zone = catalog.zones.find(item => item.zoneId === project.zoneId)
    if (space?.issue || zone?.issue) throw new AgentMuxError('The original project location is unconfirmed. Keep the original request and check its status.', 'CONTROL_UNAVAILABLE')
    if (space?.kind !== 'folder' || !space.projectId || !zone?.hostId || !zone.directoryPath ||
      !catalog.bindings.some(binding => binding.spaceId === space.spaceId && binding.zoneId === zone.zoneId) ||
      (project.groupId === null ? project.displayWorkspaceId !== zone.workspaceId :
        (project.displayWorkspaceId !== space.projectId && project.displayWorkspaceId !== zone.workspaceId) ||
          !state.graph.layouts[project.displayWorkspaceId]?.groups.some(group => group.id === project.groupId)))
      throw new AgentMuxError('The selected project or display group is unavailable. Choose another project location.', 'MOTE_HANDSON_PROJECT_UNCONFIRMED')
    if (zone.hostId !== 'local')
      throw new AgentMuxError('Open the original Mote and a Project in its own Runtime. The chosen Project belongs to another execution Host.', 'MOTE_HANDSON_PROJECT_RUNTIME_UNAVAILABLE')
  }

  return {
    async list(input, context) {
      const { main, identity } = await selectedMote(input.target, context)
      await options.authorizeRead(main, context)
      const result = await options.store.readHandson(input, identity)
      const first = input.operationId ? result.threads[0] : undefined
      if (first && (first.state === 'pending' || first.state === 'unconfirmed')) {
        const creationId = creationIdFor(identity, first.operationId)
        try {
          const original = await context.inspect(creationId)
          if (original) {
            const observed = observeProjectAgent(first.project, creationId, original)
            result.threads[0] = { ...first, agent: observed.agent ?? first.agent, address: observed.address ?? first.address, state: observed.state === 'ready' ? 'link-pending' : 'unconfirmed',
              issue: observed.state === 'ready' ? 'The project Agent is confirmed. Continue the original request to save its Thread link.' : observed.issue }
          }
        } catch (error) {
          context.signal?.throwIfAborted()
          result.threads[0] = { ...first, state: 'unconfirmed', issue: error instanceof Error && error.message.trim() ? error.message : 'The original project Agent read is unconfirmed.' }
        }
      }
      await context.assertCurrent()
      return result
    },
    async origins(input, context) {
      if (context.caller && !sameHandsonAgent(context.caller, input.agent))
        throw new AgentMuxError('An Agent may only read its own Handson Thread relations.', 'CONTROL_PERMISSION_DENIED')
      const result = await options.store.readHandson(input)
      await context.assertCurrent()
      return result
    },
    async open(input, context) {
      const { main, identity } = await selectedMote(input.target, context)
      if (context.caller && (main.status !== 'ready' || main.current?.hostId !== context.caller.hostId || main.current.sessionId !== context.caller.agentSessionId))
        throw new AgentMuxError('Only the original Main or an authorized person can start a Handson Thread for this Mote.', 'CONTROL_PERMISSION_DENIED')
      const prior = await options.store.inspectHandson(identity, input.operationId)
      if (prior && (prior.actor !== context.actor || !sameMotePreferencesTarget(prior.intent.target, input.target) ||
        input.kind === 'create' && !isDeepStrictEqual(prior.intent, input)))
        throw new AgentMuxError('This Handson operation has another original intent or author.', 'MOTE_DIALOGUE_OPERATION_CONFLICT')
      if (prior?.thread.state === 'ready' || prior?.thread.state === 'rejected') return prior.thread
      if (!prior && input.kind === 'continue') throw new AgentMuxError('The original Handson intent has not been observed. Check the original Thread or submit its original draft.', 'MOTE_DIALOGUE_SOURCE_UNCONFIRMED')

      const assertAdmission = async () => {
        await context.assertCurrent()
        if (context.caller) await options.main.assertCurrent(main, context.signal)
      }
      const admit = async () => {
        if (main.status !== 'ready') throw new AgentMuxError(main.issue ?? 'The original Mote resource could not be confirmed.', 'MOTE_DIALOGUE_SOURCE_UNCONFIRMED')
        const intent = input as Extract<typeof input, { kind: 'create' }>
        let rejection: string | null = null
        try { await assertProject(intent.project) } catch (error) {
          if (!(error instanceof AgentMuxError) || error.code !== 'MOTE_HANDSON_PROJECT_UNCONFIRMED' && error.code !== 'MOTE_HANDSON_PROJECT_RUNTIME_UNAVAILABLE') throw error
          rejection = error.message
        }
        await assertAdmission()
        return options.store.admitHandson(identity, context.actor, intent, creationIdFor(identity, intent.operationId), rejection)
      }
      const record = prior ?? await (options.main.withRole ? options.main.withRole(input.target, admit) : admit())
      const { intent, creationId } = record
      if (record.thread.state === 'ready' || record.thread.state === 'rejected') return record.thread

      let original
      try {
        // A retry reads the original creation before deciding whether to invoke it.
        original = await context.inspect(creationId)
        if (!(original?.agent || original?.outcome === 'retired' || record.thread.agent)) {
          await assertAdmission()
          original = await context.open(intent, creationId, async () => { await assertProject(intent.project); await assertAdmission() })
        }
      } catch (error) {
        context.signal?.throwIfAborted()
        return options.store.observeHandson(identity, input.operationId, { state: 'unconfirmed', address: null, agent: null,
          issue: error instanceof Error && error.message.trim() ? error.message : 'The original project Agent creation has not been confirmed.' })
      }
      return options.store.observeHandson(identity, input.operationId, observeProjectAgent(intent.project, creationId, original))
    }
  }
}

function observeProjectAgent(project: MoteHandsonProject, creationId: string, original: AgentMuxRpcResult<'agent.open'> | null): Pick<MoteHandsonThread, 'state' | 'address' | 'agent' | 'issue'> {
  const exact = original?.operationId === creationId ? original : null
  const address = exact?.to && matchesHandsonAddress(project, exact.to) ? exact.to : null
  const session = (address || exact?.to === null) && exact?.agent?.createOperationId === creationId ? exact.agent : null
  const agent = session ? { hostId: session.hostId, agentSessionId: session.agentSessionId } : null
  // The Thread commits its relationship from the confirmed original Session and placement.
  // A current Core read cannot retroactively acknowledge the original project's write.
  const ready = Boolean(address && agent && exact?.outcome === 'opened' && exact.save.layoutApplied && session?.initialPrompt === 'confirmed' &&
    !session.creationPersistence && !session.creationFailure)
  return { state: ready ? 'ready' : 'unconfirmed', address, agent,
    issue: ready ? null : exact?.issues.map(item => item.message).join('\n') || 'The original project Agent or its first task is unconfirmed.' }
}

function creationIdFor(identity: MoteDialogueIdentity, operationId: string): string {
  return 'mote-handson:' + createHash('sha256').update(JSON.stringify([identity.hostId, identity.moteId, operationId])).digest('hex')
}
