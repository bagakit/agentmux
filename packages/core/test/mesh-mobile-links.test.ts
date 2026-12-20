import { parseConnectionOfferUrl, type ConnectionOffer } from '@agentmux/relay/offer'
import { expect, it } from 'vitest'
import { meshMobileLinks } from '../src/mesh-mobile-links.js'
import type { MeshNetworkInspection } from '../src/mesh-network.js'

const own = 'a'.repeat(64), gateway = 'b'.repeat(64)
const owner = { runtimeId: 'original-runtime', ownerInstanceId: 'original-instance' }
const identity = { peerId: own, publicKey: btoa('p'.repeat(32)), epoch: 2 }
const offer: ConnectionOffer = { v: 2, serverId: 'original-host', daemonPublicKeyB64: btoa('k'.repeat(32)),
  relay: { endpoint: '127.0.0.1:9041', useTls: false } }
const first = { endpoint: 'one.example:8443', useTls: true }, second = { endpoint: 'two.example', useTls: true }

function inspection(networkId = 'manual'): MeshNetworkInspection {
  const record = { version: 1 as const, networkId, revision: 1, epoch: 2, signature: 'fixture' }
  const neighbor = { peerEpoch: 2, connectionId: 'current', rttMs: 10 }
  const route = { serverId: offer.serverId, originPeerId: own, publisherGeneration: 'local', path: [own], hops: 0, rttMs: 0, advertisedIngress: [] }
  return { owner, domain: networkId, identity, source: 'managed', activeRevision: 'saved', desiredRevision: 'saved',
    apply: { state: 'active' }, gateway: { state: 'disabled' }, endpoint: { state: 'available', offer }, observedAt: 700,
    coverage: { configuredOrigins: 3, observedOrigins: 2, complete: false },
    network: { protocol: 1, state: 'active', networkId, identity, circuits: [],
      peers: [{ peerId: gateway, state: 'connected', connectionId: 'current', rttMs: 10 }],
      records: [
        { ...record, originPeerId: own, neighbors: [{ ...neighbor, peerId: gateway }], advertisedIngress: [],
          publishers: [{ serverId: offer.serverId, generation: 'local' }] },
        { ...record, originPeerId: gateway, neighbors: [{ ...neighbor, peerId: own }], advertisedIngress: [first, offer.relay, second, first],
          publishers: [{ serverId: 'gateway-host', generation: 'remote' }] }
      ],
      routes: [route, { serverId: 'gateway-host', originPeerId: gateway, publisherGeneration: 'remote',
        path: [own, gateway], hops: 1, rttMs: 10, advertisedIngress: [first, offer.relay, second, first] }] } }
}

it('projects each TLS ingress once and scopes the manual offer to its original publisher', () => {
  const view = inspection(), before = structuredClone(view)
  const links = meshMobileLinks(view)
  expect(links.map(({ url, ...facts }) => ({ ...facts, page: new URL(url).origin, offer: parseConnectionOfferUrl(url) })))
    .toEqual([first, second].map(relay => ({ domain: 'manual', gatewayPeerId: gateway, endpoint: relay.endpoint,
      observedAt: 700, page: `https://${relay.endpoint}`, offer: { ...offer, originPeerId: own, relay } })))
  expect(view).toEqual(before)
})

it('pins an unscoped manual offer when a duplicate server ID is hidden by route selection', () => {
  const view = inspection(), network = view.network!
  network.records[1]!.publishers[0]!.serverId = offer.serverId
  network.routes.pop()
  expect(meshMobileLinks(view).map(link => parseConnectionOfferUrl(link.url)))
    .toEqual([first, second].map(relay => ({ ...offer, originPeerId: own, relay })))
})

it('selects the exact local signed route across a server ID collision and rejects a changed publisher', () => {
  const view = inspection('signed'), network = view.network!
  network.membership = { revision: 1, validUntil: 701, members: [own, gateway] }
  const target = { runtimeId: owner.runtimeId, daemonPublicKeyB64: offer.daemonPublicKeyB64 }
  network.routes[0]!.endpoint = target
  network.records[0]!.publishers[0]!.endpoint = target
  network.routes[1]!.serverId = offer.serverId
  network.records[1]!.publishers[0]!.serverId = offer.serverId
  network.routes.reverse()
  const scoped = { ...offer, originPeerId: own }
  const [link] = meshMobileLinks(view)
  expect(link?.domain).toBe('signed')
  expect(parseConnectionOfferUrl(link!.url)).toEqual({ ...scoped, relay: first })
  view.endpoint = { state: 'available', offer: scoped }
  expect(meshMobileLinks(view)[0]).toEqual(link)
  target.daemonPublicKeyB64 = btoa('x'.repeat(32))
  expect(meshMobileLinks(view)).toEqual([])
})

it('accepts a forwarding-only neighbor on its current connection and rejects a retained advertisement', () => {
  const view = inspection(), network = view.network!
  network.routes.pop()
  network.records[1]!.publishers = []
  expect(meshMobileLinks(view).map(link => link.endpoint)).toEqual([first.endpoint, second.endpoint])
  network.peers[0]!.connectionId = 'replacement'
  expect(meshMobileLinks(view)).toEqual([])
})

it('includes a gateway reached through a relay and only includes the local gateway while listening', () => {
  const view = inspection(), network = view.network!, transit = 'c'.repeat(64)
  const local = network.records[0]!, remote = network.records[1]!
  network.peers[0]!.peerId = transit
  local.neighbors[0]!.peerId = transit
  network.routes[0]!.advertisedIngress = local.advertisedIngress = [second]
  network.routes[1]!.advertisedIngress = remote.advertisedIngress = [first]
  const onward = { peerEpoch: 2, connectionId: 'onward', rttMs: 10 }
  network.records.push({ ...remote, originPeerId: transit, publishers: [], advertisedIngress: [],
    neighbors: [...remote.neighbors, { ...onward, peerId: gateway }] })
  remote.neighbors = [{ ...onward, peerId: transit }]
  network.routes[1]!.path = [own, transit, gateway]
  network.routes[1]!.hops = 2
  expect(meshMobileLinks(view).map(link => link.gatewayPeerId)).toEqual([gateway])
  view.gateway = { state: 'listening', listener: { host: '127.0.0.1', port: 4040, tls: false } }
  expect(meshMobileLinks(view).map(link => [link.gatewayPeerId, link.endpoint])).toEqual([[own, second.endpoint], [gateway, first.endpoint]])
})

it('requires the original active domain, identity, local publication and a reachable gateway advertisement', () => {
  const view = inspection(), network = view.network!
  expect(meshMobileLinks({ ...view, domain: 'other' })).toEqual([])
  expect(meshMobileLinks({ ...view, identity: { ...identity, epoch: 1 } })).toEqual([])
  expect(meshMobileLinks({ ...view, endpoint: { state: 'starting' } })).toEqual([])
  expect(meshMobileLinks({ ...view, endpoint: { state: 'available', offer: { ...offer, daemonPublicKeyB64: 'incomplete' } } })).toEqual([])
  expect(meshMobileLinks({ ...view, endpoint: { state: 'available', offer: { ...offer, originPeerId: gateway } } })).toEqual([])
  expect(meshMobileLinks({ ...view, network: { ...network, routes: network.routes.slice(1) } })).toEqual([])
  expect(meshMobileLinks({ ...view, network: { ...network, peers: [] } })).toEqual([])
  network.records[1]!.advertisedIngress = []
  network.routes[1]!.advertisedIngress = []
  expect(meshMobileLinks(view)).toEqual([])
})
