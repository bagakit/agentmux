import type { IncomingMessage, Server } from 'node:http'
import { closeUpgrade, rejectUpgrade } from './upgrade.js'
import { mintObjectId } from '@agentmux/identity'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import { base64EncryptedWireByteLength } from './encrypted-channel.js'

export interface RelayConnectionInfo { readonly address?: string; readonly userAgent?: string }

/** Mirrors the RPC frame budget in Core, which depends on this package. */
export const RELAY_MAX_RPC_FRAME_BYTES = 64 * 1024 * 1024
/** Client requests remain unauthenticated until the original endpoint completes E2EE admission. */
export const CLIENT_SOCKET_MAX_PAYLOAD = 16 * 1024 * 1024
/** An admitted publisher may forward one maximal RPC frame as base64 ciphertext. */
export const SERVER_SOCKET_MAX_PAYLOAD = base64EncryptedWireByteLength(RELAY_MAX_RPC_FRAME_BYTES)
/** In-flight bytes toward one reader, independent of cumulative connection lifetime. */
export const RELAY_FORWARD_HIGH_WATER_MARK = 16 * 1024 * 1024
export const RELAY_FORWARD_LOW_WATER_MARK = 4 * 1024 * 1024

export interface RelayRouterOptions {
  /** Original admission owner decides known routes; arbitrary URL ids never register publishers. */
  acceptsServer(serverId: string): boolean
  authorizePublisher(request: IncomingMessage, serverId: string): boolean | Promise<boolean>
  /** The existing local adapter owns replace semantics; remote publishers retain a healthy incumbent. */
  publisherCollision: 'replace' | 'reject'
  canRouteClient?(serverId: string, originPeerId?: string): boolean
  isLocalOrigin?(originPeerId: string): boolean
  openRemoteClient?(serverId: string, signal: AbortSignal, originPeerId?: string): Promise<WebSocket>
  publisherChanged?(serverId: string, generation: string | null): void
}

