import { timingSafeEqual } from 'node:crypto'
import { type Socket } from 'node:net'
import { createServer as createHttpServer, type Server as HttpServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { Readable, type Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createJSONRPCErrorResponse } from 'json-rpc-2.0'
import { AgentMuxError } from './errors.js'
import { AGENTMUX_CONTROL_REQUEST_TIMEOUT_MS } from './control.js'
import { defaultAgentMuxControlSocketPath } from './runtime-paths.js'
import { ControlEndpointPublication } from './control-endpoint-publication.js'
import type { AgentMuxControlEndpointState } from './control-endpoint-state.js'
import { AgentMuxRpcService, type AgentMuxRpcServiceOptions } from './public-rpc-service.js'
import { AgentMuxRpcDispatcher, AgentMuxRpcLines, rpcEncode, AGENTMUX_RPC_MAX_MESSAGE_BYTES,
  parseRpcRequest, parseRpcOpeningCancel, rpcRecord, rpcFailure, type AgentMuxRpcFrame, type AgentMuxRpcConnection } from './public-rpc-wire.js'
import { isAgentMuxRpcMethod, isAgentMuxRpcStream, type AgentMuxRpcStreamMethod, type AgentMuxRpcPrincipal } from './public-rpc.js'
import { RPC_FORWARD, RpcForwardingAuthority, receiveForwardedCall, type RpcForwardingPeer } from './rpc-forwarding.js'
import type { AgentMuxRelayGatewaySource } from './public-rpc-relay-contract.js'
import { CoreMeshNetworks } from './core-mesh-networks.js'

/** One physical writer. Pending producers retain their original frames, not encoded copies. */
function rpcWritableSender(output: Writable, encode: (frame: AgentMuxRpcFrame) => string, failed: () => void) {
  type Write = { frame: AgentMuxRpcFrame; resolve(): void; final: boolean }
  const pending = new Set<Write>()
  let current: Write | undefined, flushing = false, closed = false, ending = false
  const dispose = () => {
    if (closed) return
    closed = true
    output.off('drain', drained); output.off('close', dispose); output.off('error', fail)
    current?.resolve(); current = undefined
    for (const entry of pending) entry.resolve()
    pending.clear()
  }
  const fail = () => { dispose(); failed() }
  const complete = () => {
    const entry = current; current = undefined
    entry?.resolve()
    if (entry?.final) { dispose(); output.end() }
  }
  function drained() { complete(); flush() }
  function flush() {
    if (closed || current || flushing) return
    flushing = true
    try {
      for (const entry of pending) {
        pending.delete(entry)
        current = entry
        // Encode only at this producer's turn. The frame limit belongs to rpcEncode;
        // another legal frame's buffered bytes cannot make this frame invalid.
        const encoded = encode(entry.frame)
        const ready = output.write(encoded)
        if (closed) return
        if (!ready && current) return
        complete()
        if (closed) return
      }
    } catch { fail() }
    finally { flushing = false }
  }
  output.on('drain', drained); output.once('close', dispose); output.once('error', fail)
  return {
    dispose,
    send(frame: AgentMuxRpcFrame, final = false): Promise<void> {
      if (closed || ending || output.destroyed || output.writableEnded) return Promise.resolve()
      ending = final
      return new Promise(resolve => { pending.add({ frame, resolve, final }); flush() })
    }
  }
}

export type AgentMuxRpcHttpAuthorization = {
  principal: AgentMuxRpcPrincipal;
  /** Original device authority can revoke this request/Reader. */
  signal?: AbortSignal;
  /** Current original authority, independent of this request Reader's lifetime. */
  assertCurrent?(): void | Promise<void>;
  dispose?(): void | Promise<void>
}
export type AgentMuxRpcHttpOptions = {
  host: string; port: number;
  /** Shared bearer authorizes one local user, not separate devices. */
  token?: string;
  tls?: { key: string; cert: string };
  /** Standard Web seam; null leaves the request to the same RPC dispatcher. */
  route?(request: Request): Response | null | Promise<Response | null>;
  /** Original transport/device authority verifies headers/cookies and approves a stable identity. */
  authorize?(request: Request): AgentMuxRpcHttpAuthorization | null | Promise<AgentMuxRpcHttpAuthorization | null>
}
export type AgentMuxControlServerOptions = AgentMuxRpcServiceOptions & {
  socketPath?: string
  onControlEndpointState?(state: AgentMuxControlEndpointState): void
  /** HTTP is absent by default. Binding and authorization must both be explicit. */
  http?: AgentMuxRpcHttpOptions
  meshEndpoint?: import('./public-rpc-relay-contract.js').AgentMuxMeshEndpointSource
  relayGateway?: AgentMuxRelayGatewaySource
  meshState?: { directory: string; owner: import('./mesh-network.js').MeshOwner; write?: typeof import('./durable-write.js').durableWriteFile }
  /** One explicit original local peer. Request bodies cannot select an authority endpoint. */
  forwardingPeer?: RpcForwardingPeer
}
export function agentMuxRpcHttpOptions(env: Readonly<Record<string, string | undefined>> = process.env): AgentMuxRpcHttpOptions | undefined {
  const bind = env.AGENTMUX_RPC_HTTP_BIND, token = env.AGENTMUX_RPC_HTTP_TOKEN
  if (!bind && !token) return undefined
  if (!bind || !token) throw new AgentMuxError('HTTP RPC requires an explicit bind address and authorization token.', 'INVALID_CONTROL_REQUEST')
  let url: URL
  try { url = new URL(`http://${bind}`) } catch { throw new AgentMuxError('HTTP RPC bind address is invalid.', 'INVALID_CONTROL_REQUEST') }
  if (!url.port || url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
    throw new AgentMuxError('HTTP RPC requires host:port without a URL path.', 'INVALID_CONTROL_REQUEST')
  }
  return { host: url.hostname.replace(/^\[|\]$/gu, ''), port: Number(url.port), token }
}

/** The Desktop and headless hosts register the same public business service. */
export class AgentMuxControlServer {
  private readonly publication: ControlEndpointPublication
  private started = false
  private stopped = false
  private httpServer: HttpServer | undefined
  private readonly sockets = new Set<Socket>()
  private readonly externalReaders = new Set<() => void>()
  private readonly service: AgentMuxRpcService
  private readonly dispatcher: AgentMuxRpcDispatcher
  private readonly forwarding = new RpcForwardingAuthority()
  private httpFailure: AgentMuxError | null = null
  private readonly relayGateway: CoreMeshNetworks
  private readonly localPrincipal: AgentMuxRpcPrincipal = { kind: 'user', id: `local-user:${process.getuid?.() ?? 'current'}` }
  readonly path: string
  originalMeshReady() { return this.relayGateway.originalReady() }
  localMeshPeer(domain?: string) { return this.relayGateway.localPeer(domain) }
  constructor(private readonly options: AgentMuxControlServerOptions = {}, path?: string) {
    this.relayGateway = new CoreMeshNetworks(options.relayGateway, options.meshState, options.meshEndpoint ? { source: options.meshEndpoint, server: this } : undefined,
      options.nodePublishing?.meshProfile?.bind(options.nodePublishing))
    this.path = path ?? options.socketPath ?? defaultAgentMuxControlSocketPath()
    this.publication = new ControlEndpointPublication(this.path, socket => this.accept(socket), options.onControlEndpointState)
    this.service = new AgentMuxRpcService({ ...options, endpoint: { transport: 'unix', path: this.path }, endpointPublication: () => this.publication.state(), relayInspection: () => this.relayGateway.inspect(), meshNetwork: this.relayGateway,
      nodePublicationChanged: () => this.relayGateway.refreshNodeProfile() })
    this.dispatcher = new AgentMuxRpcDispatcher(this.service)
    if (options.http && (!options.http.host || !Number.isInteger(options.http.port) || options.http.port < 0 || options.http.port > 65535 ||
      (!options.http.authorize && (typeof options.http.token !== 'string' || !options.http.token || /[\r\n]/u.test(options.http.token))) ||
      options.http.authorize !== undefined && (typeof options.http.authorize !== 'function' || options.http.token !== undefined))) {
      throw new AgentMuxError('HTTP RPC requires explicit valid binding and authorization.', 'INVALID_CONTROL_REQUEST')
    }
  }
  get httpAddress(): { host: string; port: number } | null {
    const address = this.httpServer?.address()
    return address && typeof address === 'object' ? { host: address.address, port: address.port } : null
  }
  controlEndpointState(): AgentMuxControlEndpointState { return this.publication.state() }
  /** Borrow this server's original dispatcher from a trusted in-process Host composition. */
  async callRpc<M extends import('./public-rpc.js').AgentMuxRpcMethod>(method: M,
    params: import('./public-rpc.js').AgentMuxRpcParams<M>, context: import('./public-rpc-service.js').AgentMuxRpcCallContext): Promise<import('./public-rpc.js').AgentMuxRpcResult<M>> {
    return await this.service.call(method, params, context)
  }
  /** Original Host Connector only, never a wire RPC method. */
  async prepareMoteMainForCreator(target: import('./mote/preferences.js').MotePreferencesTarget, assertCurrent: () => void | Promise<void>): Promise<void> {
    await this.service.prepareMoteMainForCreator(target, assertCurrent)
  }
  /** Borrow this original dispatcher reader; the caller owns only its subscription. */
  async subscribeRpc<M extends import('./public-rpc.js').AgentMuxRpcStreamMethod>(method: M, params: Record<string, unknown>,
    emit: (event: import('./public-rpc.js').AgentMuxRpcStreamEvent<M>) => void | Promise<void>, context: import('./public-rpc-service.js').AgentMuxRpcCallContext) {
    return await this.service.subscribe(method, params, emit, context)
  }
  get httpUnavailable(): AgentMuxError | null { return this.httpFailure }
  async start(): Promise<void> {
    if (this.started) return
    await this.publication.start()
    if (this.stopped) throw new AgentMuxError('Control endpoint startup was stopped.', 'CONTROL_CANCELLED')
    this.started = true
    if (this.options.http) {
      try {
        const receive = (request: IncomingMessage, response: ServerResponse) => { void this.acceptHttp(request, response) }
        const http = this.options.http.tls ? createHttpsServer(this.options.http.tls, receive) : createHttpServer(receive)
        this.httpServer = http
        http.on('connection', socket => { if (this.stopped) { socket.destroy(); return }; this.sockets.add(socket); socket.once('close', () => this.sockets.delete(socket)) })
        await new Promise<void>((resolve, reject) => {
          const cancelled = () => reject(new AgentMuxError('HTTP endpoint startup was stopped.', 'CONTROL_CANCELLED'))
          http.once('close', cancelled); http.once('error', reject)
          http.listen(this.options.http!.port, this.options.http!.host, () => { http.off('close', cancelled); resolve() })
        })
        this.httpFailure = null
      } catch (error) {
        const http = this.httpServer; this.httpServer = undefined
        if (http?.listening) await new Promise<void>(resolve => http.close(() => resolve()))
        if (this.stopped) throw error
        this.httpFailure = new AgentMuxError('HTTP RPC is unavailable; the existing Unix service and Core remain available.',
          'CONTROL_UNAVAILABLE', error instanceof Error ? error.message : String(error))
      }
    }
    this.relayGateway.start(this.httpServer ? { server: this.httpServer, tls: this.options.http?.tls !== undefined } : undefined)
  }
  relayInspection(): import('./public-rpc-relay-contract.js').AgentMuxRelayInspection { return this.relayGateway.inspect() }
  async stop(): Promise<void> {
    this.stopped = true
    await this.relayGateway.stop()
    const http = this.httpServer; this.started = false; this.httpServer = undefined
    for (const socket of this.sockets) socket.destroy()
    await this.publication.stop()
    if (http) await new Promise<void>(resolve => http.close(() => resolve()))
    for (const release of [...this.externalReaders]) release()
    await this.service.dispose()
  }
  private connection(send: (frame: AgentMuxRpcFrame) => void | Promise<void>, close: () => void,
    transport: 'unix' | 'http' | 'relay', principal: AgentMuxRpcPrincipal = this.localPrincipal, authority?: AgentMuxRpcHttpAuthorization) {
    const controller = new AbortController()
    const subscriptions = new Map<string, { method: AgentMuxRpcStreamMethod; dispose(): void | Promise<void> }>()
    const context: AgentMuxRpcConnection = {
      lendForwarding: (original, request, destination) => this.forwarding.lend(original, request, destination),
      principal, transport, signal: authority?.signal ? AbortSignal.any([controller.signal, authority.signal]) : controller.signal,
      ...(authority?.assertCurrent ? { assertCurrent: authority.assertCurrent } : {}),
      stream: true, send, afterResponse: [],
      activate: (id, method, dispose) => { subscriptions.set(id, { method, dispose }) },
      cancel: async id => { const sub = subscriptions.get(id); if (!sub) return false
        subscriptions.delete(id); await sub.dispose(); return true }
    }
    let closed = false
    const result = { context, subscriptions, dispose: () => {
      if (closed) return; closed = true; controller.abort(); close()
      for (const { dispose } of subscriptions.values()) void Promise.resolve().then(dispose).catch(() => {})
      subscriptions.clear()
      authority?.signal?.removeEventListener('abort', revoked)
      void Promise.resolve().then(() => authority?.dispose?.()).catch(() => {})
    } }
    function revoked() { connection.dispose() }
    const connection = result
    authority?.signal?.addEventListener('abort', revoked, { once: true })
    if (authority?.signal?.aborted) connection.dispose()
    return connection
  }
  /** The original Host authenticates a device before lending this common dispatcher to a framed transport. */
  openAuthenticatedFrames(options: {
    authorization: AgentMuxRpcHttpAuthorization
    meshDomain?: string
    send(frame: AgentMuxRpcFrame): void | Promise<void>
    close(): void
  }): { receive(frame: unknown): Promise<void>; dispose(): void } {
    const authorization = options.authorization
    if (authorization.principal.kind !== 'device' || !authorization.principal.id || authorization.signal?.aborted) {
      throw new AgentMuxError('Relay RPC requires the original Host authenticated device.', 'CONTROL_PERMISSION_DENIED')
    }
    const channel = this.connection(options.send, options.close, 'relay', authorization.principal, authorization)
    const dispose = () => { this.externalReaders.delete(dispose); channel.dispose() }
    this.externalReaders.add(dispose)
    return {
      dispose,
      receive: async value => {
        if (channel.context.signal.aborted) return
        const context = { ...channel.context, ...(options.meshDomain === undefined ? {} : { meshDomain: options.meshDomain }), afterResponse: [] as Array<() => void | Promise<void>> }
        const response = await this.dispatcher.receive(value, context)
        if (context.signal.aborted) return
        if (response) await channel.context.send(response as AgentMuxRpcFrame)
        for (const flush of context.afterResponse) await flush()
      }
    }
  }
  private accept(socket: Socket): void {
    this.sockets.add(socket)
    const lines = new AgentMuxRpcLines()
    const writer = rpcWritableSender(socket, rpcEncode, () => channel.dispose())
    const channel = this.connection(frame => writer.send(frame), () => { writer.dispose(); socket.destroy() }, 'unix')
    socket.setTimeout(AGENTMUX_CONTROL_REQUEST_TIMEOUT_MS, () => channel.dispose())
    socket.on('error', () => channel.dispose())
    socket.once('end', () => { try { lines.end() } catch { /* An incomplete reader cannot own a business rollback. */ } channel.dispose() })
    let mode: 'ordinary' | 'authority' | 'forwarding' = 'ordinary'
    let authorityCurrent: Awaited<ReturnType<RpcForwardingAuthority['claim']>> | undefined
    let forwarded: ReturnType<AgentMuxControlServer['connection']> | undefined
    let delegated: Awaited<ReturnType<typeof receiveForwardedCall>> | undefined
    let activeCalls = 0
    const openingControllers = new Map<string | number, AbortController>()
    const releaseDelegation = () => { if (activeCalls === 0) { delegated?.dispose(); delegated = undefined } }
    socket.once('close', () => { this.sockets.delete(socket); channel.dispose(); forwarded?.dispose(); releaseDelegation() })
    const receive = async (value: unknown): Promise<void> => {
      let incoming = value
      const source = value && typeof value === 'object' && !Array.isArray(value) ? value as { method?: unknown } : undefined
      if (mode === 'ordinary' && source?.method === 'system.opening.cancel') {
        const requestId = parseRpcOpeningCancel(value)
        openingControllers.get(requestId)?.abort(new AgentMuxError(
          'The original opening reader was cancelled; admitted operations and shared carriers are retained.', 'CONTROL_CANCELLED'))
        return
      }
      if (source?.method === RPC_FORWARD.target) {
        if (mode !== 'ordinary') throw new AgentMuxError('Forwarding negotiation already ended.', 'CONTROL_PERMISSION_DENIED')
        const request = parseRpcRequest(value); rpcRecord(request.params, [])
        await channel.context.send({ jsonrpc: '2.0', id: request.id!, result: { instanceId: this.forwarding.instanceId } }); return
      }
      if (source?.method === RPC_FORWARD.claim) {
        if (mode !== 'ordinary') throw new AgentMuxError('A forwarding authority can only be claimed once.', 'CONTROL_PERMISSION_DENIED')
        mode = 'authority'
        const request = parseRpcRequest(value)
        authorityCurrent = await this.forwarding.claim(request.params, socket, channel.context.send)
        await channel.context.send({ jsonrpc: '2.0', id: request.id!, result: { principal: authorityCurrent.principal } }); return
      }
      if (mode === 'authority') {
        const request = parseRpcRequest(value)
        if (request.method !== RPC_FORWARD.current || !authorityCurrent) throw new AgentMuxError('This socket belongs to its original forwarding authority.', 'CONTROL_PERMISSION_DENIED')
        rpcRecord(request.params, []); await authorityCurrent()
        await channel.context.send({ jsonrpc: '2.0', id: request.id!, result: {} }); return
      }
      if (source?.method === RPC_FORWARD.call) {
        if (mode !== 'ordinary') throw new AgentMuxError('A forwarding grant authorizes only its exact original request.', 'CONTROL_PERMISSION_DENIED')
        mode = 'forwarding'
        if (!this.options.forwardingPeer) throw new AgentMuxError('The original trusted forwarding peer is unavailable. No local identity was substituted.', 'CONTROL_UNAVAILABLE')
        const request = parseRpcRequest(value)
        delegated = await receiveForwardedCall(this.options.forwardingPeer, request.params, this.forwarding.instanceId, channel.context.signal)
        if (request.id !== delegated.request.id) throw new AgentMuxError('The forwarded wire request identity changed.', 'CONTROL_PERMISSION_DENIED')
        if (socket.destroyed) { releaseDelegation(); return }
        forwarded = this.connection(channel.context.send, () => socket.destroy(), 'unix', delegated.principal,
          { principal: delegated.principal, signal: delegated.signal, assertCurrent: delegated.assertCurrent })
        incoming = delegated.request
      } else if (mode === 'forwarding') {
        const request = parseRpcRequest(value)
        if (!forwarded || request.method !== 'system.subscription.cancel') throw new AgentMuxError('A forwarding grant authorizes only its exact original request.', 'CONTROL_PERMISSION_DENIED')
      }
      const owner = forwarded ?? channel
      let openingId: string | number | undefined
      let openingStream = false
      try {
        const request = Array.isArray(incoming) ? undefined : parseRpcRequest(incoming)
        if (request && Object.hasOwn(request, 'id') && request.id !== null && isAgentMuxRpcMethod(request.method)) {
          openingId = request.id
          openingStream = isAgentMuxRpcStream(request.method, rpcRecord(request.params ?? {}))
        }
      } catch {
        // The dispatcher below owns malformed-frame validation and its original numeric error mapping.
      }
      const openingController = openingId === undefined ? undefined : new AbortController()
      if (openingId !== undefined) openingControllers.set(openingId, openingController!)
      const openingSignal = openingController ? AbortSignal.any([owner.context.signal, openingController.signal]) : undefined
      const context = { ...owner.context, afterResponse: [] as Array<() => void | Promise<void>>,
        ...(openingSignal ? { openingSignal, ...(openingStream ? { signal: openingSignal } : {}) } : {}) }
      let responded = false
      activeCalls++
      try {
        const response = await this.dispatcher.receive(incoming, context)
        if (context.signal.aborted) return
        if (response) { await owner.context.send(response as AgentMuxRpcFrame); responded = true }
        for (const flush of context.afterResponse) await flush()
      } catch (error) {
        if (responded) owner.dispose()
        else throw error
      } finally {
        if (openingId !== undefined && openingControllers.get(openingId) === openingController) openingControllers.delete(openingId)
        activeCalls--
        if (socket.destroyed || forwarded && forwarded.subscriptions.size === 0) releaseDelegation()
      }
    }
    socket.on('data', chunk => {
      try { lines.accept(chunk, value => {
        socket.setTimeout(0)
        void receive(value).catch(error => {
          releaseDelegation()
          if (!socket.destroyed) {
            const id = value && typeof value === 'object' && 'id' in value ? (value as { id: string }).id : null
            void Promise.resolve(channel.context.send(rpcFailure(id, error))).catch(() => channel.dispose())
          }
        })
      }) } catch {
        if (!socket.destroyed) void writer.send(createJSONRPCErrorResponse(null, -32700, 'Invalid JSON RPC frame.'), true)
      }
    })
  }
  private async authorized(request: Request): Promise<AgentMuxRpcHttpAuthorization | null> {
    if (this.options.http!.authorize) {
      const authorization = await this.options.http!.authorize(request)
      const principal = authorization?.principal
      if (principal && (principal.kind === 'user' || principal.kind === 'device') &&
        typeof principal.id === 'string' && principal.id.length > 0 && !principal.id.includes('\0') && !authorization!.signal?.aborted) return authorization
      await authorization?.dispose?.()
      return null
    }
    const received = request.headers.get('authorization'), expected = `Bearer ${this.options.http!.token}`
    return typeof received === 'string' && Buffer.byteLength(received) === Buffer.byteLength(expected) &&
      timingSafeEqual(Buffer.from(received), Buffer.from(expected)) ? { principal: this.localPrincipal } : null
  }
  private async acceptHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    response.setHeader('Cache-Control', 'no-store')
    const transport = new AbortController(), abort = () => transport.abort()
    response.once('close', abort); request.once('aborted', abort)
    let channel: ReturnType<AgentMuxControlServer['connection']> | undefined, streamed = false
    try {
      const chunks: Buffer[] = []; let size = 0
      for await (const chunk of request) {
        size += Buffer.byteLength(chunk)
        if (size > AGENTMUX_RPC_MAX_MESSAGE_BYTES) { response.writeHead(413); response.end(); return }
        chunks.push(chunk)
      }
      const body = Buffer.concat(chunks), headers = new Headers()
      for (const [key, value] of Object.entries(request.headers)) {
        for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) headers.append(key, item)
      }
      const protocol = this.options.http!.tls ? 'https' : 'http'
      const origin = `${protocol}://${request.headers.host ?? 'localhost'}`
      const web = new Request(new URL(request.url ?? '/', origin), { method: request.method ?? 'GET', headers,
        signal: transport.signal, ...(!['GET', 'HEAD'].includes(request.method ?? 'GET') ? { body: new Uint8Array(body) } : {}) })
      const routed = await this.options.http!.route?.(web.clone())
      if (routed) {
        for (const [key, value] of routed.headers) if (key !== 'set-cookie') response.setHeader(key, value)
        const cookies = routed.headers.getSetCookie(); if (cookies.length) response.setHeader('Set-Cookie', cookies)
        response.writeHead(routed.status)
        if (routed.body && request.method !== 'HEAD') await pipeline(Readable.fromWeb(routed.body as Parameters<typeof Readable.fromWeb>[0]), response)
        else response.end()
        return
      }
      let authorization: AgentMuxRpcHttpAuthorization | null
      try { authorization = await this.authorized(web.clone()) } catch (error) {
        const code = error instanceof Error ? (error as Error & { code?: unknown }).code : undefined
        const denied = code === 'CONTROL_PERMISSION_DENIED' || code === 'AGENT_CAPABILITY_INVALID'
        response.writeHead(denied ? 401 : code === 'CONTROL_OWNER_BUSY' ? 429 : 503)
        response.end(); return
      }
      if (!authorization) { response.writeHead(401); response.end(); return }
      const writer = rpcWritableSender(response, frame => `data: ${rpcEncode(frame).trimEnd()}\n\n`, () => channel!.dispose())
      channel = this.connection(frame => writer.send(frame), () => {
        writer.dispose(); if (!response.writableEnded) response.destroy()
      }, 'http', authorization.principal, authorization)
      response.once('close', () => channel!.dispose()); request.once('aborted', () => channel!.dispose())
      if (web.method !== 'POST' || new URL(web.url).pathname !== '/' || new URL(web.url).search) { response.writeHead(405, { Allow: 'POST' }); response.end(); return }
      if (web.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') { response.writeHead(415); response.end(); return }
      let value: unknown
      try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) }
      catch { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(createJSONRPCErrorResponse(null, -32700, 'Invalid JSON RPC body.'))); return }
      const result = await this.dispatcher.receive(value, channel.context)
      if (channel.context.signal.aborted) return
      streamed = channel.subscriptions.size > 0
      if (streamed) {
        response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
        if (result) await channel.context.send(result as AgentMuxRpcFrame)
        for (const flush of channel.context.afterResponse) await flush()
      } else {
        if (!result) response.writeHead(204)
        else { const encoded = rpcEncode(result as AgentMuxRpcFrame); response.setHeader('Content-Type', 'application/json'); response.write(encoded) }
        response.end()
      }
    } catch {
      if (!response.headersSent) { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(createJSONRPCErrorResponse(null, -32603, 'RPC transport failed.'))) }
      else response.destroy()
    } finally {
      if (!streamed) { channel?.dispose(); response.off('close', abort); request.off('aborted', abort) }
    }
  }
}
