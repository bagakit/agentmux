import { terminalSnapshotStream, unpackTerminalSnapshot } from './attachment-snapshot-wire.js'
import { isLocalMessageLinkCall, isLocalStorageCall } from './rpc-local-user.js'
import { isMountedTerminalMethod } from './mounted-terminal-contract.js'
import { parseAgentSessionTierInput } from './agent-session-record.js'
import { parseScheduleRpcParams } from './public-rpc-schedules.js'
import { isMoteDirectMethod, parseMoteDirectParams, parseMoteDirectResult } from './mote/direct.js'
import { isMoteGroupMethod, parseMoteGroupParams, parseMoteGroupResult } from './mote/group.js'
import { MOTE_GROUP_THREAD_CALL, parseMoteGroupThreadRequest, parseMoteGroupThreadResult } from './mote/group-thread-call.js'
import { parseAgentExecutionBindingObservation } from './public-rpc-agent-execution.js'
import { parseFileMutationWatchParams, parseFileMutationWatchOpening, parseFileMutationEffect, type FileMutationWatchOpening } from './public-rpc-file-mutations.js'
import { agentMuxRpcSshArguments } from './ssh-runtime-target.js'
export { agentMuxRpcSshArguments } from './ssh-runtime-target.js'
import { parseTerminalInspection, parseTerminalOutputParams } from './terminal-observation.js'
import { parseSpaceMemberParams } from './space-member-codec.js'
import { parseHostRouteResult } from './host-route.js'
import { parseSpaceStreamOpening } from './space-authority-stream.js'
import { parseSpaceSessionsStreamOpening } from './space-session-codec.js'
import type { SpaceWatch } from './space-authority.js'
import { parseUserContextChange } from './context/amux.js'
import { parseGoalChanges } from './goal-changes.js'
import { parseChannelMetadataChange } from './channel-metadata-codec.js'
import { mintObjectId } from './object-id.js'
import { parseConversationWatchOpening, parseConversationObservation, type ConversationWatchOpening } from './conversation-changes.js'
import { parseAppearanceObservation } from './public-rpc-settings-observation.js'
import { validateDeliveryLogId } from './delivery-attempt.js'
import { loadNativeRelayClientKeyPair } from './rpc-relay-keypair.js'
import { createAgentMuxRpcRelayClient, type AgentMuxRpcRelayClient } from './public-rpc-relay.js'
import { hasConnectionOffer, parseConnectionOfferUrl, parseConnectionLinkUrl, readPinnedConnectionOffer } from '@agentmux/relay/offer'
import { type KeyPair } from '@agentmux/relay/e2ee'
import { openAgentMuxRpcHttpRequest } from './public-rpc-http.js'
import { createConnection, Socket } from 'node:net'
import { noteInterruptedOwnerRead, promptOpening, type PromptOpening } from './hosted-prompt-opening.js'
import { observeRead } from './observation-read.js'
import { openForwardedUnixRequest, type RpcForwardingSource } from './rpc-forwarding.js'
export type { RpcForwardingSource } from './rpc-forwarding.js'
import { AgentMuxRpcStreamTransport } from './rpc-stream-transport.js'
import { AGENTMUX_RPC_SSH_TRANSPORT_BUDGET_MS } from './rpc-ssh-transport.js'
import { AgentMuxRpcRemoteTransport, agentMuxRpcTailcatArguments } from './rpc-remote-transport.js'
import type { AgentMuxRpcRemoteEndpoint } from './public-rpc.js'
import { parseConnectionReplyInput } from './connection-reply.js'
import { rpcTransportError as transportError } from './rpc-transport-error.js'
import { JSONRPCClient, type JSONRPCRequest, type JSONRPCResponse } from 'json-rpc-2.0'
import { AgentMuxError, parseAgentMuxCreationFailure, parseAgentMuxStorageFailure, parseAgentExecutionFailure } from './errors.js'
import { isAgentMuxRpcDeviceMethod } from './public-rpc-device.js'
import { agentMuxControlTimeoutMs } from './control.js'
import { defaultAgentMuxControlSocketPath } from './runtime-paths.js'
import { rpcRecord, rpcString, parseRpcControlResult, rpcControlRequest } from './rpc-business-codec.js'
import { parseRpcNativeResult, rpcSessionTargetMatches } from './rpc-native-codec.js';
import { parseRpcAgentSession } from "./agent-session-codec.js";
import { parseMetricsObservation } from './metrics.js'
import { parseToolkitSnapshot } from './toolkit.js'
import { AGENT_OBSERVATION_TOOL_ID } from './output-throughput.js'
import { classifyReplayGap } from './ctxmux-replay-gap.js'
import { decodeHostedValue, parseHostedRuntimeOwnerIdentity, parseHostedTransferChunk } from './hosted-value.js'
import { AGENTMUX_HOSTED_RPC_METHODS, type AgentMuxHostedRpcTraffic, type AgentMuxRuntimeFence } from './hosted-client-contract.js'
import type { RemoteTransportObservation } from './remote-transport-observation.js'
import { parseTerminalContinuation } from './terminal-continuation.js'
import { parseRpcControlFailure } from './public-rpc-frame.js'
import { parseOutputGapEvidence } from './output-gap-evidence.js'
import { AGENTMUX_RPC_CONTROL_METHODS, AGENTMUX_RPC_NATIVE_METHODS, isAgentMuxRpcStream,
  type AgentMuxRpcEndpoint, type AgentMuxRpcCredentials, type AgentMuxRpcMethod,
  type AgentMuxRpcParams, type AgentMuxRpcResult, type AgentMuxRpcStreamMethod,
  type AgentMuxRpcStreamParams, type AgentMuxRpcStreamInitial, type AgentMuxRpcStreamEvent } from './public-rpc.js'
import { AgentMuxRpcLines, AGENTMUX_RPC_MAX_MESSAGE_BYTES, rpcEncode, parseRpcResponse,
  parseRpcRequest, rpcResponseError, rpcFailure, AgentMuxRpcError, type AgentMuxRpcFrame } from './public-rpc-wire.js'

export type AgentMuxRpcSubscriptionOptions<M extends AgentMuxRpcStreamMethod> = {
  onInitial(initial: AgentMuxRpcStreamInitial<M>): void
  onEvent(event: AgentMuxRpcStreamEvent<M>): void
  onFrame?(frame: AgentMuxRpcFrame): void
  onEnd?(error?: Error): void
  signal?: AbortSignal
  runtimeFence?: AgentMuxRuntimeFence
  forwarding?: RpcForwardingSource
  credentials?: AgentMuxRpcCredentials
}
export type AgentMuxRpcSubscription = { subscriptionId: string; dispose(): Promise<void> }
export type AgentMuxPreparedSshRoute = {
  owner: import('./hosted-client-contract.js').AgentMuxRuntimeOwnerIdentity
  assertCurrent(): void
  activate(): void
  dispose(): Promise<void>
}
export interface AgentMuxRpcClient {
  remoteTransportObservation(): RemoteTransportObservation | null
  setSshRemoteCommand(command?: string): void
  prepareSshRoute(endpoint: AgentMuxRpcRemoteEndpoint, expectedRuntimeId: string, signal?: AbortSignal): Promise<AgentMuxPreparedSshRoute>
  call<M extends AgentMuxRpcMethod>(method: M, params: AgentMuxRpcParams<M>, options?: AgentMuxRpcCallOptions): Promise<AgentMuxRpcResult<M>>
  subscribe<M extends AgentMuxRpcStreamMethod>(method: M, params: AgentMuxRpcStreamParams<M>,
    options: AgentMuxRpcSubscriptionOptions<M>): Promise<AgentMuxRpcSubscription>
  dispose(): Promise<void>
}
export type AgentMuxRpcCallOptions = {
  signal?: AbortSignal
  credentials?: AgentMuxRpcCredentials
  runtimeFence?: AgentMuxRuntimeFence
  forwarding?: RpcForwardingSource
  traffic?: AgentMuxHostedRpcTraffic
  /** Local cleanup may use this client's connected finite Relay channels but must never dial. */
  relayReuseOnly?: boolean
}
/** The original CLI caller claim and capability travel together; absence never repairs a partial claim. */
export function agentMuxRpcEnvironmentCredentials(env: Readonly<Record<string, string | undefined>> = process.env): AgentMuxRpcCredentials | undefined {
  const agentSessionId = env.AGENTMUX_AGENT_SESSION_ID, capability = env.AGENTMUX_AGENT_CAPABILITY
  if ((agentSessionId !== undefined || capability !== undefined) && (!agentSessionId?.length || !capability?.length)) {
    throw new AgentMuxError('Managed credentials require both exact Session claim and capability.', 'MANAGED_AGENT_CONTEXT_REQUIRED')
  }
  return agentSessionId && capability ? { agentSessionId, capability } : undefined
}

