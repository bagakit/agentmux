import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { loadOrCreateRelayKeyPair } from '../src/rpc-relay-keypair.js'
import { headlessFixture, until } from './helpers/headless-runtime-fixture.js'
import type { HostRouteGrant } from '../src/host-route.js'
import { runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { originalGateway } from './helpers/host-route-relay-fixture.js'

const cleanup: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose() })

async function originalCore() {
  const ownerEntry = process.env.AGENTMUX_HEADLESS_ENDPOINT_ENTRY
  const loader = process.env.AGENTMUX_HEADLESS_ENDPOINT_SOURCE_LOADER
  const scope = await headlessFixture({ cli: true, ...(ownerEntry ? { ownerEntry } : {}),
    ...(loader ? { ownerNodeArgs: ['--experimental-transform-types', '--import', loader] } : {}) })
  cleanup.push(scope.cleanup)
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
  cleanup.push(() => rpc.dispose())
  return { scope, rpc }
}

it('persists an authenticated Relay edge and uses it for signed calls and readers on the original Core', async () => {
  const source = await originalCore(), receiver = await originalCore()
  const publish = await originalGateway([receiver], cleanup), offer = await publish(receiver, source)

  const { identity: sourceIdentity, actor } = await source.rpc.call('route.choices', {})
  expect((await source.rpc.call('route.edges', {})).edges).toEqual([])
  const target = await receiver.rpc.call('route.identity', {})
  const edge = { edgeId: 'receiver-via-relay', label: 'Original receiver', target, offer }
  const route = { source: sourceIdentity, hops: [{ edgeId: edge.edgeId, kind: 'relay' as const, target }] }
  const routes = [{ id: 'original-receiver', route }]
  const expectedRevision = (await source.rpc.call('route.inspect', {})).revision
  const configured = await source.rpc.call('route.configure', { expectedRevision, operationId: 'adopt-relay-edge', configuration: { routes, grants: [], relayEdges: [edge] } })
  expect(configured).toMatchObject({ diskDurability: 'confirmed', settings: { relayEdges: [edge] } })
  expect((await source.rpc.call('route.edges', {})).edges).toEqual([{ edgeId: edge.edgeId, kind: 'relay', label: edge.label, runtimeId: target.runtimeId }])
  expect(await source.rpc.call('route.edge.inspect', { edgeId: edge.edgeId })).toMatchObject({ identity: sourceIdentity, actor, target })

  const call = { routeId: routes[0]!.id, adoptedRoute: route, requestId: 'original-relay-call', call: { method: 'runtime.owner.identity', params: {} } }
  await expect(source.rpc.call('route.call', call)).rejects.toMatchObject({ code: 'HOST_ROUTE_NOT_DELEGATED' })
  const grants = [{ id: 'original-actor-read', delegator: sourceIdentity, actor, destination: target,
    scopes: ['runtime.owner.identity', 'runtime.events'] }]
  const receiverPolicy = await receiver.rpc.call('route.inspect', {})
  const granted = await receiver.rpc.call('route.configure', { expectedRevision: receiverPolicy.revision, operationId: 'grant-original-reader', configuration: { routes: [], grants } })
  const owner = (await receiver.rpc.call('runtime.owner.identity', {})).owner
  expect(await source.rpc.call('route.call', call)).toMatchObject({ value: { owner }, observation: { actor, route, requestId: call.requestId, logicalHops: 1 } })

  const opening: unknown[] = []
  const watch = { ...call, requestId: 'original-relay-reader', call: { method: 'runtime.events', params: {
    consumerId: 'original-relay-consumer', fence: { ownerInstanceId: owner.ownerInstanceId, runtimeId: owner.runtimeId },
  } } }
  const reader = await source.rpc.subscribe('route.watch', watch, { onInitial: value => opening.push(value), onEvent: () => {} })
  cleanup.push(() => reader.dispose())
  expect(opening).toMatchObject([{ observation: { actor, route, requestId: 'original-relay-reader', logicalHops: 1 } }])
  await reader.dispose()

  const observed = await source.rpc.call('route.configure', { expectedRevision: configured.settings.revision,
    operationId: 'preserve-relay-on-policy-save', configuration: { routes, grants: [] } })
  expect(observed.settings.relayEdges).toEqual([edge])
  await source.rpc.dispose()
  await source.scope.restart()
  const resumed = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: source.scope.socketPath } })
  cleanup.push(() => resumed.dispose())
  expect(await resumed.call('route.call', call)).toMatchObject({ value: { owner }, observation: { actor, route } })

  const mismatchingPin = { ...target, runtimeId: 'another-original-runtime' }
  const wrongPin = await resumed.call('route.configure', { expectedRevision: observed.settings.revision,
    operationId: 'pin-another-core', configuration: { routes, grants: [], relayEdges: [{ ...edge, target: mismatchingPin }] } })
  await expect(resumed.call('route.edge.inspect', { edgeId: edge.edgeId })).rejects.toMatchObject({ code: 'HOST_ROUTE_TARGET_MISMATCH' })
  await expect(resumed.call('route.call', call)).rejects.toMatchObject({ code: 'HOST_ROUTE_TARGET_MISMATCH' })
  const restored = await resumed.call('route.configure', { expectedRevision: wrongPin.settings.revision,
    operationId: 'restore-original-pin', configuration: { routes, grants: [], relayEdges: [edge] } })
  const readerEnds: unknown[] = []
  const active = await resumed.subscribe('route.watch', { ...watch, requestId: 'original-reader-revocation' },
    { onInitial: () => {}, onEvent: event => { if (event.type === 'error') readerEnds.push(event.error) }, onEnd: error => readerEnds.push(error) })
  cleanup.push(() => active.dispose())
  await receiver.rpc.call('route.configure', { expectedRevision: granted.settings.revision, operationId: 'revoke-original-grant', configuration: { routes: [], grants: [] } })
  await until(() => readerEnds.length, Boolean, 'revoked original reader closes', 5_000)
  await expect(resumed.call('route.call', call)).rejects.toMatchObject({ code: 'HOST_ROUTE_NOT_DELEGATED' })
  await resumed.call('route.configure', { expectedRevision: restored.settings.revision, operationId: 'remove-original-edge', configuration: { routes, grants: [], relayEdges: [] } })
  await expect(resumed.call('route.call', call)).rejects.toMatchObject({ code: 'HOST_ROUTE_EDGE_UNAVAILABLE' })
  expect((await receiver.rpc.call('runtime.owner.identity', {})).owner).toEqual(owner)
})

