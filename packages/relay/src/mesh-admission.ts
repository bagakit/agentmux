import { randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import { decrypt, deriveSharedKey, encrypt, exportPublicKey, generateKeyPair, importPublicKey } from './crypto.js'
import {
  meshObject, meshChallenge, meshString, parseRelayMeshAdmissionReceipt, parseRelayMeshAdmissionRequest,
  relayMeshPeerId, signMesh, signRelayMeshAdmissionRequest, verifyMesh,
  type RelayMeshAdmissionReceipt, type RelayMeshAdmissionRequest, type RelayMeshEndpoint, type RelayMeshIdentity,
} from './mesh-protocol.js'

export const MESH_ADMISSION_PATH = '/mesh/admission'
const timeoutMs = 5000
const maxReceiptBytes = 768 * 1024
const maxRequestBytes = 2048
const unavailable = () => new Error('The original Mesh management Core did not confirm this request.')
const challenge = () => randomBytes(24).toString('base64url')
type Route = { networkId: string; authorityPublicKey: string; identity: RelayMeshIdentity; current(): boolean }
export type MeshAdmissionDestination = Route & (
  { receive(request: RelayMeshAdmissionRequest): RelayMeshAdmissionReceipt | Promise<RelayMeshAdmissionReceipt> } |
  { issuer: RelayMeshEndpoint }
)

function entryProof(networkId: string, authorityPublicKey: string, nonce: string) {
  return { purpose: 'agentmux-relay-mesh-admission-entry/1', networkId, authorityPublicKey, nonce }
}

function connect(endpoint: RelayMeshEndpoint, maxPayload: number) {
  const ws = new WebSocket(`${endpoint.useTls ? 'wss' : 'ws'}://${endpoint.endpoint}${MESH_ADMISSION_PATH}`,
    { maxPayload, handshakeTimeout: timeoutMs, perMessageDeflate: false })
  ws.on('error', () => ws.terminate())
  return ws
}

export async function requestMeshAdmission(
  endpoint: RelayMeshEndpoint, networkId: string, operationId: string, authorityPublicKey: string, entryPeerId: string,
  identity: RelayMeshIdentity, signal?: AbortSignal,
): Promise<RelayMeshAdmissionReceipt> {
  signal?.throwIfAborted()
  const ws = connect(endpoint, maxReceiptBytes)
  const entryNonce = challenge(), clientKey = generateKeyPair()
  try {
    return await new Promise<RelayMeshAdmissionReceipt>((resolve, reject) => {
      let verifiedEntry = false, issuerNonce: string | undefined
      const timer = setTimeout(() => ws.terminate(), timeoutMs).unref()
      const abort = () => ws.terminate()
      signal?.addEventListener('abort', abort, { once: true })
      ws.once('close', () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        reject(unavailable())
      })
      ws.once('open', () => ws.send(JSON.stringify({ nonce: entryNonce })))
      ws.on('message', (data, binary) => {
        try {
          if (binary) throw unavailable()
          const value: unknown = JSON.parse(data.toString())
          if (!verifiedEntry) {
            const proof = meshObject(value, ['publicKey', 'signature']), publicKey = meshString(proof.publicKey)
            if (relayMeshPeerId(publicKey) !== entryPeerId ||
                !verifyMesh(entryProof(networkId, authorityPublicKey, entryNonce), proof.signature, publicKey)) throw unavailable()
            verifiedEntry = true
            ws.send('{"ready":true}')
            return
          }
          if (!issuerNonce) {
            issuerNonce = meshChallenge(meshObject(value, ['challenge']).challenge)
            ws.send(JSON.stringify(signRelayMeshAdmissionRequest(networkId, operationId, identity,
              issuerNonce, authorityPublicKey, exportPublicKey(clientKey.publicKey))))
            return
          }
          const reply = meshObject(value, ['publicKey', 'ciphertext'])
          const key = deriveSharedKey(clientKey.secretKey, importPublicKey(meshString(reply.publicKey)))
          const clear = decrypt(key, Uint8Array.from(Buffer.from(meshString(reply.ciphertext), 'base64')).buffer)
          resolve(parseRelayMeshAdmissionReceipt(JSON.parse(Buffer.from(clear).toString()), authorityPublicKey,
            { networkId, operationId, peerId: identity.peerId, challenge: issuerNonce }))
        } catch (error) { reject(error) }
      })
    })
  } finally { ws.terminate() }
}