/** Async discovery is opt-in through an explicit key-pin selector. Full endpoint parsing stays pure. */
export async function resolveAgentMuxRpcEndpoint(selector?: string, env: Readonly<Record<string, string | undefined>> = process.env): Promise<AgentMuxRpcEndpoint> {
  const value = selector ?? env.AGENTMUX_RPC_ENDPOINT
  if (value && hasConnectionOffer(value)) {
    let link
    try { link = parseConnectionLinkUrl(value) }
    catch (error) { throw new AgentMuxError(error instanceof Error ? error.message : 'Invalid Relay offer.', 'INVALID_CLI_ARGUMENT') }
    if (link?.kind === 'pin') return { transport: 'relay', offer: await readPinnedConnectionOffer(value, link.pin) }
  }
  return agentMuxRpcEndpoint(selector, env)
}

export function agentMuxRpcEndpoint(selector?: string, env: Readonly<Record<string, string | undefined>> = process.env): AgentMuxRpcEndpoint {
  const value = selector ?? env.AGENTMUX_RPC_ENDPOINT
  if (!value) return { transport: 'unix', path: defaultAgentMuxControlSocketPath(env) }
  if (value.startsWith('unix:')) {
    const path = value.slice(5)
    if (!path.startsWith('/') || /[\0\r\n]/u.test(path)) throw new AgentMuxError('Unix RPC endpoint requires an absolute socket path.', 'INVALID_CLI_ARGUMENT')
    return { transport: 'unix', path }
  }
  let url: URL
  try { url = new URL(value) } catch { throw new AgentMuxError('Invalid RPC endpoint URI.', 'INVALID_CLI_ARGUMENT') }
  if (hasConnectionOffer(value)) {
    try { const offer = parseConnectionOfferUrl(value); if (offer) return { transport: 'relay', offer } }
    catch (error) { throw new AgentMuxError(error instanceof Error ? error.message : 'Invalid Relay offer.', 'INVALID_CLI_ARGUMENT') }
  }
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    if (url.username || url.password || url.hash || url.pathname !== '/' || url.search) throw new AgentMuxError('HTTP RPC endpoint must identify its root service.', 'INVALID_CLI_ARGUMENT')
    return { transport: 'http', url: url.href, ...(env.AGENTMUX_RPC_HTTP_TOKEN ? { token: env.AGENTMUX_RPC_HTTP_TOKEN } : {}) }
  }
  if (url.protocol === 'tailcat:') {
    // Tailcat addresses are case-sensitive base64url. Never put them through
    // URL.hostname's case normalization; the opaque URI path preserves bytes.
    if (url.host || url.username || url.password || url.hash ||
        [...url.searchParams.keys()].some(key => key !== 'key') || url.searchParams.getAll('key').length !== 1) {
      throw new AgentMuxError('Invalid Tailcat RPC endpoint.', 'INVALID_CLI_ARGUMENT')
    }
    const target = { address: url.pathname, keyFile: url.searchParams.get('key')! }
    agentMuxRpcTailcatArguments(target)
    return { transport: 'tailcat', ...target }
  }
  if (url.protocol === 'ssh:') {
    if (!url.hostname || url.password || url.hash || url.pathname !== '/' && url.pathname !== '') throw new AgentMuxError('Invalid SSH RPC endpoint.', 'INVALID_CLI_ARGUMENT')
    const params = url.searchParams
    if ([...params.keys()].some(key => !['socket', 'command'].includes(key)) || params.getAll('socket').length > 1 || params.getAll('command').length > 1) {
      throw new AgentMuxError('SSH RPC endpoint contains an unknown or repeated option.', 'INVALID_CLI_ARGUMENT')
    }
    return { transport: 'ssh', host: url.hostname, ...(url.username ? { user: decodeURIComponent(url.username) } : {}),
      ...(url.port ? { port: Number(url.port) } : {}), ...(params.has('socket') ? { socketPath: params.get('socket')! } : {}),
      ...(params.has('command') ? { command: params.get('command')! } : {}) }
  }
  throw new AgentMuxError('RPC endpoint must be unix, http, ssh, tailcat or a Relay connection-offer URL.', 'INVALID_CLI_ARGUMENT')
}
function timeout(method: AgentMuxRpcMethod): number {
  return Object.hasOwn(AGENTMUX_RPC_CONTROL_METHODS, method)
    ? agentMuxControlTimeoutMs(AGENTMUX_RPC_CONTROL_METHODS[method as keyof typeof AGENTMUX_RPC_CONTROL_METHODS])
    : AGENTMUX_RPC_NATIVE_METHODS[method as keyof typeof AGENTMUX_RPC_NATIVE_METHODS] === 'long' ? 60_000 : 2_000
}
type Reader = { dispose(): Promise<void> }
async function openRequest(endpoint: AgentMuxRpcEndpoint, request: JSONRPCRequest, onFrame: (frame: unknown) => void,
  onEnd: (error?: Error) => void, signal: AbortSignal, forwarding?: RpcForwardingSource): Promise<Reader> {
  if (forwarding) {
    if (endpoint.transport !== 'unix') throw new AgentMuxError("This route cannot verify the original caller's authority. Continue through the original authenticated Host with the same Session and input.", 'CONTROL_PERMISSION_DENIED')
    return await openForwardedUnixRequest(endpoint.path, request, forwarding, onFrame, onEnd, signal)
  }
  const encoded = rpcEncode(request)
  if (endpoint.transport === 'http') {
    if (!endpoint.token) throw new AgentMuxError('HTTP RPC requires explicit authorization.', 'AGENT_CAPABILITY_INVALID')
    return await openAgentMuxRpcHttpRequest(endpoint, request, onFrame, onEnd, signal)
  }
  if (endpoint.transport !== 'unix') throw new AgentMuxError('SSH requests require their shared stdio transport.', 'CONTROL_PROTOCOL_ERROR')
  const lines = new AgentMuxRpcLines()
  let closed = false, requestSent = false
  const socket = createConnection({ path: endpoint.path, signal })
  const input = socket, output = socket
  const finish = (error?: Error) => { if (closed) return; closed = true
    socket.destroy(); onEnd(error) }
  const abort = () => finish(new AgentMuxError('RPC reader was cancelled.', 'CONTROL_CANCELLED'))
  signal.addEventListener('abort', abort, { once: true })
  input.on('data', (chunk: Buffer) => { if (closed) return
    try { lines.accept(chunk, onFrame) } catch (error) { finish(transportError(error)) } })
  input.once('end', () => { try { lines.end(); finish() } catch (error) { finish(transportError(error)) } })
  const connectionFailed = (error: Error) => {
    const failure = transportError(error, requestSent ? 'connection' : 'unix-connect')
    // The local socket never dispatched this request. A post-write failure cannot
    // establish the remote business outcome and must retain its original uncertainty.
    finish(!requestSent && failure instanceof AgentMuxError
      ? new AgentMuxError(failure.message, failure.code, failure.detail,
        { disposition: 'not_applied', confirmedInputBytes: null }, failure.logId)
      : failure)
  }
  input.once('error', connectionFailed)
  output.once('error', connectionFailed)
  socket.once('connect', () => { requestSent = true; output.write(encoded) })
  if (signal.aborted) abort()
  return { dispose: async () => { signal.removeEventListener('abort', abort); if (closed) return
    closed = true; socket.destroy() } }
}
function resultBody(method: AgentMuxRpcMethod, value: unknown, params: unknown, credentials?: AgentMuxRpcCredentials): unknown {
  if (isMoteDirectMethod(method)) return parseMoteDirectResult(method, value, parseMoteDirectParams(method, params))
  if (isMoteGroupMethod(method)) return parseMoteGroupResult(method, value, parseMoteGroupParams(method, params))
  if (method === MOTE_GROUP_THREAD_CALL) {
    const raw = rpcRecord(rpcRecord(params).request)
    const request = parseMoteGroupThreadRequest(raw.method, raw.params)
    return parseMoteGroupThreadResult(request, value)
  }
  if (Object.hasOwn(AGENTMUX_RPC_CONTROL_METHODS, method)) {
    return parseRpcControlResult(method as keyof typeof AGENTMUX_RPC_CONTROL_METHODS, value, params)
  }
  if (Object.hasOwn(AGENTMUX_HOSTED_RPC_METHODS, method)) {
    if (method === 'runtime.owner.identity' || method === 'runtime.owner.shutdown') {
      const result = rpcRecord(value, method === 'runtime.owner.identity' ? ['owner'] : ['owner', 'accepted'], 'CONTROL_PROTOCOL_ERROR')
      parseHostedRuntimeOwnerIdentity(result.owner)
      if (method === 'runtime.owner.shutdown' && result.accepted !== true) throw new AgentMuxError('Runtime shutdown lacks its original acknowledgement.', 'CONTROL_PROTOCOL_ERROR')
      return result
    }
  }
  return parseRpcNativeResult(method, value, params, credentials)
}
function streamInitial(method: AgentMuxRpcStreamMethod, value: unknown, params: Record<string, unknown>, credentials?: AgentMuxRpcCredentials): unknown {
  if (method === 'space.member.watch') { const input = parseSpaceMemberParams(method, params); return streamInitial(input.call.method, value, input.call.params as Record<string, unknown>, credentials) }
  if (method === 'route.watch' || method === 'route.receive-watch') return parseHostRouteResult(method, value)
  const p = rpcRecord(value, undefined, 'CONTROL_PROTOCOL_ERROR')
  if (method === 'runtime.events' || method === 'runtime.conversation-watch' || method === 'runtime.history-watch' ||
    method === 'runtime.attachment-watch' || method === 'runtime.replay-watch') {
    rpcRecord(p, method === 'runtime.conversation-watch' ? ['owner', 'opening'] : method === 'runtime.history-watch' ? ['owner', 'source'] : ['owner', 'transferId'], 'CONTROL_PROTOCOL_ERROR')
    const owner = parseHostedRuntimeOwnerIdentity(p.owner)
    const fence = rpcRecord(params.fence, ['runtimeId', 'ownerInstanceId'], 'CONTROL_PROTOCOL_ERROR')
    if (owner.runtimeId !== fence.runtimeId || owner.ownerInstanceId !== fence.ownerInstanceId) {
      throw new AgentMuxError('Runtime observation belongs to another semantic owner.', 'CONTROL_PROTOCOL_ERROR')
    }
    if (method === 'runtime.conversation-watch') {
      const reference = rpcRecord(params.reference), options = rpcRecord(params.options ?? {})
      parseConversationWatchOpening(p.opening, { hostId: String(options.referenceHostId ?? reference.hostId), agentSessionId: String(reference.agentSessionId) })
    } else if (method === 'runtime.history-watch') {
      const source = rpcRecord(p.source, ['providerId', 'nativeSessionId'], 'CONTROL_PROTOCOL_ERROR')
      if (typeof source.providerId !== 'string' || !source.providerId || typeof source.nativeSessionId !== 'string' || !source.nativeSessionId) {
        throw new AgentMuxError('History opening lacks its original native source.', 'CONTROL_PROTOCOL_ERROR')
      }
    } else if (typeof p.transferId !== 'string' || !p.transferId) throw new AgentMuxError('Runtime opening lacks its snapshot transfer identity.', 'CONTROL_PROTOCOL_ERROR')
    return p
  }
  if (method === 'agent.execution.watch') return parseAgentExecutionBindingObservation(p, (params as { bindingId: string }).bindingId)
  if (method === 'terminal.output') { const input = parseTerminalOutputParams(params); return parseTerminalInspection(value, input.target, input) }
  if (method === 'agent.conversation.watch') return parseConversationWatchOpening(p, params as import('./conversation.js').ConversationRef)
  if (method === 'space.snapshot' || method === 'space.watch') return parseSpaceStreamOpening(p, params as SpaceWatch)
  if (method === 'space.sessions.watch') return parseSpaceSessionsStreamOpening(p, (params as import('./space-sessions.js').SpaceSessionsParams['space.sessions.watch']).reference)
  if (method === 'file.mutation.watch') return parseFileMutationWatchOpening(p, parseFileMutationWatchParams(params))
  if (method === 'goal.watch') return parseGoalChanges(p)
  if (method === 'context.watch' || method === 'connection.metadata.watch') { rpcRecord(p, [], 'CONTROL_PROTOCOL_ERROR'); return {} }
  if (method === 'settings.appearance.watch') { rpcRecord(p, ['observation'], 'CONTROL_PROTOCOL_ERROR'); return { observation: parseAppearanceObservation(p.observation) } }
  if (method === 'system.metrics.watch') return { observation: parseMetricsObservation(p.observation) }
  if (method === 'toolkit.watch') {
    rpcRecord(p, ['toolId'], 'CONTROL_PROTOCOL_ERROR')
    if (p.toolId !== params.toolId) throw new AgentMuxError('Toolkit opening belongs to another tool.', 'CONTROL_PROTOCOL_ERROR')
  } else if (method === 'browser.follow') {
    const parsed = parseRpcControlResult('browser.follow', p)
    if (parsed.runOperation && (parsed.runOperation as Record<string, unknown>).id !== params.operationId) throw new AgentMuxError('Browser opening belongs to another operation.', 'CONTROL_PROTOCOL_ERROR')
    return parsed
  } else {
    rpcRecord(p, ['session', 'run', 'gap', 'terminal', 'resizeRevision'], 'CONTROL_PROTOCOL_ERROR')
    const session = parseRpcAgentSession(p.session), run = rpcRecord(p.run, undefined, 'CONTROL_PROTOCOL_ERROR')
    if (!rpcSessionTargetMatches(params.agentSessionId, session.agentSessionId, credentials) || session.run.runId !== run.runId ||
      typeof run.runId !== 'string' || !run.runId || !['running', 'exited', 'interrupted'].includes(String(run.state))) {
      throw new AgentMuxError('Output opening belongs to another Session or Run.', 'CONTROL_PROTOCOL_ERROR')
    }
    if (p.gap !== null) {
      const gap = rpcRecord(p.gap, ['requestedAfterByte', 'firstAvailableByte'], 'CONTROL_PROTOCOL_ERROR')
      if (!Number.isSafeInteger(gap.requestedAfterByte) || !Number.isSafeInteger(gap.firstAvailableByte) ||
        (gap.requestedAfterByte as number) < 0 || (gap.firstAvailableByte as number) < 0 ||
        gap.requestedAfterByte !== (params.afterByte ?? 0) || !classifyReplayGap({ truncated: true,
          requestedAfterByte: gap.requestedAfterByte as number, firstAvailableByte: gap.firstAvailableByte as number })) {
        throw new AgentMuxError('Output Gap does not match the original requested byte cursor.', 'CONTROL_PROTOCOL_ERROR')
      }
    }
    try {
      const terminal = parseTerminalContinuation(decodeHostedValue(p.terminal), {
        run: { runId: run.runId as string, latestOutputBytes: run.latestOutputBytes as number },
        resizeRevision: p.resizeRevision as number
      })
      return { ...p, terminal }
    } catch { throw new AgentMuxError('Output opening lacks a valid original terminal continuation or resize revision.', 'CONTROL_PROTOCOL_ERROR') }
  }
  return p
}
function streamEvent(method: AgentMuxRpcStreamMethod, value: unknown, initial: unknown, afterByte: number,
  params: Record<string, unknown>, appearancePrevious?: Pick<import('./public-rpc-settings-observation.js').AgentMuxAppearanceObservation, 'sourceId' | 'revision'>): Record<string, unknown> {
  const event = rpcRecord(value, undefined, 'CONTROL_PROTOCOL_ERROR')
  if (event.type === 'end') {
    rpcRecord(event, ['type', 'data'], 'CONTROL_PROTOCOL_ERROR')
    if (method === 'terminal.output') {
      const data = rpcRecord(event.data, ['runId', 'state', 'reason', 'exitCode', 'exitSignal'], 'CONTROL_PROTOCOL_ERROR')
      if (data.runId !== (initial as AgentMuxRpcStreamInitial<'terminal.output'>).run.runId ||
        !['running', 'exited', 'interrupted'].includes(String(data.state)) || !['replay-complete', 'owner-ended'].includes(String(data.reason)))
        throw new AgentMuxError('Terminal reader end belongs to another Run or source.', 'CONTROL_PROTOCOL_ERROR')
    }
    return event
  }
  if (event.type === 'error') {
    rpcRecord(event, ['type', 'error'], 'CONTROL_PROTOCOL_ERROR')
    const error = rpcRecord(event.error, ['code', 'message', 'detail', 'details', 'candidates', 'controlFailure', 'logId', 'creationFailure', 'storageFailure', 'executionFailure', 'evidence'], 'CONTROL_PROTOCOL_ERROR')
    if (typeof error.code !== 'string' || !error.code || typeof error.message !== 'string' ||
      error.detail !== undefined && typeof error.detail !== 'string') throw new AgentMuxError('Invalid reader error.', 'CONTROL_PROTOCOL_ERROR')
    if (error.logId !== undefined) validateDeliveryLogId(error.logId)
    if (error.controlFailure !== undefined) parseRpcControlFailure(error.controlFailure)
    if (error.creationFailure !== undefined) parseAgentMuxCreationFailure(error.creationFailure)
    if (error.storageFailure !== undefined) parseAgentMuxStorageFailure(error.storageFailure)
    if (error.executionFailure !== undefined) parseAgentExecutionFailure(error.executionFailure)
    if (error.evidence !== undefined) {
      const evidence = parseOutputGapEvidence(error.evidence)
      if ((method === 'agent.output' || method === 'terminal.output') && evidence.run && evidence.run.runId !== (initial as import('./public-rpc.js').AgentMuxRpcOutputInitial).run.runId) {
        throw new AgentMuxError('Output diagnostic belongs to another Run.', 'CONTROL_PROTOCOL_ERROR')
      }
    }
    return event
  }
  if (method === 'route.watch' || method === 'route.receive-watch') {
    rpcRecord(event, ['type', 'event'], 'CONTROL_PROTOCOL_ERROR')
    if (event.type !== 'route-event') throw new AgentMuxError('Invalid original route stream event.', 'CONTROL_PROTOCOL_ERROR')
    return event
  }
  rpcRecord(event, ['type', 'data'], 'CONTROL_PROTOCOL_ERROR')
  if ((method === 'space.member.watch' || method === 'runtime.events' || method === 'runtime.conversation-watch' || method === 'runtime.history-watch' ||
    method === 'runtime.attachment-watch' || method === 'runtime.replay-watch') && event.type === 'snapshot') {
    return { ...event, data: parseHostedTransferChunk(event.data) }
  }
  if (method === 'agent.conversation.watch' && event.type === 'snapshot') return { ...event, data: parseConversationObservation(event.data, initial as ConversationWatchOpening) }
  if ((method === 'space.snapshot' || method === 'space.watch' || method === 'space.sessions.watch') && event.type === 'snapshot') return { type: 'snapshot', data: parseHostedTransferChunk(event.data) }
  if (method === 'agent.execution.watch' && event.type === 'snapshot') return { type: 'snapshot', data: parseAgentExecutionBindingObservation(event.data, (initial as import('./agent-execution-coordinator.js').AgentExecutionBindingObservation).bindingId) }
  if (method === 'file.mutation.watch' && event.type === 'effect') return { type: 'effect', data: parseFileMutationEffect(event.data, (initial as FileMutationWatchOpening).resource) }
  if (method === 'context.watch' && event.type === 'change') {
    const data = parseUserContextChange(event.data)
    if (data.kind === 'review' && params.review !== true)
      throw new AgentMuxError('Unexpected separate review change.', 'CONTROL_PROTOCOL_ERROR')
    return { type: 'change', data }
  }
  if (method === 'goal.watch' && event.type === 'change') return { type: 'change', data: parseGoalChanges(event.data) }
  if (method === 'connection.metadata.watch' && event.type === 'change') return { type: 'change', data: parseChannelMetadataChange(event.data) }
  if (method === 'settings.appearance.watch' && event.type === 'snapshot') {
    const observation = parseAppearanceObservation(event.data, appearancePrevious)
    return { ...event, data: observation }
  }
  if (method === 'system.metrics.watch' && event.type === 'snapshot') return { ...event, data: parseMetricsObservation(event.data) }
  if (method === 'toolkit.watch' && event.type === 'snapshot') {
    const data = parseToolkitSnapshot(event.data)
    if (data.toolId !== (initial as { toolId: string }).toolId) throw new AgentMuxError('Toolkit event belongs to another tool.', 'CONTROL_PROTOCOL_ERROR')
    return { ...event, data }
  }
  if (method === 'browser.follow' && event.type === 'progress') {
    const p = rpcRecord(event.data, ['sequence', 'event'], 'CONTROL_PROTOCOL_ERROR')
    if (!Number.isSafeInteger(p.sequence) || (p.sequence as number) < 0 || !Object.hasOwn(p, 'event')) throw new AgentMuxError('Invalid Browser progress cursor.', 'CONTROL_PROTOCOL_ERROR')
    return event
  }
  if ((method === 'agent.output' || method === 'terminal.output') && event.type === 'output') {
    const p = rpcRecord(event.data, ['runId', 'replay', 'startByte', 'endByte', 'dataBase64'], 'CONTROL_PROTOCOL_ERROR')
    if (p.runId !== (initial as AgentMuxRpcStreamInitial<'agent.output'>).run.runId || typeof p.replay !== 'boolean' ||
      !Number.isSafeInteger(p.startByte) || !Number.isSafeInteger(p.endByte) || (p.startByte as number) < afterByte ||
      (method === 'terminal.output' && p.startByte !== Math.max(afterByte, (initial as AgentMuxRpcStreamInitial<'terminal.output'>).firstAvailableByte)) ||
      (p.endByte as number) <= (p.startByte as number) || typeof p.dataBase64 !== 'string' ||
      Buffer.from(p.dataBase64, 'base64').toString('base64') !== p.dataBase64 ||
      Buffer.from(p.dataBase64, 'base64').byteLength !== (p.endByte as number) - (p.startByte as number)) {
      throw new AgentMuxError('Output bytes do not match their ordered Run cursor.', 'CONTROL_PROTOCOL_ERROR')
    }
    return event
  }
  throw new AgentMuxError('Reader received an event from another domain.', 'CONTROL_PROTOCOL_ERROR')
}
type RpcRoute = { endpoint: AgentMuxRpcEndpoint; stdio?: AgentMuxRpcRemoteTransport; closedRemote?: RemoteTransportObservation;
  unix?: AgentMuxRpcStreamTransport; unixInput?: AgentMuxRpcStreamTransport; unixPrompt?: AgentMuxRpcStreamTransport; relay?: AgentMuxRpcRelayClient }
