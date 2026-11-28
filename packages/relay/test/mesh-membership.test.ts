import { createServer, type Server } from 'node:http'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createRelayGateway, createRelayMeshIdentity, parseRelayMeshAdmissionRequest, parseRelayMeshDirectory,
  signRelayMeshAdmissionRequest, signRelayMeshDirectory, type RelayMeshConfiguration, type RelayMeshDirectory,
} from '../src/gateway.js'

const networkId = 'membership-test'
const cleanups: (() => Promise<void>)[] = []
const newPeer = () => ({ ...createRelayMeshIdentity(), epoch: 1 })
const member = ({ peerId, publicKey }: ReturnType<typeof newPeer>) => ({ peerId, publicKey })

afterEach(async () => {
  await Promise.all(cleanups.splice(0).reverse().map(close => close()))
})

async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Test Mesh listener unavailable')
  return [{ endpoint: '127.0.0.1:' + address.port, useTls: false }]
}

async function start(mesh: RelayMeshConfiguration, adopt?: (directory: RelayMeshDirectory) => Promise<void>) {
  const gateway = createRelayGateway({ publishers: [], mesh }, undefined, adopt ? { adoptDirectory: adopt } : undefined)
  const server = createServer()
  const attachment = gateway.attach(server)
  cleanups.push(async () => {
    await gateway.stop()
    attachment.detach()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
  const endpoints = await listen(server)
  return { gateway, endpoints }
}

it('binds an admission proof and signed directory to their original group and authorities', () => {
  const authority = newPeer(), otherAuthority = newPeer(), alice = newPeer()
  const request = signRelayMeshAdmissionRequest(networkId, 'original-request', alice, 'A'.repeat(32), authority.publicKey, alice.publicKey)
  expect(parseRelayMeshAdmissionRequest(request, networkId, authority.publicKey)).toEqual(request)
  expect(() => parseRelayMeshAdmissionRequest({ ...request, operationId: 'other-request' }, networkId, authority.publicKey)).toThrow()
  expect(() => parseRelayMeshAdmissionRequest(request, 'other-group', authority.publicKey)).toThrow()
  const signed = signRelayMeshDirectory({ networkId, revision: 1, validUntil: 100, members: [member(alice)] }, authority)
  expect(parseRelayMeshDirectory(signed, networkId, authority.publicKey)).toEqual(signed)
  expect(() => parseRelayMeshDirectory(signed, networkId, otherAuthority.publicKey)).toThrow()
  expect(() => parseRelayMeshDirectory({ ...signed, validUntil: 101 }, networkId, authority.publicKey)).toThrow()
})

it('admits newly approved peers at either entry and propagates a targeted withdrawal', async () => {
  const authority = newPeer(), left = newPeer(), right = newPeer(), joiningLeft = newPeer(), joiningRight = newPeer()
  const oldMembers = [authority, left, right].map(member)
  const directory = (revision: number, members: typeof oldMembers) =>
    signRelayMeshDirectory({ networkId, revision, validUntil: Date.now() + 60_000, members }, authority)
  const original = directory(1, oldMembers)
  const config = (identity: typeof left, group: RelayMeshDirectory, peers: RelayMeshConfiguration['peers'], acceptMembers: boolean): RelayMeshConfiguration => ({
    networkId, identity, members: [], peers, membership: { authorityPublicKey: authority.publicKey, directory: group, acceptMembers },
  })
  const adoptedLeft = vi.fn(async (_directory: RelayMeshDirectory) => {})
  const adoptedRight = vi.fn(async (_directory: RelayMeshDirectory) => {})
  const managing = await start(config(authority, original, [], true))
  const a = await start(config(left, original, [{ peerId: authority.peerId, endpoints: managing.endpoints }], true), adoptedLeft)
  const b = await start(config(right, original, [{ peerId: authority.peerId, endpoints: managing.endpoints }], true), adoptedRight)
  await vi.waitFor(() => expect(managing.gateway.inspectMesh().peers.filter(peer => peer.state === 'connected')).toHaveLength(2))
  const approved = directory(2, [...oldMembers, member(joiningLeft), member(joiningRight)])
  await managing.gateway.configure({ publishers: [], mesh: config(authority, approved, [], true) })
  await vi.waitFor(() => {
    expect(adoptedLeft).toHaveBeenCalledExactlyOnceWith(approved)
    expect(adoptedRight).toHaveBeenCalledExactlyOnceWith(approved)
  })
  const x = await start(config(joiningLeft, approved, [{ peerId: left.peerId, endpoints: a.endpoints }], false), async () => {})
  const y = await start(config(joiningRight, approved, [{ peerId: right.peerId, endpoints: b.endpoints }], false), async () => {})
  await vi.waitFor(() => {
    expect(x.gateway.inspectMesh().records.map(row => row.originPeerId)).toEqual(expect.arrayContaining([right.peerId, joiningRight.peerId]))
    expect(y.gateway.inspectMesh().records.map(row => row.originPeerId)).toEqual(expect.arrayContaining([left.peerId, joiningLeft.peerId]))
    expect(a.gateway.inspectMesh().peers.some(peer => peer.peerId === joiningLeft.peerId && peer.state === 'connected')).toBe(true)
    expect(b.gateway.inspectMesh().peers.some(peer => peer.peerId === joiningRight.peerId && peer.state === 'connected')).toBe(true)
  })
  const revoked = directory(3, [...oldMembers, member(joiningLeft)])
  await managing.gateway.configure({ publishers: [], mesh: config(authority, revoked, [], true) })
  await vi.waitFor(() => {
    expect(x.gateway.inspectMesh().records.find(row => row.originPeerId === joiningRight.peerId)).toBeUndefined()
    expect(b.gateway.inspectMesh().peers.find(peer => peer.peerId === joiningRight.peerId)).toBeUndefined()
    expect(x.gateway.inspectMesh().peers.find(peer => peer.peerId === left.peerId)?.state).toBe('connected')
  })
  await expect(managing.gateway.configure({ publishers: [], mesh: config(authority, approved, [], true) })).rejects.toThrow(/older revision/)
})
