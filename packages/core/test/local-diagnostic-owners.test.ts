import { afterEach, expect, test } from 'vitest'
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AgentMuxCreationAuthority } from '../src/agent-creation-authority.js'
import { HostRouteGateway } from '../src/host-route-gateway.js'
import { NodePublishingOwner } from '../src/node-publishing-owner.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close() })
async function owner() {
  const fixture = await rpcOwnerFixture()
  cleanups.push(fixture.close)
  const directory = join(fixture.root, 'publication')
  await mkdir(directory)
  const runtimeId = 'original', ownerInstanceId = 'original-instance'
  const authority = new AgentMuxCreationAuthority({ stateDirectory: directory, runtimeId })
  const unexpected = () => { throw new Error('A local observation tried to contact another Host') }
  const gateway = new HostRouteGateway({ stateDirectory: directory, authority, edges: async () => [],
    edge: unexpected, call: unexpected, subscribe: unexpected })
  const node = new NodePublishingOwner({ stateDirectory: directory, runtimeId, ownerInstanceId })
  const server = new AgentMuxControlServer({ socketPath: join(fixture.root, 'diagnostic.sock'),
    coreClients: fixture.coreClients, nodePublishing: node, hostRoutes: gateway })
  await server.start()
  cleanups.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanups.push(() => rpc.dispose())
  return { rpc, directory, route: { hostId: 'local', expectedRuntimeId: runtimeId, observationOnly: true as const } }
}

test('passive Node reads sample the owner without initializing a missing publication and respect retained operations', async () => {
  const { rpc, directory, route } = await owner()
  const [publication, resources] = await Promise.all([
    rpc.call('node.inspect', route), rpc.call('settings.node.resources', { observationOnly: true })
  ])
  expect(publication).toMatchObject({ policyRevision: 'unconfigured', roots: [], resourcesShared: false })
  expect(resources).toMatchObject({ status: 'available', policyRevision: 'unconfigured', sample: { processId: process.pid, node: { runtimeId: route.expectedRuntimeId } } })
  expect(await readdir(directory)).toEqual([])

  const initial = await rpc.call('settings.node.inspect', {})
  const committed = await rpc.call('settings.node.configure', { expectedRevision: initial.policyRevision, operationId: 'publish-node', policy: { ...initial.policy, alias: 'original-node', shareResources: true } })
  expect(await rpc.call('node.inspect', route)).toMatchObject({ policyRevision: committed.policyRevision, resourcesShared: true, node: { alias: 'original-node' } })
  await unlink(join(directory, 'node-publication.json'))
  await expect(rpc.call('node.inspect', route)).rejects.toMatchObject({ code: 'NODE_PUBLICATION_UNAVAILABLE' })
  await expect(rpc.call('settings.node.resources', { observationOnly: true })).rejects.toMatchObject({ code: 'NODE_PUBLICATION_UNAVAILABLE' })
  expect(await readdir(directory)).toEqual(['node-publication-operations'])
})

test('passive route discovery requires the retained signer and leaves missing primary or recovery files untouched', async () => {
  const { rpc, directory } = await owner()
  const inspect = () => rpc.call('route.edges', { observationOnly: true })
  await expect(inspect()).rejects.toMatchObject({ code: 'HOST_ROUTE_IDENTITY_UNAVAILABLE' })
  expect(await readdir(directory)).toEqual([])

  const original = await rpc.call('route.edges', {})
  const primary = join(directory, 'agent-creation-identity.json'), recovery = primary + '.original'
  const bytes = await readFile(primary)
  await unlink(primary)
  expect(await inspect()).toMatchObject({ identity: original.identity, edges: [] })
  expect(await readdir(directory)).toEqual(['agent-creation-identity.json.original'])
  await writeFile(primary, bytes, { mode: 0o600 })
  await unlink(recovery)
  expect(await inspect()).toMatchObject({ identity: original.identity, edges: [] })
  expect(await readdir(directory)).toEqual(['agent-creation-identity.json'])
  expect(await readFile(primary)).toEqual(bytes)
})