type Upgrade = (request: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void
type ListenerOptions = {
  /** Omit on borrowed listeners. Their host owns all unmatched requests. */
  unmatched?: 403 | 404
  upgradeRoutes?: ReadonlyMap<string, (path: URL, ...args: Parameters<Upgrade>) => void>
}

type Pair = {
  client: WebSocket; data?: WebSocket; pending: { data: RawData; binary: boolean }[]
  bytes: number; timer: NodeJS.Timeout; info: RelayConnectionInfo
}
type Publisher = { control?: WebSocket; generation?: string; pairs: Map<string, Pair> }

/**
 * V2 routing shared by local, gateway and edge hosts. The host retains HTTP/TLS,
 * publisher admission and lifecycle; encrypted endpoint RPC remains opaque here.
 */
export function createRelayRouter(options: RelayRouterOptions) {
  const clients = new WebSocketServer({ noServer: true, maxPayload: CLIENT_SOCKET_MAX_PAYLOAD, perMessageDeflate: false })
  const publishers = new WebSocketServer({ noServer: true, maxPayload: SERVER_SOCKET_MAX_PAYLOAD, perMessageDeflate: false })
  const routes = new Map<string, Publisher>()
  const forwarded = new WeakMap<WebSocket, number>()
  const drainTimers = new Set<NodeJS.Timeout>()
  const attachments = new Map<Server, Upgrade>()
  const bridges = new Set<() => void>()
  let disposed = false
  const byteLength = (data: RawData) => Array.isArray(data) ? data.reduce((sum, part) => sum + part.byteLength, 0) : data.byteLength
  const send = (socket: WebSocket | undefined, data: RawData | string, binary = false) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false
    if (socket.bufferedAmount > 8 * 1024 * 1024) { socket.close(4008, 'Reader exceeded its budget'); return false }
    socket.send(data, { binary }, error => { if (error) socket.terminate() })
    return true
  }
  const forward = (source: WebSocket, target: WebSocket, data: RawData, binary: boolean) => {
    if (target.readyState !== WebSocket.OPEN) return
    forwarded.set(target, (forwarded.get(target) ?? 0) + byteLength(data))
    target.send(data, { binary }, error => { if (error) target.terminate() })
    if (target.bufferedAmount <= RELAY_FORWARD_HIGH_WATER_MARK || source.isPaused) return
    source.pause()
    const timer = setInterval(() => {
      if (target.readyState === WebSocket.OPEN && target.bufferedAmount > RELAY_FORWARD_LOW_WATER_MARK) return
      clearInterval(timer); drainTimers.delete(timer); source.resume()
    }, 25)
    drainTimers.add(timer)
  }
  // A single bounded opaque bridge serves Mesh hop sockets and remote V2 ingress.
  const bridge = (source: WebSocket, opening: (signal: AbortSignal) => Promise<WebSocket>) => {
    const lifetime = new AbortController()
    let target: WebSocket | undefined, pending: { data: RawData; binary: boolean }[] = [], bytes = 0, closed = false
    const close = () => {
      if (closed) return
      closed = true; bridges.delete(close); lifetime.abort()
      source.close(4001, 'Connection ended'); target?.close(4001, 'Connection ended')
      pending = []
    }
    bridges.add(close)
    source.on('message', (data, binary) => {
      if (closed) return
      if (target) { forward(source, target, data, binary); return }
      bytes += byteLength(data)
      if (bytes > 8 * 1024 * 1024 || pending.length >= 128) { close(); return }
      pending.push({ data, binary })
    })
    source.once('close', close); source.on('error', close)
    void opening(lifetime.signal).then(socket => {
      if (closed) { socket.terminate(); return }
      target = socket
      socket.on('message', (data, binary) => { if (!closed) forward(socket, source, data, binary) })
      socket.once('close', close); socket.on('error', close)
      for (const frame of pending) forward(source, socket, frame.data, frame.binary)
      pending = []; bytes = 0
      socket.resume()
    }).catch(close)
    return close
  }
  const notify = (route: Publisher, message: unknown) => send(route.control, JSON.stringify(message))
  const drop = (route: Publisher, id: string) => {
    const pair = route.pairs.get(id)
    if (!pair) return
    route.pairs.delete(id); clearTimeout(pair.timer)
    pair.client.close(4001, 'Connection ended'); pair.data?.close(4001, 'Connection ended')
    notify(route, { type: 'disconnected', connectionId: id })
  }
  const acceptClient = (serverId: string, ws: WebSocket, info: RelayConnectionInfo = {}, localOnly = false) => {
    const route = routes.get(serverId)
    if (!route?.control || route.control.readyState !== WebSocket.OPEN) {
      if (!localOnly && options.openRemoteClient && options.canRouteClient?.(serverId)) bridge(ws, signal => options.openRemoteClient!(serverId, signal))
      else ws.close(4001, 'Publisher reconnecting')
      return
    }
    if (route.pairs.size >= 128) { ws.close(4008, 'Publisher connection budget'); return }
    const key = mintObjectId()
    const { address, userAgent } = info
    const current: Pair = { client: ws, pending: [], bytes: 0, timer: setTimeout(() => drop(route, key), 10000),
      info: { ...(address ? { address } : {}), ...(userAgent ? { userAgent } : {}) } }
    route.pairs.set(key, current); notify(route, { type: 'connected', connectionId: key })
    ws.on('message', (data, binary) => {
      if (current.data) { forward(ws, current.data, data, binary); return }
      current.bytes += byteLength(data)
      if (current.bytes > 8 * 1024 * 1024 || current.pending.length >= 128) { drop(route, key); return }
      current.pending.push({ data, binary })
    })
    ws.once('close', () => drop(route, key))
  }
  const listener = ({ unmatched, upgradeRoutes }: ListenerOptions): Upgrade => (request, socket, head) => {
    let url: URL
    try { url = new URL(request.url ?? '/', 'http://localhost') }
    catch { if (unmatched) rejectUpgrade(socket, 400); return }
    if (url.pathname !== '/ws') {
      const handle = upgradeRoutes?.get(url.pathname)
      if (handle) {
        try { handle(url, request, socket, head) } catch { socket.destroy() }
      } else if (unmatched) rejectUpgrade(socket, unmatched)
      return
    }
    let handedOff = false
    void (async () => {
      const role = url.searchParams.get('role'), id = url.searchParams.get('connectionId'), serverId = url.searchParams.get('serverId')
      const originPeerId = url.searchParams.get('originPeerId')
      if (originPeerId !== null && (role !== 'client' || !/^[0-9a-f]{64}$/u.test(originPeerId))) { rejectUpgrade(socket); return }
      const remote = originPeerId !== null && !options.isLocalOrigin?.(originPeerId)
      if (disposed || url.searchParams.get('v') !== '2' || !serverId ||
        !(remote ? options.canRouteClient?.(serverId, originPeerId) : options.acceptsServer(serverId) || role === 'client' && !originPeerId && options.canRouteClient?.(serverId)) ||
        role !== 'client' && role !== 'server' || role === 'client' && id || url.searchParams.has('connectionId') && !id ||
        [...url.searchParams.keys()].some(key => !['role', 'connectionId', 'serverId', 'v', 'originPeerId'].includes(key) || url.searchParams.getAll(key).length !== 1)) { rejectUpgrade(socket); return }
      if (role === 'server') {
        // Only our path is ours to protect while admission is pending on a shared server.
        socket.on('error', closeUpgrade)
        let authorized: boolean
        try { authorized = await options.authorizePublisher(request, serverId) }
        finally { socket.off('error', closeUpgrade) }
        if (!authorized) { rejectUpgrade(socket); return }
      }
      if (disposed || socket.destroyed || role === 'server' && !options.acceptsServer(serverId)) { rejectUpgrade(socket); return }
      const route = routes.get(serverId)
      // A data socket must attach to this original server's original pair.
      const pair = id ? route?.pairs.get(id) : undefined
      if (role === 'server' && id && !pair || role === 'client' && !remote && route && route.pairs.size >= 128) { rejectUpgrade(socket); return }
      if (options.publisherCollision === 'reject' && role === 'server' &&
          (id ? pair?.data?.readyState === WebSocket.OPEN : route?.control?.readyState === WebSocket.OPEN)) { rejectUpgrade(socket, 409); return }
      const owner = role === 'server' ? publishers : clients
      handedOff = true
      owner.handleUpgrade(request, socket, head, ws => {
        if (disposed) { ws.close(1001, 'Relay stopped'); return }
        let alive = true, drained = 0
        const heartbeat = setInterval(() => {
          const progress = (forwarded.get(ws) ?? 0) - ws.bufferedAmount
          if (!alive && !ws.isPaused && progress <= drained) { ws.terminate(); return }
          alive = false; drained = progress; ws.ping()
        }, 15000)
        ws.on('pong', () => { alive = true })
        ws.once('close', () => clearInterval(heartbeat))
        ws.on('error', () => ws.terminate())
        if (role === 'server' && !id) {
          const original: Publisher = route ?? { pairs: new Map() }
          routes.set(serverId, original)
          original.control?.close(4001, 'Control replaced'); original.control = ws
          original.generation = mintObjectId(); options.publisherChanged?.(serverId, original.generation)
          notify(original, { type: 'sync', connectionIds: [...original.pairs.keys()] })
          ws.on('message', data => { try { if (JSON.parse(data.toString()).type === 'ping') send(ws, JSON.stringify({ type: 'pong' })) } catch { ws.close(4002, 'Invalid control frame') } })
          ws.once('close', () => {
            if (original.control !== ws) return
            routes.delete(serverId)
            original.control = undefined; original.generation = undefined; options.publisherChanged?.(serverId, null)
            for (const key of [...original.pairs.keys()]) drop(original, key)
          })
          return
        }
        if (role === 'server' && id && pair && route) {
          const current = pair
          current.data?.close(4001, 'Data replaced'); current.data = ws; clearTimeout(current.timer)
          for (const frame of current.pending) forward(current.client, ws, frame.data, frame.binary)
          current.pending = []; current.bytes = 0
          ws.on('message', (data, binary) => { if (current.data === ws) forward(ws, current.client, data, binary) })
          ws.once('close', () => { if (current.data === ws) drop(route, id) })
          return
        }
        if (remote && options.openRemoteClient) { bridge(ws, signal => options.openRemoteClient!(serverId, signal, originPeerId)); return }
        acceptClient(serverId, ws, { address: request.socket.remoteAddress?.replace(/^::ffff:/u, ''), ...(request.headers['user-agent'] ? { userAgent: request.headers['user-agent'] } : {}) }, originPeerId !== null)
      })
    })().catch(() => {
      if (handedOff) socket.destroy()
      else rejectUpgrade(socket)
    })
  }
  return {
    attach(server: Server, options: ListenerOptions = {}) {
      if (disposed) throw new Error('Relay router is stopped.')
      if (attachments.has(server)) throw new Error('Relay router is already attached.')
      const onUpgrade = listener(options)
      attachments.set(server, onUpgrade)
      server.on('upgrade', onUpgrade)
      return { detach() {
        if (attachments.get(server) !== onUpgrade) return
        attachments.delete(server)
        server.off('upgrade', onUpgrade)
      } }
    },
    acceptClient, bridge,
    revokePublisher(serverId: string) { const route = routes.get(serverId); if (!route) return; for (const id of [...route.pairs.keys()]) drop(route,id); route.control?.terminate() },
    localPublishers: () => [...routes].flatMap(([serverId, route]) => route.control?.readyState === WebSocket.OPEN && route.generation ? [{ serverId, generation: route.generation }] : []),
    connectionInfo(serverId: string, connectionId: string): RelayConnectionInfo | undefined {
      const info = routes.get(serverId)?.pairs.get(connectionId)?.info
      return info ? { ...info } : undefined
    },
    async stop(): Promise<void> {
      if (disposed) return
      disposed = true
      for (const [server, onUpgrade] of attachments) server.removeListener('upgrade', onUpgrade)
      attachments.clear()
      for (const close of [...bridges]) close()
      for (const timer of drainTimers) clearInterval(timer)
      drainTimers.clear()
      for (const route of routes.values()) {
        for (const id of [...route.pairs.keys()]) drop(route, id)
        route.control?.terminate()
      }
      for (const sockets of [clients, publishers]) for (const socket of sockets.clients) socket.terminate()
      await Promise.all([clients, publishers].map(sockets => new Promise<void>(resolve => sockets.close(() => resolve()))))
      routes.clear()
    },
  }
}

/** Borrow a listener while owning this original router's sockets. */
export function attachRelayRouter(server: Server, options: RelayRouterOptions) {
  const router = createRelayRouter(options)
  router.attach(server)
  return router
}
