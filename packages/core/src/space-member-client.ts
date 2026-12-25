import { connectHostedAgentMux } from './hosted-client.js'
import { parseHostedBootstrap } from './hosted-value.js'
import { mintObjectId } from './object-id.js'
import { parseSpaceMemberRoute, parseSpaceMemberParams } from './space-member-codec.js'
import { rpcRecord } from './rpc-data.js'
import type { AgentMuxRpcClient } from './public-rpc-client.js'
import type { AgentMuxHostedClient, AgentMuxHostedRpcPort, AgentMuxHostedStreamEvent } from './hosted-client-contract.js'
import type { SpaceMemberTarget, SpaceMemberReadingTarget, SpaceMemberRoute } from './space-member.js'

type Interaction = Parameters<AgentMuxHostedClient['respondAgentInteraction']>[0]
type Reply = Parameters<AgentMuxHostedClient['replySessionQuestion']>[0]

export type SpaceMemberClient = Pick<AgentMuxHostedClient, 'connect' | 'dispose' | 'onEvent' | 'onRunEvent' | 'captureControlConnection' | 'runtimeOwnerIdentity' | 'runtimeIdentity' |
  'readAgentInputEpoch' | 'catalog' | 'providers' | 'agentSessions' | 'agentSession' | 'readAgentSession' | 'reattachAgent' |
  'refreshRunAttachment' | 'readRunReplay' | 'releaseRunAttachment' | 'resizeAgent' | 'writeAgent' | 'pasteAgent' |
  'submitAgentPrompt' | 'statusAgent' | 'inspectAgentInteractionOperation' | 'inspectAgentInput' | 'inspectAgentPromptSubmission' |
  'stopAgentInputWaiting' | 'signalAgent' |
  'readAgentConversation' | 'conversationCheckpoint' | 'readConversationChanges' | 'releaseConversationView' | 'observeConversation' |
  'readAgentSessionHistory' | 'sessionHistoryResource' | 'readAgentInputMailbox'> & {
    respondAgentInteraction(input: Pick<Interaction, 'agentSessionId' | 'expectedRun' | 'operationId' | 'moteSource'> & {
      expectedRequest: Extract<Interaction['expectedRequest'], { kind: 'question' }>
      response: Extract<Interaction['response'], { kind: 'question' }>
    }): ReturnType<AgentMuxHostedClient['respondAgentInteraction']>
    replySessionQuestion(input: Pick<Reply, 'agentSessionId' | 'expectedRun' | 'operationId' | 'moteSource' | 'source' |
      'turnId' | 'recordId' | 'answers' | 'afterSubmissionId' | 'inputEpoch'> & {
      authorHuman?: true; sourceChannel?: 'question-reply'
    }): ReturnType<AgentMuxHostedClient['replySessionQuestion']>
    /** Original exact-SID full metadata and Provider declarations, without an event lease prerequisite. */
    metadata(): Promise<import('./hosted-client-contract.js').AgentMuxHostedBootstrap>
    rejoinAgentInputWaiting(input: { ref: import('./agent-input-wait.js').AgentInputWaitRef; scope?: 'wake-only' }): ReturnType<AgentMuxHostedClient['rejoinAgentInputWaiting']>
    runtimeSubject(target: Extract<import('./runtime.js').AgentMuxRuntimeSubjectTarget, { kind: 'agent-session' }>): ReturnType<AgentMuxHostedClient['runtimeSubject']>
  }

/** Reuse the original exact-SID Hosted client and its reader/attachment machinery.
 * The carrier cannot invoke an arbitrary remote method or change this member. */
export type SpaceMemberReadingClient = Pick<SpaceMemberClient, 'readAgentInputEpoch' | 'dispose' | 'readAgentConversation' | 'conversationCheckpoint' | 'readConversationChanges' | 'releaseConversationView' | 'observeConversation' | 'readAgentSessionHistory' | 'sessionHistoryResource' | 'readAgentInputMailbox'>
type MemberRpc = Pick<AgentMuxRpcClient, 'call' | 'subscribe'> & Pick<AgentMuxHostedRpcPort, 'retainConversationReturn'>
export function connectSpaceMember(rpc: MemberRpc, value: SpaceMemberTarget): Promise<SpaceMemberClient>
export function connectSpaceMember(rpc: MemberRpc, value: SpaceMemberReadingTarget): Promise<SpaceMemberReadingClient>
export function connectSpaceMember(rpc: MemberRpc, value: SpaceMemberRoute): Promise<SpaceMemberClient | SpaceMemberReadingClient>
export async function connectSpaceMember(rpc: MemberRpc, value: SpaceMemberRoute): Promise<SpaceMemberClient> {
  const target = parseSpaceMemberRoute(value)
  const port = {
    retainConversationReturn: rpc.retainConversationReturn,
    async call(method: string, params: unknown, options: { signal?: AbortSignal } = {}) {
      const input = parseSpaceMemberParams('space.member.call', { target, call: { method, params } })
      return await rpc.call('space.member.call', input, options)
    },
    async subscribe(method: string, params: unknown, handlers: {
      onInitial(value: unknown): void; onEvent(value: AgentMuxHostedStreamEvent): void; onEnd?(error?: Error): void; signal?: AbortSignal
    }) {
      const p = rpcRecord(params)
      // The original SDK's SID attachment shorthand has no Run argument. This
      // fixed carrier adds only its already explicit expected Run, never a new one.
      let current = p
      if ('expectedRun' in target && (method === 'runtime.attachment-watch' || method === 'runtime.replay-watch')) {
        const request = rpcRecord(p.target)
        if (request.kind === 'agent-session' && request.runId === undefined)
          current = { ...p, target: { ...request, runId: target.expectedRun.runId } }
        // Both the broker and the receiver validate a closed target. Neither advertises
        // interval support. Keep the original authorized read and clip its raw bytes once.
        if (method === 'runtime.replay-watch' && request.kind === 'run' && p.view === 'raw' && 'throughByte' in request) {
          const { throughByte: _end, ...original } = request
          current = { ...p, target: original }
        }
      }
      const input = parseSpaceMemberParams('space.member.watch', { target, call: { method, params: current } })
      return await rpc.subscribe('space.member.watch', input, handlers)
    }
  } as AgentMuxHostedRpcPort
  const client = await connectHostedAgentMux({ rpc: port, connectOnDemand: true, sessions: 'full', agentSessionIds: [target.agentSessionId], expectedRuntimeId: target.runtimeId })
  const metadataConsumer = mintObjectId()
  return Object.assign(client, { metadata: async () => {
    const owner = client.runtimeOwnerIdentity() ?? (await port.call('runtime.owner.identity', { expectedRuntimeId: target.runtimeId })).owner
    return parseHostedBootstrap(await port.call('runtime.bootstrap', { consumerId: metadataConsumer,
      fence: { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }, sessions: 'full', agentSessionIds: [target.agentSessionId] }), 'full', [target.agentSessionId])
  } })
}
