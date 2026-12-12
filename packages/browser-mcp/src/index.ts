import { McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod/v4'
import { AgentMuxError, type AgentMuxRpcEndpoint, type AgentMuxRpcCredentials, type AgentMuxRpcParams, type AgentMuxRpcStreamInitial, type AgentMuxRpcStreamEvent } from '@agentmux/core'
import { connectBrowserSdk, BROWSER_RPC_CALL_METHODS, BROWSER_RPC_METHODS, type BrowserSdk } from '@agentmux/core/browser-sdk'

const identity = z.string().min(1).max(128)
function content(result: Record<string, unknown>, isError = false) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], structuredContent: result, ...(isError ? { isError: true } : {}) }
}
function errorFacts(error: unknown) {
  const e = error instanceof Error ? error : new Error('The original Browser request could not be confirmed.')
  return { code: 'code' in e && typeof e.code === 'string' ? e.code : 'BROWSER_ADAPTER_UNAVAILABLE', message: e.message,
    ...(e instanceof AgentMuxError ? { ...(e.detail === undefined ? {} : { detail: e.detail }), ...(e.controlFailure ? { controlFailure: e.controlFailure } : {}),
      ...('details' in e && e.details !== undefined ? { details: e.details } : {}), ...('candidates' in e && e.candidates !== undefined ? { candidates: e.candidates } : {}), ...(e.logId ? { logId: e.logId } : {}),
      ...(e.creationFailure ? { creationFailure: e.creationFailure } : {}), ...(e.storageFailure ? { storageFailure: e.storageFailure } : {}) } : {}) }
}
function failure(error: unknown) { return content({ error: errorFacts(error) }, true) }

// Leave room for the original identities, gap, cursor and omission notices.
// The opening snapshot can repeat every step of the final event.
const FOLLOW_PAYLOAD = 256 * 1024 - 4096
const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

/** One tool invocation observes an original stream, retaining its initial Gap and exact event sequences. */
async function followWindow(sdk: BrowserSdk, input: { operationId: string; afterSequence?: number; durationMs: number; maxEvents: number }, signal: AbortSignal) {
  let initial: AgentMuxRpcStreamInitial<'browser.follow'> | undefined, bytes = 0, finished = false
  let omittedEvent: { operationId: string; sequence: number; read: 'browser.inspect' } | undefined
  let reason: 'window-ended' | 'event-limit' | 'byte-limit' | 'event-too-large' | 'stream-ended' = 'window-ended'
  let afterSequence = input.afterSequence ?? 0, timer: ReturnType<typeof setTimeout> | undefined
  const events: AgentMuxRpcStreamEvent<'browser.follow'>[] = []
  let resolve!: () => void, reject!: (error: unknown) => void
  const done = new Promise<void>((accept, fail) => { resolve = accept; reject = fail })
  const finish = (why: typeof reason, error?: unknown) => {
    if (finished) return
    finished = true; reason = why
    if (timer) clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    error === undefined ? resolve() : reject(error)
  }
  const abort = () => finish('stream-ended', new AgentMuxError('This observation was cancelled. The original Browser operation was not stopped.', 'CONTROL_REQUEST_CANCELLED'))
  signal.addEventListener('abort', abort, { once: true })
  // Install rejection handling before any synchronous initial/event callback.
  void done.catch(() => {})
  let subscription: Awaited<ReturnType<BrowserSdk['follow']>> | undefined
  try {
    if (signal.aborted) abort()
    subscription = await sdk.follow({ operationId: input.operationId, ...(input.afterSequence === undefined ? {} : { afterSequence: input.afterSequence }) }, {
      signal,
      onInitial: value => { initial = value; if (!finished) timer = setTimeout(() => finish('window-ended'), input.durationMs) },
      onEvent: event => {
        if (finished) return
        const size = jsonBytes(event)
        if (size > FOLLOW_PAYLOAD) {
          if (event.type !== 'progress') {
            finish('stream-ended', new AgentMuxError('The terminal response exceeded this observation window. Inspect the original operation with browser.inspect.', 'CONTROL_FAILED'))
            return
          }
          // This event cannot fit even in an empty window. Name its exact
          // sequence separately from Core retention gaps and from received events.
          afterSequence = event.data.sequence
          omittedEvent = { operationId: input.operationId, sequence: afterSequence, read: 'browser.inspect' }
          finish('event-too-large')
          return
        }
        if (bytes + size > FOLLOW_PAYLOAD) { finish('byte-limit'); return }
        events.push(event); bytes += size
        if (event.type === 'progress') afterSequence = event.data.sequence
        if (event.type === 'end' || event.type === 'error') finish('stream-ended')
        else if (events.length >= input.maxEvents) finish('event-limit')
      },
      onEnd: error => finish('stream-ended', error)
    })
    await done
    const opening = initial?.runOperation && bytes + jsonBytes(initial) > FOLLOW_PAYLOAD
      ? { gap: initial.gap, omitted: { operationId: initial.runOperation.id, browserId: initial.runOperation.browserId,
          phase: initial.runOperation.phase, read: 'browser.inspect' } }
      : initial
    return { ...(opening === undefined ? {} : { initial: opening }), events, afterSequence, observation: reason,
      ...(omittedEvent ? { omittedEvent } : {}) }
  } finally {
    if (timer) clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    await subscription?.dispose()
  }
}

