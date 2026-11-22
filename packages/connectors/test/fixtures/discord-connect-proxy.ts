import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export async function loopbackCertificate() {
  const root = await mkdtemp(join(tmpdir(), 'connector-tls-'))
  try {
    const keyPath = join(root, 'key.pem'), certPath = join(root, 'cert.pem')
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
      '-keyout', keyPath, '-out', certPath], { stdio: 'ignore' })
    const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)])
    return { key, cert }
  } finally { await rm(root, { recursive: true, force: true }) }
}

/** A real CONNECT tunnel with no route beyond the fixture's exact listen port. */
export async function discordConnectProxy(port: number, status: (target: string) => number = () => 200) {
  const server = createServer(), tunnels: string[] = [], authorization: string[] = []
  const open = new Set<import('node:stream').Duplex>()
  server.on('connect', (request, client, head) => {
    const authority = request.url
    if (authority !== `localhost:${port}` && authority !== `127.0.0.1:${port}`) {
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
      return
    }
    authorization.push(String(request.headers['proxy-authorization'] ?? ''))
    const code = status(authority)
    if (code !== 200) {
      client.end(`HTTP/1.1 ${code} CONNECT rejected\r\nContent-Length: 0\r\n\r\n`)
      return
    }
    const destination = connect(port, '127.0.0.1', () => {
      tunnels.push(authority)
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) destination.write(head)
      client.pipe(destination).pipe(client)
    })
    open.add(client); open.add(destination)
    for (const [socket, peer] of [[client, destination], [destination, client]] as const) {
      socket.on('error', () => peer.destroy())
      socket.once('close', () => { open.delete(socket); peer.destroy() })
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  return { url: `http://127.0.0.1:${address.port}`, tunnels, authorization, close: async () => {
    for (const socket of open) socket.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
  } }
}