// Local transport provenance is intentionally not accepted from wire error fields.
// It grants only original-operation reconciliation, never authority to replay input.
const unconfirmedReplies = new WeakSet<object>()
export function isAgentMuxRpcReplyUnconfirmed(error: unknown): boolean {
  return typeof error === 'object' && error !== null && unconfirmedReplies.has(error)
}
function retainUnconfirmedReply(error: unknown): void {
  if (typeof error === 'object' && error !== null) unconfirmedReplies.add(error)
}

class RpcClient implements AgentMuxRpcClient {
  private readonly readers = new Set<Reader>()
  private route: RpcRoute
  private readonly candidates = new Set<RpcRoute>()
  private get endpoint(): AgentMuxRpcEndpoint { return this.route.endpoint }
  private closed = false
  constructor(endpoint: AgentMuxRpcEndpoint, private readonly credentials?: AgentMuxRpcCredentials,
    private readonly runtimeFence?: AgentMuxRuntimeFence, private readonly relayKeyPair?: KeyPair,
    private readonly forwarding?: RpcForwardingSource,
    private readonly prepareUnixConnection?: (signal: AbortSignal) => Promise<void>) { this.route = { endpoint: structuredClone(endpoint) } }
  private async prepareUnix(signal: AbortSignal): Promise<void> {
    try {
      signal.throwIfAborted()
      await observeRead(Promise.resolve().then(() => this.prepareUnixConnection?.(signal)), signal)
      signal.throwIfAborted()
    } catch (error) {
      const failure = transportError(error, 'connection')
      // Establishment has not opened the business channel or sent its request.
      throw failure instanceof AgentMuxError
        ? new AgentMuxError(failure.message, failure.code, failure.detail,
          { disposition: 'not_applied', confirmedInputBytes: null }, failure.logId, failure.creationFailure, failure.storageFailure, failure.executionFailure)
        : failure
    }
  }
  private async exchange<M extends AgentMuxRpcMethod>(method: M, params: AgentMuxRpcParams<M>,
    handlers?: AgentMuxRpcSubscriptionOptions<AgentMuxRpcStreamMethod>, signal?: AbortSignal, options: AgentMuxRpcCallOptions & PromptOpening = {}, route = this.route, legacyReply = false): Promise<{ response: JSONRPCResponse; reader: Reader; subscriptionId?: string }> {
    if (this.closed) throw new AgentMuxError('RPC client is disposed.', 'CONTROL_CANCELLED')
    const endpoint = route.endpoint
    if (isMountedTerminalMethod(method) && endpoint.transport !== 'unix')
      throw new AgentMuxError('Use the original local Unix endpoint for mounted Terminal requests and reviews.', 'CONTROL_PERMISSION_DENIED')
    if (isLocalMessageLinkCall(method) && endpoint.transport !== 'unix')
      throw new AgentMuxError('Use the original local Unix endpoint to share or read a saved message.', 'CONTROL_PERMISSION_DENIED')
    if (method === 'system.metrics.storage.inspect' && endpoint.transport !== 'unix')
      throw new AgentMuxError('Inspect storage on the original local Unix endpoint.', 'CONTROL_PERMISSION_DENIED')
    const body = rpcRecord(params)
    if ((method === 'connection.credential.store' || method === 'connection.credential.identify' || method === 'connection.credential.enroll') && route.endpoint.transport === 'http') throw new AgentMuxError('Credential entry requires the original protected Unix, SSH-to-Unix or end-to-end relay transport.', 'CONTROL_PERMISSION_DENIED')
    if (Object.hasOwn(body, 'acceptSnapshotEncoding')) throw new AgentMuxError('Terminal encoding is a transport option.', 'INVALID_CONTROL_REQUEST')
    if (Object.hasOwn(body, 'acceptMessageRunIds')) throw new AgentMuxError('Message Run references are a transport option.', 'INVALID_CONTROL_REQUEST')
    if (Object.hasOwn(body, 'acceptThroughputBuckets')) throw new AgentMuxError('Throughput coverage is a transport option.', 'INVALID_CONTROL_REQUEST')
    if (Object.hasOwn(body, 'caller') || Object.hasOwn(body, 'runtimeFence')) throw new AgentMuxError('RPC caller is a connection credential, not business input.', 'INVALID_CONTROL_REQUEST')
    const gzip = !legacyReply && handlers && route.endpoint.transport === 'relay' &&
      !(options.forwarding ?? this.forwarding) && terminalSnapshotStream(method, body)
    const messageRuns = !legacyReply && method === 'message.events'
    const throughput = !legacyReply && (method === 'toolkit.inspect' || method === 'toolkit.watch') && body.toolId === AGENT_OBSERVATION_TOOL_ID
    if (throughput) rpcControlRequest(method, body)
    let refusedOffer = false
    const credentials = options.credentials ?? this.credentials, runtimeFence = options.runtimeFence ?? this.runtimeFence
    if (credentials) { rpcRecord(credentials, ['agentSessionId', 'capability']); rpcString(credentials.agentSessionId, 'Caller Session ID'); rpcString(credentials.capability, 'Caller capability') }
    // Decode events against the options sent at opening, even if the caller reuses its input.
    const sent = { ...body, ...(gzip ? { acceptSnapshotEncoding: 'gzip' } : {}), ...(messageRuns ? { acceptMessageRunIds: true } : {}),
      ...(throughput ? { acceptThroughputBuckets: true } : {}),
      ...(credentials ? { caller: credentials } : {}), ...(runtimeFence ? { runtimeFence } : {}) }
    const request: JSONRPCRequest = { jsonrpc: '2.0', id: mintObjectId(), method, params: sent }
    const controller = new AbortController()
    let opened = false, responseSeen = false, responseDelivered = false, subscriptionId: string | undefined, sequence = 0
    let appearancePrevious: Pick<import('./public-rpc-settings-observation.js').AgentMuxAppearanceObservation, 'sourceId' | 'revision'> | undefined
    let initial: unknown, outputCursor = typeof body.afterByte === 'number' ? body.afterByte : 0
    let reader: Reader | undefined, finalReader: Reader | undefined, opening: Promise<Reader> | undefined
    let unavailableTransport: AgentMuxError | undefined
    let sharedDispatch: 'queued' | 'dispatched' | undefined
    let finished = false
    const abort = () => end(new AgentMuxError('RPC reader was cancelled; an admitted operation may still complete at its original owner.', 'CONTROL_CANCELLED'))
    signal?.addEventListener('abort', abort, { once: true })
    let deadline: ReturnType<typeof setTimeout> | undefined
    const deviceRecovery = () => method === 'device.link'
      ? 'Explicitly read amux device link again on the same original Host after the connection is available. This read does not change device state.'
      : method === 'device.hello'
      ? "Check this device's connection state and ask a local user to inspect the original device facts before another explicit mutation. Never automatically replay a write."
      : 'Read amux device ls and inspect the original device facts before another explicit mutation. Never automatically replay a write.'
    const armDeadline = () => {
      // Finite intents remain with their admitted owner until its receipt, an
      // explicit cancellation or transport failure. Only reader opening is timed.
      if (!handlers) return
      deadline = setTimeout(() => end(new AgentMuxError('RPC reader opening timed out; its owner and Runs are preserved.', 'CONTROL_TIMEOUT')),
        timeout(method) + (route.endpoint.transport === 'ssh' || route.endpoint.transport === 'tailcat' ? AGENTMUX_RPC_SSH_TRANSPORT_BUDGET_MS : 0))
    }
    const end = (error?: Error) => {
      if (finished) return; finished = true; clearTimeout(deadline); signal?.removeEventListener('abort', abort)
      controller.abort(); if (finalReader) this.readers.delete(finalReader); if (reader) void reader.dispose()
      if (!responseDelivered) {
        let failure = error ?? new AgentMuxError('RPC ended before its response.', 'CONTROL_PROTOCOL_ERROR')
        if (failure instanceof AgentMuxError && failure.code === 'CONTROL_CANCELLED') {
          // Only this shared writer knows when the original request is still
          // unwritten. Ending an already-dispatched reply reader stays unknown.
          failure = new AgentMuxError(failure.message, failure.code, failure.detail,
            { disposition: sharedDispatch === 'queued' ? 'not_applied' : 'unknown', confirmedInputBytes: null }, failure.logId)
        }
        if (isAgentMuxRpcDeviceMethod(method) && failure instanceof AgentMuxError) {
          failure = new AgentMuxError(failure.message + ' ' + deviceRecovery(), failure.code, failure.detail, failure.controlFailure, failure.logId, failure.creationFailure, failure.storageFailure, failure.executionFailure)
        }
        // A local connection absence is not a refusal returned by the owner.
        // Preserve that distinction for callers retaining available local facts.
        if (!responseSeen && failure instanceof AgentMuxError && failure.code === 'CONTROL_UNAVAILABLE') unavailableTransport = failure
        rpc.receive(rpcFailure(request.id!, failure))
      }
      else if (opened) {
        try { handlers?.onEnd?.(error) }
        catch { console.warn('RPC observation end callback failed; other readers and the original Runtime remain available.') }
      }
    }
    const receive = (value: unknown) => {
      if (finished) return
      try {
        if (!responseSeen) {
          const response = parseRpcResponse(value)
          if (response.id !== request.id) throw new AgentMuxError('RPC response ID does not match the request.', 'CONTROL_PROTOCOL_ERROR')
          responseSeen = true; clearTimeout(deadline)
          if (!response.error && handlers) {
            const result = rpcRecord(response.result, ['subscriptionId', 'method', 'initial'], 'CONTROL_PROTOCOL_ERROR')
            if (typeof result.subscriptionId !== 'string' || !result.subscriptionId || result.method !== method) throw new AgentMuxError('Subscription response belongs to another reader.', 'CONTROL_PROTOCOL_ERROR')
            initial = streamInitial(method as AgentMuxRpcStreamMethod, result.initial, body, credentials)
            if (method === 'settings.appearance.watch') {
              const observation = (initial as AgentMuxRpcStreamInitial<'settings.appearance.watch'>).observation
              appearancePrevious = { sourceId: observation.sourceId, revision: observation.revision }
            }
            subscriptionId = result.subscriptionId; opened = true
            // A validated opening establishes the original lease even when the
            // caller releases it inside its first callback.
            responseDelivered = true; rpc.receive(response)
            handlers.onFrame?.(response)
            if (!finished) handlers.onInitial(initial as AgentMuxRpcStreamInitial<AgentMuxRpcStreamMethod>)
          } else {
            // Legacy dispatchers reject unknown fields before admitting a
            // reader. Keep this negotiation out of the consumer's frame stream.
            const refusal = (gzip || messageRuns || throughput) && response.error ? rpcResponseError(response) : null
            refusedOffer = refusal?.code === 'INVALID_CONTROL_REQUEST' &&
              (!!gzip || (messageRuns || throughput) && response.error?.code === -32602 && !refusal.controlFailure)
            if (!refusedOffer) handlers?.onFrame?.(response)
            if (finished) return
            responseDelivered = true; rpc.receive(response) }
        } else {
          if (!opened) throw new AgentMuxError('A regular RPC request received a second response.', 'CONTROL_PROTOCOL_ERROR')
          const notification = parseRpcRequest(value)
          if (notification.id !== undefined || notification.method !== 'system.subscription.event') throw new AgentMuxError('Expected an RPC subscription notification.', 'CONTROL_PROTOCOL_ERROR')
          const p = rpcRecord(notification.params, ['subscriptionId', 'method', 'sequence', 'event'], 'CONTROL_PROTOCOL_ERROR')
          if (p.subscriptionId !== subscriptionId || p.method !== method || p.sequence !== sequence + 1) throw new AgentMuxError('Subscription notification identity or sequence is invalid.', 'CONTROL_PROTOCOL_ERROR')
          sequence++
          const payload = gzip ? unpackTerminalSnapshot(p.event) : p.event
          const event = streamEvent(method as AgentMuxRpcStreamMethod, payload, initial, outputCursor, sent, appearancePrevious)
          if (method === 'settings.appearance.watch' && event.type === 'snapshot') {
            const observation = event.data as import('./public-rpc-settings-observation.js').AgentMuxAppearanceObservation
            appearancePrevious = { sourceId: observation.sourceId, revision: observation.revision }
          }
          if (event.type === 'output') outputCursor = (event.data as { endByte: number }).endByte
          handlers!.onFrame?.(payload === p.event ? notification : { ...notification, params: { ...p, event: payload } })
          if (finished) return
          handlers!.onEvent(event as AgentMuxRpcStreamEvent<AgentMuxRpcStreamMethod>)
          if (event.type === 'end') end()
          if (event.type === 'error') { const failure = event.error as { code: string; message: string; detail?: string; details?: unknown; candidates?: unknown; controlFailure?: unknown; logId?: string; creationFailure?: unknown; storageFailure?: unknown; executionFailure?: unknown };
            end(new AgentMuxRpcError(failure.message, failure.code, -32000, failure.details, failure.candidates, failure.detail,
              failure.controlFailure === undefined ? undefined : parseRpcControlFailure(failure.controlFailure), failure.logId,
              failure.creationFailure === undefined ? undefined : parseAgentMuxCreationFailure(failure.creationFailure),
              failure.storageFailure === undefined ? undefined : parseAgentMuxStorageFailure(failure.storageFailure),
              failure.executionFailure === undefined ? undefined : parseAgentExecutionFailure(failure.executionFailure))) }
        }
      } catch (error) { end(transportError(error)) }
    }
    // Register cancellation before transport admission. A late HTTP/SSH/Relay opening
    // still belongs to this exact cancelled reader and must never escape disposal.
    finalReader = { dispose: async () => { end(new AgentMuxError('RPC reader was cancelled; an admitted operation may still complete at its original owner.', 'CONTROL_CANCELLED')); await reader?.dispose() } }
    this.readers.add(finalReader)
    const rpc = new JSONRPCClient(payload => {
      // json-rpc-2.0 waits for send() before exposing its response promise. Opening
      // is independently owned here so cancelling a late opening can settle now.
      void (async () => {
        try {
          if ((route.endpoint.transport === 'ssh' || route.endpoint.transport === 'tailcat') && !(options.forwarding ?? this.forwarding)) {
            if (!route.stdio) {
              const channel = new AgentMuxRpcRemoteTransport(route.endpoint, route.endpoint.transport === 'ssh' ? agentMuxRpcSshArguments(route.endpoint) : undefined,
                () => { if (route.stdio === channel) { route.closedRemote = channel.remoteTransportObservation(); delete route.stdio } })
              route.stdio = channel
            }
            sharedDispatch = 'queued'
            const hostedFence = Object.hasOwn(AGENTMUX_HOSTED_RPC_METHODS, method) ? (body as { fence?: AgentMuxRuntimeFence }).fence : undefined
            const runtimeId = runtimeFence?.runtimeId ?? hostedFence?.runtimeId
            opening = route.stdio.open(payload, receive, end, controller.signal, () => { sharedDispatch = 'dispatched'; armDeadline() },
              { cancelOpening: true, ...(typeof runtimeId === 'string' && runtimeId ? { runtimeId } : {}) })
          } else if (route.endpoint.transport === 'unix' && !(options.forwarding ?? this.forwarding)) {
            // Each carrier serves every Session on this route. Observations can
            // back up either direction, and large prompts must not delay typing.
            const lane = options.traffic === 'terminal-input' ? 'unixInput' : options.traffic === 'prompt-input' ? 'unixPrompt' : 'unix'
            if (!route[lane]) {
              const socket = new Socket(), lifetime = new AbortController(), path = route.endpoint.path
              let connected = false
              const ready = Promise.resolve().then(async () => {
                await this.prepareUnix(lifetime.signal)
                lifetime.signal.throwIfAborted()
                await new Promise<void>(resolve => {
                  socket.once('connect', () => { connected = true; resolve() })
                  socket.connect({ path })
                })
              })
              const channel = new AgentMuxRpcStreamTransport({ input: socket, output: socket, close: () => socket.destroy() },
                () => { lifetime.abort(); if (route[lane] === channel) delete route[lane] }, { ready, failure: error => {
                  const failure = transportError(error, connected ? 'connection' : 'unix-connect')
                  return !connected && failure instanceof AgentMuxError
                    ? new AgentMuxError(failure.message, failure.code, failure.detail,
                      { disposition: 'not_applied', confirmedInputBytes: null }, failure.logId)
                    : failure
                } })
              route[lane] = channel
            }
            sharedDispatch = 'queued'
            opening = route[lane].open(payload, receive, end, controller.signal, () => { sharedDispatch = 'dispatched'; armDeadline() }, { cancelOpening: true })
          } else if (route.endpoint.transport === 'relay' && !(options.forwarding ?? this.forwarding)) {
            route.relay ??= createAgentMuxRpcRelayClient({ offer: route.endpoint.offer, ...(this.relayKeyPair ? { keyPair: this.relayKeyPair } : {}) })
            armDeadline()
            opening = route.relay.open(payload, receive, end, controller.signal, Boolean(handlers), options.relayReuseOnly,
              !credentials && !runtimeFence ? options[promptOpening] : undefined)
          } else {
            if (route.endpoint.transport === 'unix') {
              // Forwarded requests use separate authenticated channels. Only
              // preparation is certainly unwritten; handshake/dispatch retains
              // the forwarding transport's original outcome semantics.
              sharedDispatch = 'queued'
              await this.prepareUnix(controller.signal)
              sharedDispatch = undefined
            }
            armDeadline()
            opening = openRequest(route.endpoint, payload, receive, end, controller.signal, options.forwarding ?? this.forwarding)
          }
          reader = await opening
        } catch (error) { end(transportError(error)); return }
        if (finished) await reader.dispose()
      })().catch(error => end(transportError(error)))
      return Promise.resolve()
    })
    if (signal?.aborted) controller.abort()
    let response: JSONRPCResponse
    try { response = await rpc.requestAdvanced(request, undefined)
      const error = rpcResponseError(response); if (error) throw unavailableTransport ?? error
    } catch (error) {
      end(transportError(error))
      if (refusedOffer && !signal?.aborted && this.route === route && !this.closed) {
        return this.exchange(method, params, handlers, signal, options, route, true)
      }
      // A wire error cannot certify a request unwritten. A shared carrier may
      // even fail queued and dispatched requests with the same Error instance.
      if (!responseSeen && !handlers && !credentials && !runtimeFence && !(options.forwarding ?? this.forwarding)) {
        const current = () => !this.closed && !signal?.aborted && this.route === route && route.endpoint === endpoint
        const retry = options[promptOpening]
        if (method === 'runtime.owner.identity') noteInterruptedOwnerRead(params, current)
        if (retry && method === 'runtime.invoke' && sharedDispatch === 'queued') {
          if (current() && await retry(error) && current()) return this.exchange(method, params, handlers, signal, options, route)
          if (signal?.aborted) error = new AgentMuxError('The original request was cancelled before dispatch.', 'CONTROL_CANCELLED',
            undefined, { disposition: 'not_applied', confirmedInputBytes: null })
        }
      }
      if (!responseDelivered) retainUnconfirmedReply(error)
      throw error
    }
    return { response, reader: finalReader!, ...(subscriptionId === undefined ? {} : { subscriptionId }) }
  }
  async call<M extends AgentMuxRpcMethod>(method: M, params: AgentMuxRpcParams<M>, options: AgentMuxRpcCallOptions = {}): Promise<AgentMuxRpcResult<M>> {
    if ((this.endpoint.transport === 'ssh' || this.endpoint.transport === 'tailcat') && isLocalStorageCall(method, params))
      throw new AgentMuxError('Use the original local Unix endpoint for this storage operation.', 'CONTROL_PERMISSION_DENIED')
    if (method === 'agent.history.record.tier') params = parseAgentSessionTierInput(params) as AgentMuxRpcParams<M>
    if (isAgentMuxRpcDeviceMethod(method) && method !== 'device.hello' && method !== 'device.link' && this.endpoint.transport !== 'unix') {
      throw new AgentMuxError('Device management requires the local Unix endpoint and a local user. Nothing was connected or submitted.', 'CONTROL_PERMISSION_DENIED')
    }
    const body = rpcRecord(params)
    if (isAgentMuxRpcStream(method, body)) throw new AgentMuxError('This method returns a subscription; use subscribe().', 'INVALID_CONTROL_REQUEST')
    if (method === 'goal.decision') rpcControlRequest('goal.decision', body)
    if (method === 'app.focus') {
      const { kind } = rpcRecord(body.target)
      if (kind === 'recall' || kind === 'human-chat') rpcControlRequest('app.focus', body)
    }
    // Pin the target through both the offer and any legacy read.
    if (method === 'toolkit.inspect' && body.toolId === AGENT_OBSERVATION_TOOL_ID) params = { ...params }
    // An older owner treats a missing scope as a series write. Normalize before transport.
    const request = method === 'schedule.update' ? parseScheduleRpcParams('schedule.update', body) as AgentMuxRpcParams<M> : params
    // Only a private reply has an owner-side, atomic get-or-create for this
    // exact intent. Pin the caller and the operation before the first write.
    const route = this.route, caller = method === 'connection.reply' && (options.credentials ?? this.credentials)
    const rejoin = caller && typeof body.body === 'string' && body.ingressId === undefined &&
      route.endpoint.transport === 'unix' && !(options.forwarding ?? this.forwarding)
    const original = rejoin ? parseConnectionReplyInput('connection.reply', body) as AgentMuxRpcParams<M> : request
    const fence = options.runtimeFence ?? this.runtimeFence
    const pinned = rejoin ? { ...options, credentials: { ...caller }, ...(fence && { runtimeFence: structuredClone(fence) }) } : options
    let exchange
    try { exchange = await this.exchange(method, original, undefined, pinned.signal, pinned, route) }
    catch (error) {
      // No owner response. Rejoin once on a fresh local channel, never retry
      // a timeout, cancellation, refusal, malformed receipt or platform effect.
      if (!rejoin || this.closed || this.route !== route || pinned.signal?.aborted ||
          !isAgentMuxRpcReplyUnconfirmed(error) || !(error instanceof AgentMuxError) ||
          error.code !== 'CONTROL_CONNECTION_FAILED' || error.controlFailure?.disposition === 'not_applied') throw error
      // A failed second opening cannot prove the first call was unapplied.
      try { exchange = await this.exchange(method, original, undefined, pinned.signal, pinned, route) } catch { throw error }
    }
    try {
      const result = resultBody(method, exchange.response.result, original, pinned.credentials ?? this.credentials) as AgentMuxRpcResult<M>
      if (method === 'device.hello' && this.endpoint.transport === 'relay' && (result as AgentMuxRpcResult<'device.hello'>).hostId !== this.endpoint.offer.serverId) throw new AgentMuxError('The encrypted reply belongs to another original Host.', 'CONTROL_PROTOCOL_ERROR')
      return result
    }
    catch (error) { retainUnconfirmedReply(error); throw error }
    finally { await exchange.reader.dispose(); this.readers.delete(exchange.reader) }
  }
  async subscribe<M extends AgentMuxRpcStreamMethod>(method: M, params: AgentMuxRpcStreamParams<M>, handlers: AgentMuxRpcSubscriptionOptions<M>): Promise<AgentMuxRpcSubscription> {
    if (method === 'toolkit.watch' && rpcRecord(params).toolId === AGENT_OBSERVATION_TOOL_ID) params = { ...params }
    const exchange = await this.exchange(method, params, handlers as AgentMuxRpcSubscriptionOptions<AgentMuxRpcStreamMethod>, handlers.signal,
      { ...(handlers.runtimeFence === undefined ? {} : { runtimeFence: handlers.runtimeFence }), ...(handlers.forwarding ? { forwarding: handlers.forwarding } : {}), ...(handlers.credentials ? { credentials: handlers.credentials } : {}) })
    return { subscriptionId: exchange.subscriptionId!, dispose: async () => { await exchange.reader.dispose(); this.readers.delete(exchange.reader) } }
  }
  setSshRemoteCommand(command?: string): void {
    if (this.endpoint.transport === 'tailcat') return
    if (this.endpoint.transport !== 'ssh') throw new AgentMuxError('Only an SSH route has a remote command.', 'INVALID_CONTROL_REQUEST')
    const next = { ...this.endpoint }
    if (command === undefined) delete next.command
    else next.command = command
    agentMuxRpcSshArguments(next)
    this.route.endpoint = next
  }
  remoteTransportObservation(): RemoteTransportObservation | null {
    const route = this.route
    if (route.endpoint.transport !== 'ssh' && route.endpoint.transport !== 'tailcat') return null
    if (route.stdio) return route.stdio.remoteTransportObservation()
    return { ...(route.closedRemote ?? { state: 'unopened', transport: null, fallback: false, establishedAt: null }), observedAt: Date.now() }
  }
  async prepareSshRoute(endpoint: AgentMuxRpcRemoteEndpoint, expectedRuntimeId: string, signal?: AbortSignal): Promise<AgentMuxPreparedSshRoute> {
    if (this.endpoint.transport !== 'ssh' && this.endpoint.transport !== 'tailcat') throw new AgentMuxError('Only an existing remote connection can repair its route.', 'INVALID_CONTROL_REQUEST')
    if (endpoint.transport === 'ssh') { agentMuxRpcSshArguments(endpoint); if (endpoint.tailcat) agentMuxRpcTailcatArguments(endpoint.tailcat) }
    else agentMuxRpcTailcatArguments(endpoint)
    const previous = this.route, previousEndpoint = previous.endpoint, candidate: RpcRoute = { endpoint: { ...endpoint } }
    this.candidates.add(candidate)
    let consumed = false
    const dispose = async () => { if (consumed) return; consumed = true; this.candidates.delete(candidate); candidate.stdio?.dispose() }
    try {
      const response = await this.exchange('runtime.owner.identity', { expectedRuntimeId }, undefined, signal, {}, candidate)
      let owner: import('./hosted-client-contract.js').AgentMuxRuntimeOwnerIdentity
      try { owner = parseHostedRuntimeOwnerIdentity(rpcRecord(resultBody('runtime.owner.identity', response.response.result, { expectedRuntimeId })).owner) }
      finally { await response.reader.dispose(); this.readers.delete(response.reader) }
      if (owner.runtimeId !== expectedRuntimeId || owner.availability !== 'connected') throw new AgentMuxError('The candidate route did not confirm the original Runtime.', 'RUNTIME_OWNER_MISMATCH')
      return { owner, assertCurrent: () => {
        if (this.closed || consumed || this.route !== previous || previous.endpoint !== previousEndpoint) throw new AgentMuxError('The original remote route changed during candidate preparation.', 'RUNTIME_OWNER_CHANGED')
      }, activate: () => {
        // The configuration owner validates before its durable write. Adoption is
        // local and cannot fail after that write; future RPCs retain owner fences.
        if (consumed) return
        consumed = true; this.candidates.delete(candidate); this.route = candidate
        previous.stdio?.dispose()
      }, dispose }
    } catch (error) { await dispose(); throw error }
  }
  async dispose(): Promise<void> { if (this.closed) return; this.closed = true
    for (const route of [this.route, ...this.candidates]) { route.stdio?.dispose(); route.unix?.dispose(); route.unixInput?.dispose(); route.unixPrompt?.dispose(); route.relay?.dispose() }
    this.candidates.clear()
    await Promise.all([...this.readers].map(reader => reader.dispose())); this.readers.clear() }
}
export async function connectAgentMuxRpc(options: { endpoint?: AgentMuxRpcEndpoint; credentials?: AgentMuxRpcCredentials; runtimeFence?: AgentMuxRuntimeFence; relayKeyPair?: KeyPair; forwarding?: RpcForwardingSource;
  /** Local composition hook for each physical Unix channel, never each multiplexed request. */
  prepareUnixConnection?: (signal: AbortSignal) => Promise<void>
} = {}): Promise<AgentMuxRpcClient> {
  if (options.credentials) { rpcRecord(options.credentials, ['agentSessionId', 'capability']); rpcString(options.credentials.agentSessionId, 'Caller Session ID'); rpcString(options.credentials.capability, 'Caller capability') }
  const endpoint = options.endpoint ?? await resolveAgentMuxRpcEndpoint()
  const relayKeyPair = endpoint.transport === 'relay' ? options.relayKeyPair ?? await loadNativeRelayClientKeyPair() : undefined
  return new RpcClient(endpoint, options.credentials, options.runtimeFence, relayKeyPair, options.forwarding, options.prepareUnixConnection)
}