/** Uses one explicit endpoint and one original caller. Tool arguments cannot replace either identity. */
export async function createBrowserMcpServer(options: { endpoint: AgentMuxRpcEndpoint; credentials?: AgentMuxRpcCredentials }): Promise<McpServer> {
  const sdk = await connectBrowserSdk(options)
  const server = new McpServer({ name: 'agentmux-browser', version: '0.1.0' })
  server.server.onclose = () => { void sdk.dispose() }
  server.registerTool('browser_discover', { description: 'Read this configured endpoint’s Browser method availability and exact targets. No page is selected automatically. For embedded browser.run, runRequiresHandoff=true requires a person to hand over control in the Browser toolbar. Human input ownership alone does not establish this requirement. Discovery grants no access.', inputSchema: z.object({}).strict() },
    async (_args, ctx) => {
      const signal = ctx.mcpReq.signal
      const [catalog, targets] = await Promise.allSettled([sdk.discover(signal), sdk.call('browser.targets', {}, { signal })])
      const discovery = catalog.status === 'fulfilled' ? catalog.value : {
        availability: 'unknown', methods: BROWSER_RPC_METHODS, methodError: errorFacts(catalog.reason)
      }
      if (targets.status === 'fulfilled') return content({ ...discovery, targets: targets.value })
      const targetError = errorFacts(targets.reason)
      if (catalog.status === 'rejected') return content({ ...discovery, targetError, error: errorFacts(catalog.reason) }, true)
      return content({ ...discovery, targetError })
    })
  server.registerTool('browser_call', { description: 'Invoke an original Browser RPC method with its original params. Supply exact Browser/operation IDs. Caller identity and human approvals cannot be supplied here. Stop uses browser.stop with the original operationId. Cancelling this tool does not assert page cancellation. ' +
      'For browser.run, even without isError, check structuredContent.result.outcome.kind. For completed, verify the site’s result separately. For script-failed, stopped or indeterminate, call browser.inspect with structuredContent.result.runOperation.id. ' +
      'After a stop or unknown effect, inspect the original operation and page before continuing. Do not replay uncertain actions.',
    inputSchema: z.object({ method: z.enum(BROWSER_RPC_CALL_METHODS), params: z.record(z.string(), z.unknown()) }).strict() },
    async ({ method, params }, ctx) => {
      // JSON enters the existing typed RPC boundary here; its original service parsers validate business params.
      try {
        if (['caller', 'runtimeFence', 'approval'].some(field => Object.hasOwn(params, field))) {
          throw new AgentMuxError('MCP tool parameters cannot supply caller credentials, Runtime authority or human approval.', 'MCP_CONTROL_FIELDS_FORBIDDEN')
        }
        return content({ result: await sdk.call(method, params as AgentMuxRpcParams<typeof method>, { signal: ctx.mcpReq.signal }) })
      }
      catch (error) { return failure(error) }
    })
  server.registerTool('browser_follow', { description: 'Observe a bounded window of the original operation stream, preserving initial Gap and event sequences. Use browser.inspect for initial.omitted or omittedEvent. Resume at afterSequence, which includes explicitly omitted events. Expiry and cancellation end only this reader. Use browser.stop to stop that exact operation.',
    inputSchema: z.object({ operationId: identity, afterSequence: z.number().int().nonnegative().optional(), durationMs: z.number().int().min(1).max(2000).default(250), maxEvents: z.number().int().min(1).max(128).default(16) }).strict() },
    async (input, ctx) => { try { return content(await followWindow(sdk, { operationId: input.operationId, durationMs: input.durationMs, maxEvents: input.maxEvents, ...(input.afterSequence === undefined ? {} : { afterSequence: input.afterSequence }) }, ctx.mcpReq.signal)) } catch (error) { return failure(error) } })
  return server
}
