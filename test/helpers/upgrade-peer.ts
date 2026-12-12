import { IncomingMessage, Server } from 'node:http'
import { Socket } from 'node:net'
import { vi } from 'vitest'

// Exercise the actual upgrade handlers with a deterministic peer reset. Do not attach
// an error listener in the test: the server owns the socket after HTTP hands it off.
class DisconnectingPeer extends Socket {
  response = ''
  override _write(data: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void) {
    this.response += data.toString()
    process.nextTick(done, Object.assign(new Error('Peer disconnected'), { code: 'EPIPE' }))
  }
}

export function requestUpgrade(server: Server, url: string, authorization?: string) {
  const peer = new DisconnectingPeer()
  const closed = new Promise<void>(resolve => peer.once('close', () => resolve()))
  const request = new IncomingMessage(peer)
  request.url = url
  if (authorization) request.headers.authorization = authorization
  server.emit('upgrade', request, peer, Buffer.alloc(0))
  return { peer, closed }
}

// Capture only the real loopback server created by the fixture. No test access
// to its private capabilities or production hooks is required.
export async function refusedUpgrade<T>(start: () => Promise<T>) {
  const listen = vi.spyOn(Server.prototype, 'listen')
  try {
    const fixture = await start()
    const [server] = listen.mock.instances
    if (!(server instanceof Server) || listen.mock.instances.length !== 1) throw Error('Expected one new HTTP listener')
    const { peer, closed } = requestUpgrade(server, '/outside')
    await closed
    return { fixture, response: peer.response }
  } finally { listen.mockRestore() }
}
