import { packTerminalSnapshot, terminalSnapshotStream } from './attachment-snapshot-wire.js'
import { mintObjectId } from './object-id.js'
import { JSONRPCServer, createJSONRPCErrorResponse,
  type JSONRPCRequest, type JSONRPCResponse, type JSONRPCID } from 'json-rpc-2.0'
import { AgentMuxError } from './errors.js'
import { AGENT_OBSERVATION_TOOL_ID } from './output-throughput.js'
import { parseToolkitSnapshot, type ToolkitOutputSnapshot } from './toolkit.js'
import type { ContextReplyCheck } from './context/amux.js'
import { agentMuxControlTimeoutMs } from './control.js'
import { rpcRecord } from './rpc-business-codec.js'
import { AGENTMUX_RPC_CONTROL_METHODS, AGENTMUX_RPC_NATIVE_METHODS,
  isAgentMuxRpcStream, isAgentMuxRpcMethod, type AgentMuxRpcMethod, type AgentMuxRpcParams,
  type AgentMuxRpcStreamMethod, type AgentMuxRpcStreamEvent, type AgentMuxRpcPrincipal } from './public-rpc.js'
import { AgentMuxRpcService, type AgentMuxRpcCallContext } from './public-rpc-service.js'
import { encodeHostedValue } from './hosted-value.js'

export * from './public-rpc-frame.js'
import { AgentMuxRpcLines, AgentMuxRpcError, AGENTMUX_RPC_MAX_MESSAGE_BYTES, rpcEncode, rpcFailure, parseRpcRequest, isRpcId as validId, type AgentMuxRpcFrame } from './public-rpc-frame.js'

export type AgentMuxRpcConnection = {
  lendForwarding?(context: AgentMuxRpcCallContext, request: JSONRPCRequest, destination: { path: string; instanceId: string }): ReturnType<import('./rpc-forwarding.js').RpcForwardingSource>
  /** Trusted transport identity; JSON params cannot mint or replace it. */
  principal?: AgentMuxRpcPrincipal
  /** Actual receiving hop; a frame cannot assert its own provenance. */
  transport?: 'unix' | 'http' | 'relay'
  /** Original Mesh publisher's domain; supplied only by that local transport. */
  meshDomain?: string
  signal: AbortSignal
  /** Independent pre-admission opening lifetime; never the admitted business operation signal. */
  openingSignal?: AbortSignal
  /** Trusted original author restriction; JSON cannot supply a callback. */
  assertCurrent?(): void | Promise<void>
  /** Set only by the actual batch dispatcher, never by business parameters. */
  batchSize?: number
  beforeReply?(check: ContextReplyCheck): void
  stream: boolean
  send(frame: AgentMuxRpcFrame): void | Promise<void>
  activate(subscriptionId: string, method: AgentMuxRpcStreamMethod, dispose: () => void | Promise<void>): void
  cancel(subscriptionId: string): Promise<boolean>
  afterResponse: Array<() => void | Promise<void>>
}

/** Preserve the original v1 reader's exact key set without editing the shared
 * observation. Validate before dropping fields, including on forwarded watches. */
function originalThroughput(value: unknown): ToolkitOutputSnapshot {
  const snapshot = parseToolkitSnapshot(value)
  if (snapshot.kind !== 'throughput') throw new AgentMuxError('Expected a throughput observation.', 'CONTROL_PROTOCOL_ERROR')
  const { observation } = snapshot
  return { ...snapshot, observation: { ...observation, samples: observation.samples.map(({ at, outputTokens }) => ({ at, outputTokens })) } }
}