function forward(client: WebSocket, destination: MeshAdmissionDestination & { issuer: RelayMeshEndpoint }) {
  const issuer = connect(destination.issuer, maxReceiptBytes)
  client.once('close', () => issuer.terminate())
  issuer.once('close', () => client.close())
  let step = 0
  issuer.once('open', () => issuer.send(JSON.stringify({ nonce: challenge() })))
  issuer.on('message', (data, binary) => {
    if (binary || !destination.current() || step !== 0 && step !== 1 && step !== 3) { client.terminate(); return }
    step++
    if (step === 1) issuer.send('{"ready":true}')
    else if (client.readyState === WebSocket.OPEN) client.send(data, { binary: false })
  })
  client.once('message', (data, binary) => {
    if (binary || step !== 2 || issuer.readyState !== WebSocket.OPEN || !destination.current()) { client.terminate(); return }
    step++
    issuer.send(data, { binary: false })
  })
}

/** A separate one-request channel with no Router, topology or consumer operations. */
export function createMeshAdmission() {
  const listener = new WebSocketServer({ noServer: true, maxPayload: maxRequestBytes, perMessageDeflate: false })
  const tasks = new Set<Promise<void>>()
  function receive(client: WebSocket, destination: MeshAdmissionDestination & { receive: NonNullable<Extract<MeshAdmissionDestination, { receive: unknown }>['receive']> }) {
    const nonce = challenge()
    client.send(JSON.stringify({ challenge: nonce }))
    client.once('message', (data, binary) => {
      const work = (async () => {
        try {
          if (binary || !destination.current()) throw unavailable()
          const input = parseRelayMeshAdmissionRequest(JSON.parse(data.toString()), destination.networkId, destination.authorityPublicKey)
          if (input.challenge !== nonce) throw unavailable()
          const keyPair = generateKeyPair()
          const shared = deriveSharedKey(keyPair.secretKey, importPublicKey(input.replyKey))
          const receipt = JSON.stringify(await destination.receive(input))
          const sealed = { publicKey: exportPublicKey(keyPair.publicKey), ciphertext: Buffer.from(encrypt(shared, receipt)).toString('base64') }
          const response = JSON.stringify(sealed)
          if (Buffer.byteLength(response) > maxReceiptBytes) throw unavailable()
          if (client.readyState === WebSocket.OPEN) client.send(response, error => error ? client.terminate() : client.close())
        } catch { client.close(4003, 'Mesh admission unconfirmed') }
      })()
      tasks.add(work)
      void work.finally(() => tasks.delete(work))
    })
  }
  return {
    upgrade(request: IncomingMessage, socket: Duplex, head: Buffer, destination: MeshAdmissionDestination) {
      if (listener.clients.size >= 32 || !destination.current()) {
        socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
        return
      }
      listener.handleUpgrade(request, socket, head, client => {
        const timer = setTimeout(() => client.terminate(), timeoutMs).unref()
        client.once('close', () => clearTimeout(timer))
        client.on('error', () => client.terminate())
        client.once('message', (data, binary) => {
          try {
            if (binary || !destination.current()) throw unavailable()
            const nonce = meshChallenge(meshObject(JSON.parse(data.toString()), ['nonce']).nonce)
            const { networkId, authorityPublicKey, identity } = destination
            client.send(JSON.stringify({ publicKey: identity.publicKey, signature: signMesh(entryProof(networkId, authorityPublicKey, nonce), identity) }))
            client.once('message', (ready, binary) => {
              if (binary || ready.toString() !== '{"ready":true}' || !destination.current()) { client.terminate(); return }
              if ('issuer' in destination) forward(client, destination)
              else receive(client, destination)
            })
          } catch { client.close(4003, 'Mesh entry unconfirmed') }
        })
      })
    },
    async stop() {
      for (const client of listener.clients) client.terminate()
      await new Promise<void>(resolve => listener.close(() => resolve()))
      await Promise.allSettled(tasks)
    },
  }
}