it('reads published Node resources over a saved Relay edge without a delegated route or an SSH Host', async () => {
  const source = await originalCore(), receiver = await originalCore()
  const publish = await originalGateway([source, receiver], cleanup)
  const offer = await publish(receiver, source)
  const reverse = await publish(source, receiver)
  const target = await receiver.rpc.call('route.identity', {})
  const edge = { edgeId: 'machine-reader', label: 'Original machine', target, offer }
  const read = { relayEdgeId: edge.edgeId, expectedRuntimeId: target.runtimeId }
  const configure = async (next: typeof edge) => source.rpc.call('route.configure', {
    expectedRevision: (await source.rpc.call('route.inspect', {})).revision,
    operationId: 'save-reader-' + next.target.publicKey,
    configuration: { routes: [], grants: [], relayEdges: [next] },
  })
  await configure(edge)
  const withheld = await source.rpc.call('node.resources', read)
  expect(withheld).toMatchObject({ status: 'withheld', node: { runtimeId: target.runtimeId } })
  expect(withheld).not.toHaveProperty('sample')
  const policy = await receiver.rpc.call('settings.node.inspect', {})
  await receiver.rpc.call('settings.node.configure', { expectedRevision: policy.policyRevision, operationId: 'share-fixture-machine',
    policy: { ...policy.policy, shareResources: true } })
  const cli = await runCompiledObjectCli(['--endpoint', 'unix:' + source.scope.socketPath, 'node', 'resources',
    '--relay-edge', edge.edgeId, '--expected-runtime', target.runtimeId], source.scope.env)
  expect(cli.code, cli.stderr || cli.stdout).toBe(0)
  expect(JSON.parse(cli.stdout)).toMatchObject({ result: { status: 'available', node: { runtimeId: target.runtimeId },
    sample: { processId: receiver.scope.owner.processId } } })

  const { identity, actor } = await source.rpc.call('route.choices', {})
  const adoptedRoute = { source: identity, hops: [{ edgeId: edge.edgeId, kind: 'relay' as const, target }] }
  const routeId = 'original-workface-reader'
  await source.rpc.call('route.configure', {
    expectedRevision: (await source.rpc.call('route.inspect', {})).revision, operationId: 'save-exact-workface-route',
    configuration: { routes: [{ id: routeId, route: adoptedRoute }], grants: [] },
  })
  const { owner } = await receiver.rpc.call('runtime.owner.identity', {})
  const fence = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
  const consumerId = 'original-resource-reader'
  const bootstrap = { routeId, adoptedRoute, requestId: 'read-original-workface',
    call: { method: 'runtime.bootstrap', params: { consumerId, fence, agentSessionIds: [] } } }
  await expect(source.rpc.call('route.call', bootstrap)).rejects.toMatchObject({ code: 'HOST_ROUTE_NOT_DELEGATED' })
  const receiverPolicy = await receiver.rpc.call('route.inspect', {})
  await receiver.rpc.call('route.configure', { expectedRevision: receiverPolicy.revision, operationId: 'grant-exact-workface-read',
    configuration: { routes: [], grants: [{ id: 'workface-read-only', actor, delegator: identity,
      destination: target, scopes: ['runtime.bootstrap'] }] } })
  await expect(source.rpc.call('route.call', bootstrap)).resolves.toMatchObject({ value: { owner }, observation: { actor, route: adoptedRoute } })
  const admission = { ...bootstrap, expectedActor: actor, call: { ...bootstrap.call, runtimeFence: fence, workfaceAccess: true as const } }
  await expect(source.rpc.call('route.call', admission)).resolves.toMatchObject({ observation: {
    actor, workfaceAccess: { events: false, promptInput: false, terminalInput: false },
  } })
  const inspected = await runCompiledObjectCli(['--endpoint', 'unix:' + source.scope.socketPath, 'route', 'call', '--input', '-'],
    source.scope.env, JSON.stringify(admission))
  expect(inspected.code, inspected.stderr).toBe(0)
  expect(JSON.parse(inspected.stdout)).toMatchObject({ result: { observation: {
    actor, workfaceAccess: { events: false, promptInput: false, terminalInput: false },
  } } })
  await expect(source.rpc.call('route.call', { ...admission, expectedActor: { ...actor, id: 'another-original-actor' } }))
    .rejects.toMatchObject({ code: 'HOST_ROUTE_ACTOR_REQUIRED' })
  const write = { routeId, adoptedRoute, requestId: 'write-outside-read-grant',
    call: { method: 'runtime.invoke', params: { consumerId, fence, invocation: { method: 'writeAgent', args: [{
      agentSessionId: 'private-absent-agent', expectedRun: { runId: 'private-absent-run' }, source: 'user', data: 'private-test',
    }] } } } }
  await expect(source.rpc.call('route.call', write)).rejects.toMatchObject({ code: 'HOST_ROUTE_NOT_DELEGATED' })
  await expect(source.rpc.call('node.resources', read)).resolves.toMatchObject({ status: 'available', node: { runtimeId: target.runtimeId } })

  await receiver.scope.restart()
  const restarted = receiver.scope.owner
  expect(restarted.runtimeId).toBe(fence.runtimeId)
  expect(restarted.ownerInstanceId).not.toBe(fence.ownerInstanceId)
  const resumedFence = { runtimeId: restarted.runtimeId, ownerInstanceId: restarted.ownerInstanceId }
  const resumed = { ...admission, call: { ...admission.call, runtimeFence: resumedFence,
    params: { ...admission.call.params, fence: resumedFence } } }
  await until(() => source.rpc.call('route.call', resumed).catch(() => null), result => !!result,
    'the current original receiver accepts the same actor and route after restart')
  // The new bootstrap parameters cannot give a separate old signed owner fence new authority.
  await expect(source.rpc.call('route.call', { ...resumed, call: { ...resumed.call, runtimeFence: fence } }))
    .rejects.toMatchObject({ code: 'RUNTIME_OWNER_CHANGED' })

  const device = await connectAgentMuxRpc({ endpoint: { transport: 'relay', offer: reverse },
    relayKeyPair: await loadOrCreateRelayKeyPair(join(receiver.scope.env.HOME!, '.agentmux', 'relay-client-keypair.json')) })
  cleanup.push(() => device.dispose())
  expect((await device.call('runtime.owner.identity', {})).owner.runtimeId).toBe(source.scope.owner.runtimeId)
  await expect(device.call('node.resources', read)).rejects.toMatchObject({ code: 'HOST_ROUTE_ACTOR_REQUIRED' })
  const sourceIdentity = await source.rpc.call('route.identity', {})
  const wrongPin = await configure({ ...edge, target: { ...sourceIdentity, runtimeId: target.runtimeId } })
  await expect(source.rpc.call('node.resources', read)).rejects.toMatchObject({ code: 'HOST_ROUTE_TARGET_MISMATCH' })
  await source.rpc.call('route.configure', { expectedRevision: wrongPin.settings.revision, operationId: 'remove-machine-reader',
    configuration: { routes: [], grants: [], relayEdges: [] } })
  await expect(source.rpc.call('node.resources', read)).rejects.toMatchObject({ code: 'HOST_ROUTE_EDGE_UNAVAILABLE' })
}, 60_000)