/** The maintained library owns dispatch and JSON-RPC errors; this edge enforces our business DTO. */
export class AgentMuxRpcDispatcher {
  private readonly server = new JSONRPCServer<AgentMuxRpcConnection>({ errorListener: () => {} })
  constructor(private readonly service: AgentMuxRpcService) {
    this.server.mapErrorToJSONRPCErrorResponse = (id, error) => rpcFailure(id, error) as import('json-rpc-2.0').JSONRPCErrorResponse
    for (const method of [...Object.keys(AGENTMUX_RPC_CONTROL_METHODS), ...Object.keys(AGENTMUX_RPC_NATIVE_METHODS)] as AgentMuxRpcMethod[]) {
      this.server.addMethodAdvanced(method, async (request, channel) => {
        try {
          const { caller, runtimeFence, acceptSnapshotEncoding, acceptMessageRunIds, acceptThroughputBuckets, ...params } = rpcRecord(request.params ?? {})
          const throughput = (method === 'toolkit.inspect' || method === 'toolkit.watch') && params.toolId === AGENT_OBSERVATION_TOOL_ID
          if (acceptThroughputBuckets !== undefined && (acceptThroughputBuckets !== true || !throughput))
            throw new AgentMuxError('Bucket coverage requires a throughput reader.', 'INVALID_CONTROL_REQUEST')
          if (acceptSnapshotEncoding !== undefined && (acceptSnapshotEncoding !== 'gzip' || !terminalSnapshotStream(method, params)))
            throw new AgentMuxError('Snapshot encoding requires a terminal subscription.', 'INVALID_CONTROL_REQUEST')
          if (acceptMessageRunIds !== undefined && (acceptMessageRunIds !== true || method !== 'message.events'))
            throw new AgentMuxError('Message Run references require a message event reader.', 'INVALID_CONTROL_REQUEST')
          const context: AgentMuxRpcCallContext = { signal: channel.signal, afterResponse: channel.afterResponse, responseId: request.id ?? null,
            ...(channel.openingSignal ? { openingSignal: channel.openingSignal } : {}),
            ...(channel.assertCurrent ? { assertCurrent: channel.assertCurrent } : {}),
            ...(channel.batchSize ? { batchSize: channel.batchSize } : {}),
            ...(channel.beforeReply ? { beforeReply: channel.beforeReply } : {}),
            ...(runtimeFence === undefined ? {} : { runtimeFence: rpcRecord(runtimeFence, ['runtimeId', 'ownerInstanceId']) as NonNullable<AgentMuxRpcCallContext['runtimeFence']> }),
            ...(channel.principal === undefined ? {} : { principal: channel.principal }),
            ...(channel.transport === undefined ? {} : { transport: channel.transport }),
            ...(channel.meshDomain === undefined ? {} : { meshDomain: channel.meshDomain }),
            ...(caller === undefined ? {} : { caller: rpcRecord(caller, ['agentSessionId', 'capability']) as NonNullable<AgentMuxRpcCallContext['caller']> }) }
          if (channel.lendForwarding) context.forwarding = (request, destination) => channel.lendForwarding!(context, request, destination)
          let result: unknown
          if (method === 'system.subscription.cancel') result = { disposed: await channel.cancel(String(params.subscriptionId ?? '')) }
          else if (isAgentMuxRpcStream(method, params)) {
            if (!channel.stream || !Object.hasOwn(request, 'id')) throw new AgentMuxError('A subscription requires a streaming request with an ID.', 'INVALID_CONTROL_REQUEST')
            const subscriptionId = mintObjectId()
            let opened = false, sequence = 0, pendingBytes = 0
            let pendingFailure: AgentMuxError | undefined, draining: Promise<void> | undefined
            const pending: Array<{ event: AgentMuxRpcStreamEvent<AgentMuxRpcStreamMethod>; bytes: number; resolve?: () => void }> = []
            const clear = () => { for (const item of pending.splice(0)) item.resolve?.(); pendingBytes = 0 }
            const drain = (): Promise<void> => {
              if (draining) return draining
              const task = (async () => {
                try {
                  while (pending.length && !channel.signal.aborted && !pendingFailure) {
                    const item = pending.shift()!
                    try { await channel.send({ jsonrpc: '2.0', method: 'system.subscription.event',
                      params: { subscriptionId, method, sequence: ++sequence, event: acceptSnapshotEncoding ? packTerminalSnapshot(item.event) : item.event } }) }
                    finally { pendingBytes = Math.max(0, pendingBytes - item.bytes); item.resolve?.() }
                  }
                  if (pendingFailure && !channel.signal.aborted) {
                    await channel.send({ jsonrpc: '2.0', method: 'system.subscription.event', params: { subscriptionId, method,
                      sequence: ++sequence, event: { type: 'error', error: { code: pendingFailure.code, message: pendingFailure.message } } } })
                    await channel.cancel(subscriptionId)
                  }
                } finally { if (channel.signal.aborted || pendingFailure) clear() }
              })()
              draining = task
              const settled = () => {
                if (draining !== task) return
                draining = undefined
                if (opened && pending.length && !channel.signal.aborted && !pendingFailure) {
                  void drain().catch(() => channel.cancel(subscriptionId))
                }
              }
              void task.then(settled, settled)
              return task
            }
            const progress = (event: AgentMuxRpcStreamEvent<AgentMuxRpcStreamMethod>): void | Promise<void> => {
              if (channel.signal.aborted || pendingFailure) return
              if (throughput && !acceptThroughputBuckets && event.type === 'snapshot') {
                try { event = { type: 'snapshot', data: originalThroughput(event.data) } }
                catch (error) {
                  pendingFailure = error instanceof AgentMuxError ? error : new AgentMuxError('Invalid throughput snapshot.', 'CONTROL_PROTOCOL_ERROR')
                  clear(); if (opened) void drain().catch(() => channel.cancel(subscriptionId)); return
                }
              }
              // All replay and live events share one bounded reader queue. A
              // synchronous journal may publish while an earlier write awaits drain.
              if ((method === 'system.metrics.watch' || method === 'toolkit.watch' || method === 'settings.appearance.watch') &&
                event.type === 'snapshot' && pending.at(-1)?.event.type === 'snapshot') {
                const previous = pending.pop()!; pendingBytes -= previous.bytes; previous.resolve?.()
              }
              const bytes = Buffer.byteLength(JSON.stringify(event)); pendingBytes += bytes
              if (pendingBytes > AGENTMUX_RPC_MAX_MESSAGE_BYTES) {
                pendingFailure = new AgentMuxError('Subscription exceeds its bounded reader budget. Reconnect from the last confirmed cursor.', 'CONTROL_PROTOCOL_ERROR')
                clear(); if (opened) void drain().catch(() => channel.cancel(subscriptionId)); return
              }
              let resolve: (() => void) | undefined
              const flushed = opened ? new Promise<void>(yes => { resolve = yes }) : undefined
              pending.push({ event, bytes, ...(resolve ? { resolve } : {}) })
              if (opened) void drain().catch(() => channel.cancel(subscriptionId))
              return flushed
            }
            const sub = await this.service.subscribe(method, params, progress, context)
            if (channel.signal.aborted || pendingFailure) { await sub.dispose(); if (pendingFailure) throw pendingFailure; return null }
            // Only the original continuation carries synthetic Uint8Array restore
            // bytes. Reuse the SDK value carrier without changing raw output frames.
            const initial = method === 'agent.output' ? { ...sub.initial,
              terminal: encodeHostedValue((sub.initial as import('./public-rpc.js').AgentMuxRpcOutputInitial).terminal) } : sub.initial
            try { rpcEncode({ jsonrpc: '2.0', id: request.id!, result: { subscriptionId, method, initial } }) }
            catch (error) { await sub.dispose(); throw error }
            channel.activate(subscriptionId, method, () => sub.dispose())
            result = { subscriptionId, method, initial }
            channel.afterResponse.push(async () => { opened = true
              await drain()
              if (!pendingFailure && !channel.signal.aborted) await sub.start?.()
            })
          } else if (method === 'toolkit.inspect' && throughput && !acceptThroughputBuckets) {
            const page = await this.service.call(method, params as AgentMuxRpcParams<typeof method>, context)
            result = { snapshot: originalThroughput(page.snapshot) }
          } else if (method === 'message.events' && !acceptMessageRunIds) {
            // Strict older peers reject unfamiliar reference keys. Keep this projection
            // at the wire edge so the owner and current readers share one journal read.
            const page = await this.service.call(method, params as AgentMuxRpcParams<typeof method>, context)
            result = { ...page, events: page.events.map(event => ({ ...event,
              messages: event.messages.map(({ senderRunId: _sender, recipientRunId: _recipient, ...original }) => original) })) }
          } else result = await this.service.call(method, params as AgentMuxRpcParams<typeof method>, context)
          const response = Object.hasOwn(request, 'id') ? { jsonrpc: '2.0' as const, id: request.id!, result } : null
          if (response) rpcEncode(response)
          return response
        } catch (error) { return Object.hasOwn(request, 'id') ? rpcFailure(request.id!, error) : null }
      })
    }
  }
  async receive(value: unknown, channel: AgentMuxRpcConnection): Promise<JSONRPCResponse | JSONRPCResponse[] | null> {
    if (Array.isArray(value)) {
      if (!value.length) return createJSONRPCErrorResponse(null, -32600, 'Empty RPC batch.')
      // The library collapses a single batch response. Retain the spec's array shape.
      const checks = new Map<number, ContextReplyCheck>()
      const results = await Promise.all(value.map((item, index) => this.receiveOne(item, {
        ...channel, stream: false, batchSize: value.length, beforeReply(check) { checks.set(index,check) }
      })))
      if (checks.size) await admitContextReplies(results,checks)
      const responses = results.filter((item): item is JSONRPCResponse => item !== null)
      return responses.length ? responses : null
    }
    let guard: ContextReplyCheck | undefined
    const response = await this.receiveOne(value, { ...channel, beforeReply(check) { guard = check } })
    if (guard && response && 'result' in response) {
      const results = [response]
      await admitContextReplies(results, new Map([[0,guard]]))
      return results[0]!
    }
    return response
  }
  private async receiveOne(value: unknown, channel: AgentMuxRpcConnection): Promise<JSONRPCResponse | null> {
    let request: JSONRPCRequest
    try { request = parseRpcRequest(value) } catch (error) {
      const numeric = error instanceof AgentMuxError && error.code === 'INVALID_CONTROL_REQUEST' ? -32602 : -32600
      const id = value && typeof value === 'object' && 'id' in value && validId(value.id) ? value.id : null
      return createJSONRPCErrorResponse(id, numeric, error instanceof Error ? error.message : 'Invalid RPC request.')
    }
    if (!isAgentMuxRpcMethod(request.method)) return Object.hasOwn(request, 'id')
      ? createJSONRPCErrorResponse(request.id!, -32601, 'Method not found.') : null
    // A finite intent is owned by its business owner after admission. Only
    // subscription establishment has an outer observation deadline; releasing
    // a reader never rolls back an admitted write or stops its Run.
    const params = rpcRecord(request.params ?? {})
    if (!isAgentMuxRpcStream(request.method, params)) return await this.server.receive(request, channel)
    const controller = new AbortController()
    let reject!: (error: AgentMuxError) => void
    const ended = new Promise<never>((_, no) => { reject = no })
    const abort = () => { controller.abort(); reject(new AgentMuxError('RPC reader was cancelled.', 'CONTROL_CANCELLED')) }
    channel.signal.addEventListener('abort', abort, { once: true })
    const method = request.method
    const duration = Object.hasOwn(AGENTMUX_RPC_CONTROL_METHODS, method)
      ? agentMuxControlTimeoutMs(AGENTMUX_RPC_CONTROL_METHODS[method as keyof typeof AGENTMUX_RPC_CONTROL_METHODS])
      : AGENTMUX_RPC_NATIVE_METHODS[method as keyof typeof AGENTMUX_RPC_NATIVE_METHODS] === 'long' ? 60_000 : 2_000
    const deadline = setTimeout(() => { controller.abort(); reject(new AgentMuxError('RPC reader establishment timed out; its owner and Runs are preserved.', 'CONTROL_TIMEOUT')) }, duration)
    try {
      if (channel.signal.aborted) abort()
      return await Promise.race([this.server.receive(request, { ...channel,
        signal: AbortSignal.any([channel.signal, controller.signal]) }), ended])
    } catch (error) { return Object.hasOwn(request, 'id') ? rpcFailure(request.id!, error) : null }
    finally { clearTimeout(deadline); channel.signal.removeEventListener('abort', abort) }

  }
}

async function admitContextReplies(results: (JSONRPCResponse | null)[], checks: Map<number,ContextReplyCheck>) {
  const roles = new Map<string,ContextReplyCheck>()
  const targets = new Map<string,ContextReplyCheck>()
  for (const [index, reader] of checks) {
    const reply = results[index]
    if (!reply || !('result' in reply)) continue
    targets.set(reader.target,reader)
    roles.set(reader.scope,reader)
  }
  if (!roles.size) return
  // Acquire each Home once in a stable order, even across a role change.
  // No subscription can be checked before a slower role has finished.
  const admit = async () => {
    const failures = new Map<string,unknown>()
    await Promise.all([...roles].map(async ([scope,reader]) => {
      try { await reader.authorize() } catch (error) { failures.set(scope,error) }
    }))
    for (const [index,reader] of checks) {
      const reply = results[index]
      if (!reply || !('result' in reply)) continue
      try {
        if (failures.has(reader.scope)) throw failures.get(reader.scope)
        reader.check()
      } catch (error) { results[index] = rpcFailure(reply.id,error) }
    }
  }
  const locked = [...targets.keys()].sort().reduceRight<() => Promise<void>>(
    (next,key) => () => targets.get(key)!.withRole(next), admit)
  await locked()
}