it('a transit Core uses its own Relay edge while preserving the exact original actor on both receiving Cores', async () => {
  const source = await originalCore(), transit = await originalCore(), receiver = await originalCore()
  const publish = await originalGateway([transit, receiver], cleanup)
  const transitOffer = await publish(transit, source), receiverOffer = await publish(receiver, transit)
  const { identity, actor } = await source.rpc.call('route.choices', {})
  const transitIdentity = await transit.rpc.call('route.identity', {}), target = await receiver.rpc.call('route.identity', {})
  const edges = [{ edgeId: 'original-transit', label: 'Original transit', target: transitIdentity, offer: transitOffer },
    { edgeId: 'original-receiver', label: 'Original receiver', target, offer: receiverOffer }]
  const route = { source: identity, hops: edges.map(({ edgeId, target }) => ({ edgeId, target, kind: 'relay' as const })) }
  const grant = (id: string, delegator: HostRouteGrant['delegator']): HostRouteGrant => ({ id, delegator, actor, destination: target, scopes: ['runtime.owner.identity'] })
  await source.rpc.call('route.configure', { expectedRevision: (await source.rpc.call('route.inspect', {})).revision,
    operationId: 'adopt-original-transit-route', configuration: { routes: [{ id: 'through-transit', route }], grants: [], relayEdges: [edges[0]!] } })
  await transit.rpc.call('route.configure', { expectedRevision: (await transit.rpc.call('route.inspect', {})).revision,
    operationId: 'adopt-original-receiver-edge', configuration: { routes: [], grants: [grant('original-transit-grant', identity)], relayEdges: [edges[1]!] } })
  const receiverRevision = (await receiver.rpc.call('route.inspect', {})).revision
  const call = { routeId: 'through-transit', adoptedRoute: route, requestId: 'two-real-relay-hops', call: { method: 'runtime.owner.identity', params: {} } }
  const wrongActor = { ...grant('wrong-actor', transitIdentity), actor: { ...actor, source: transitIdentity } }
  const refused = await receiver.rpc.call('route.configure', { expectedRevision: receiverRevision,
    operationId: 'grant-different-actor', configuration: { routes: [], grants: [wrongActor] } })
  await expect(source.rpc.call('route.call', call)).rejects.toMatchObject({ code: 'HOST_ROUTE_NOT_DELEGATED' })
  await receiver.rpc.call('route.configure', { expectedRevision: refused.settings.revision,
    operationId: 'grant-exact-source-through-transit', configuration: { routes: [], grants: [grant('original-receiver-grant', transitIdentity)] } })
  const owner = (await receiver.rpc.call('runtime.owner.identity', {})).owner
  expect(await source.rpc.call('route.call', call)).toMatchObject({ value: { owner }, observation: { actor, route, requestId: call.requestId, logicalHops: 2 } })
})
