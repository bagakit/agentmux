import { createConnection, createServer, type Socket } from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { createHash, randomUUID } from 'node:crypto'
import { access, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import WebSocket from 'ws'
import { expect, it } from 'vitest'
import { generateKeyPair, exportPublicKey } from '../../relay/src/e2ee.js'
import { headlessFixture, until } from './helpers/headless-runtime-fixture.js'
import { runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { parseConnectionOfferUrl } from '../../relay/src/connection-offer.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { loadOrCreateRelayKeyPair } from '../src/rpc-relay-keypair.js'
import type { NodeSettings } from '../src/node-publishing.js'
import { AgentMuxSpatialStateStore } from '../src/spatial-state.js'
import { hashPublisherToken } from '../../relay/src/gateway.js'
import type { MeshDeviceApproval, MeshNetworkConfiguration, MeshNetworkInspection, MeshNetworkLink, MeshNetworkList, MeshNetworkSettings } from '../src/mesh-network.js'

async function openPrivateCore() {
  const fixture = await headlessFixture({ cli: true })
  return {
    fixture,
    runCli: (args: string[], stdin: string) =>
      runCompiledObjectCli(['--endpoint', 'unix://' + fixture.socketPath, ...args], fixture.env, stdin),
    close: fixture.cleanup,
  }
}
type PrivateCore = Awaited<ReturnType<typeof openPrivateCore>>

type Address = { endpoint: string; useTls: boolean }
type Member = { peerId: string; publicKey: string }
type Directory = { networkId: string; revision: number; validUntil: number; signature: string; members: Member[] }
type Group = { authorityPublicKey: string; directory: Directory; issuer: boolean; pending: (Member & { operationId: string })[] }
type Inspection = { identity: Member; group: Group | null }
type Receipt = { state: string; operationId: string; peerId: string; directory?: Directory; signature: string }
type Offer = { v: 2; serverId: string; daemonPublicKeyB64: string; relay: Address; originPeerId?: string }
type Published = { serverId:string; endpoint?:{runtimeId:string;daemonPublicKeyB64:string} }

async function port() {
  const server = createServer()
  await new Promise<void>((yes,no) => { server.once('error',no); server.listen(0,'127.0.0.1',yes) })
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('test listener missing')
  await new Promise<void>((yes,no) => server.close(error => error ? no(error) : yes()))
  return address.port
}

async function cli<T>(core: PrivateCore, args: string[], input?: object): Promise<T> {
  const command = input === undefined ? args : [...args, '--input', '-']
  const result = await core.runCli(command, input === undefined ? '' : JSON.stringify(input))
  if (result.code !== 0) throw Error(command.join(' ') + ' ' + result.stderr.trim())
  const body = JSON.parse(result.stdout)
  expect(body.ok, command.join(' ')).toBe(true)
  return body.result
}

it('keeps independent Mesh domains, admitted devices and current circuits on one original Core', async () => {
  const cleanup: (() => Promise<void> | void)[] = []
  const manual = 'manual-neighbors', signed = 'signed-farm'
  const keyA = generateKeyPair(), keyB = generateKeyPair()
  const pinA = exportPublicKey(keyA.publicKey), pinB = exportPublicKey(keyB.publicKey)
  const gateway = (port: number) => ({ endpoint: '127.0.0.1:' + port, useTls: false })
  const listener = (port: number) => ({ role: 'gateway' as const, listen: { host: '127.0.0.1', port }, advertisedIngress: [gateway(port)] })
  const read = (core: PrivateCore, domain?: string) => cli<MeshNetworkSettings>(core, ['settings', 'mesh', 'inspect', ...(domain ? ['--domain', domain] : [])])
  const inspect = (core: PrivateCore, domain?: string) => cli<MeshNetworkInspection>(core, ['mesh', 'inspect', ...(domain ? ['--domain', domain] : [])])
  const networkList = (core: PrivateCore) => cli<MeshNetworkList>(core, ['mesh', 'networks'])
  const save = (core: PrivateCore, base: MeshNetworkSettings, configuration: MeshNetworkConfiguration, domain?: string, operationId = randomUUID()) =>
    cli(core, ['settings', 'mesh', 'configure', ...(domain ? ['--domain', domain] : [])], { operationId, expectedRevision: base.revision, configuration })
  const endpoint = async (core: PrivateCore, domain?: string) => {
    const result = await until(() => inspect(core, domain), value => value.endpoint.state === 'available', 'original advertised endpoint')
    if (result.endpoint.state !== 'available') throw Error('Original endpoint was not published')
    return result.endpoint.offer
  }
  const openDevice = async (offer: Awaited<ReturnType<typeof endpoint>>, relayKeyPair: typeof keyA) => {
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'relay', offer }, relayKeyPair })
    cleanup.push(() => client.dispose())
    return client
  }
  try {
    async function core() {
      const value = await openPrivateCore()
      cleanup.push(() => value.close())
      return value
    }
    const original = await core(), manualNeighbor = await core(), manager = await core()
    const [originalSettings, neighborSettings, managerSettings] = await Promise.all([read(original), read(manualNeighbor), read(manager)])
    const own = originalSettings.identity!, neighbor = neighborSettings.identity!, admin = managerSettings.identity!
    const members = [own, neighbor].map(({ peerId, publicKey }) => ({ peerId, publicKey }))
    const originalPort = await port(), neighborPort = await port(), managerPort = await port()
    const grant = 'original-manual-only-private-grant', publisher = 'independent-original-publisher'
    const manualSave = randomUUID()
    await save(original, originalSettings, { ...originalSettings.configuration, networkId: manual, ...listener(originalPort), members,
      peers: [{ peerId: neighbor.peerId, endpoints: [] }], endpointAccess: { allowedClientKeys: [pinA] },
      publishers: [{ serverId: publisher, tokenHash: hashPublisherToken(grant) }] }, undefined, manualSave)
    await save(manualNeighbor, neighborSettings, { ...neighborSettings.configuration, networkId: manual, ...listener(neighborPort), members,
      peers: [{ peerId: own.peerId, endpoints: [gateway(originalPort)] }] })
    const originalOffer = await endpoint(original)
    await until(() => inspect(manualNeighbor), value => value.network?.routes.some(route => route.serverId === originalOffer.serverId) === true, 'manual route')
    const manualLink = await cli<MeshNetworkLink>(manualNeighbor, ['mesh', 'link', '--domain', manual], { offer: originalOffer })
    const clientA = await openDevice(manualLink.offer, keyA)
    const Runtime = original.fixture.owner.runtimeId
    const assertManual = async () => {
      expect((await clientA.call('runtime.owner.identity', {})).owner.runtimeId).toBe(Runtime)
      const observed = await clientA.call('mesh.inspect', {})
      expect(observed).toMatchObject({ domain: manual, network: { networkId: manual } })
      expect(observed.network!.routes.some(route => route.serverId === publisher)).toBe(true)
      expect(observed.network!.records.some(record => record.originPeerId === admin.peerId)).toBe(false)
    }
    await expect(clientA.call('mesh.networks', {})).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })

    const base = 'ws://' + gateway(originalPort).endpoint + '/ws?v=2&serverId=' + publisher
    const websocket = (url: string, authorize = false) => {
      const socket = new WebSocket(url, authorize ? { headers: { Authorization: 'Bearer ' + grant } } : undefined)
      cleanup.push(() => socket.terminate())
      return socket
    }
    const control = websocket(base + '&role=server', true)
    expect(JSON.parse(String((await once(control, 'message'))[0])).type).toBe('sync')
    const linking = once(control, 'message'), reader = websocket(base + '&role=client')
    await once(reader, 'open')
    const { connectionId } = JSON.parse(String((await linking)[0]))
    const data = websocket(base + '&role=server&connectionId=' + connectionId, true)
    await once(data, 'open')
    const assertPublisher = async (tag: string) => {
      const incoming = once(data, 'message')
      reader.send(tag)
      expect(String((await incoming)[0])).toBe(tag)
    }
    await assertPublisher('before signed admission')
    await assertManual()
    const originalCircuit = (await inspect(original, manual)).network!.circuits.find(circuit => circuit.serverId === originalOffer.serverId)!
    expect(originalCircuit).toBeDefined()
    const stateDirectory = original.fixture.env.AGENTMUX_STATE_DIRECTORY!
    const originalFile = join(stateDirectory, 'mesh-network.json')
    const originalBytes = await readFile(originalFile, 'utf8')

    const group = await cli<Inspection>(manager, ['mesh', 'group', 'create'], { operationId: randomUUID(), expectedRevision: managerSettings.revision,
      configuration: { ...managerSettings.configuration, networkId: signed, ...listener(managerPort) }, validUntil: Date.now() + 300_000 })
    const draft = await read(original, signed)
    expect(draft).toMatchObject({ domain: signed, identity: { peerId: own.peerId, publicKey: own.publicKey },
      configuration: { role: 'disabled', networkId: signed, members: [], peers: [], publishers: [] } })
    expect(draft.revision).not.toBe((await read(original, manual)).revision)
    await expect(access(join(stateDirectory, 'mesh-domains'))).rejects.toMatchObject({ code: 'ENOENT' })

    // Hold only the new domain's listener. Approval is durable even though its application fails.
    const busy = createServer()
    busy.listen(0, '127.0.0.1')
    await once(busy, 'listening')
    const bound = busy.address()
    if (!bound || typeof bound === 'string') throw Error('Missing occupied listener')
    cleanup.push(() => { if (busy.listening) busy.close() })
    const operationId = randomUUID()
    const joining = { operationId, expectedRevision: draft.revision,
      configuration: { ...draft.configuration, ...listener(bound.port), endpointAccess: { allowedClientKeys: [pinB] } },
      invitation: { authorityPublicKey: group.group!.authorityPublicKey, entryPeerId: admin.peerId, entry: gateway(managerPort), issuer: gateway(managerPort) } }
    const pending = await cli<{ receipt: Receipt; domain: string }>(original, ['mesh', 'group', 'join', '--domain', signed], joining)
    expect(pending).toMatchObject({ domain: signed, receipt: { state: 'pending', operationId, peerId: own.peerId } })
    expect((await networkList(original)).networks).toEqual(expect.arrayContaining([
      expect.objectContaining({ domain: manual, mode: 'manual', apply: { state: 'active' } }),
      expect.objectContaining({ domain: signed, mode: 'signed', apply: { state: 'disabled' } }),
    ]))
    await assertManual()
    await assertPublisher('waiting for signed approval')
    await cli(manager, ['mesh', 'group', 'approve'], { operationId, peerId: own.peerId })
    await until(() => inspect(original, signed), value => value.apply.state === 'unavailable', 'isolated second listener failure', 20000)
    await assertManual()
    await assertPublisher('after isolated bind failure')
    expect((await inspect(original, manual)).network!.circuits.some(circuit => circuit.circuitId === originalCircuit.circuitId)).toBe(true)
    await new Promise<void>((resolve, reject) => busy.close(error => error ? reject(error) : resolve()))
    const approved = await read(original, signed)
    await save(original, approved, approved.configuration, signed)
    const secondOffer = await endpoint(original, signed)
    expect(secondOffer).toMatchObject({ serverId: originalOffer.serverId, daemonPublicKeyB64: originalOffer.daemonPublicKeyB64 })

    const secondLink = async () => {
      await until(() => inspect(manager), value => value.network?.routes.some(route => route.originPeerId === own.peerId) === true, 'signed route')
      return cli<MeshNetworkLink>(manager, ['mesh', 'group', 'link', '--domain', signed], { networkId: signed, peerId: own.peerId,
        runtimeId: Runtime, serverId: secondOffer.serverId, daemonPublicKeyB64: secondOffer.daemonPublicKeyB64 })
    }
    const clientB = await openDevice((await secondLink()).offer, keyB)
    expect((await clientB.call('runtime.owner.identity', {})).owner.runtimeId).toBe(Runtime)
    const observedB = await clientB.call('mesh.inspect', {})
    expect(observedB).toMatchObject({ domain: signed, network: { networkId: signed } })
    expect(observedB.network!.routes.some(route => route.serverId === publisher || route.originPeerId === neighbor.peerId)).toBe(false)
    await expect(clientB.call('mesh.inspect', { domain: manual })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
    await expect(clientA.call('mesh.inspect', { domain: signed })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
    await expect(clientA.call('mesh.link', { domain: signed, offer: secondOffer })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
    await expect(clientA.call('mesh.link', { offer: await endpoint(manager) })).rejects.toMatchObject({ code: 'MESH_LINK_UNAVAILABLE' })
    const foreignKey = await openDevice((await secondLink()).offer, keyA)
    await expect(foreignKey.call('runtime.owner.identity', {})).rejects.toThrow()
    expect(await readFile(originalFile, 'utf8')).toBe(originalBytes)
    expect((await cli<MeshNetworkSettings>(original, ['settings', 'mesh', 'inspect', '--domain', signed, '--operation-id', manualSave])).operation).toBeNull()
    await expect(save(original, await read(original, manual), approved.configuration)).rejects.toThrow(/MESH_DOMAIN_MISMATCH/)
    await assertManual()
    await assertPublisher('both domains operating')

    const epoch = (await inspect(original, manual)).identity!.epoch
    await original.fixture.restart()
    const restored = await networkList(original)
    expect(restored.originalDomain).toBe(manual)
    const after = await Promise.all([endpoint(original, manual), endpoint(original, signed)])
    for (const offer of after) expect(offer).toMatchObject({ serverId: originalOffer.serverId, daemonPublicKeyB64: originalOffer.daemonPublicKeyB64 })
    for (const domain of [manual, signed]) expect((await inspect(original, domain)).identity).toMatchObject({ peerId: own.peerId, epoch: epoch + 1 })
    const restoredAdmission = await cli<{ localJoin: { operationId: string } }>(original, ['mesh', 'group', 'inspect', '--domain', signed])
    expect(restoredAdmission.localJoin.operationId).toBe(operationId)

    const surviving = await openDevice(manualLink.offer, keyA)
    expect((await surviving.call('runtime.owner.identity', {})).owner.runtimeId).toBe(Runtime)
    await cli(manager, ['mesh', 'group', 'revoke'], { operationId, peerId: own.peerId })
    await until(() => inspect(manager), value => value.network?.routes.some(route => route.originPeerId === own.peerId) === false, 'signed route withdrawn')
    expect((await surviving.call('runtime.owner.identity', {})).owner.runtimeId).toBe(Runtime)
    expect((await surviving.call('mesh.inspect', {})).domain).toBe(manual)
  } finally {
    const results = await Promise.allSettled(cleanup.reverse().map(close => Promise.resolve().then(close)))
    const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (errors.length) throw new AggregateError(errors, 'private Mesh domain cleanup')
  }
}, 120_000)

it('joins and revokes via independently addressed real Core entry points', async () => {
  const cleanup: (() => Promise<void>)[] = []
  const roots: string[] = []
  const allowed = generateKeyPair(), unapproved = generateKeyPair(), networkId = 'convergence-' + randomUUID()
  const settings = (core: PrivateCore) => cli<{ identity: Member; revision: string; configuration: Record<string, unknown> }>(core, ['settings','mesh','inspect'])
  const inspect = (core: PrivateCore) => cli<Inspection>(core, ['mesh','group','inspect'])
  const observe = (core: PrivateCore, deviceAccess = false) => cli<{ endpoint: {state: string; offer: Offer}; network: { records:{originPeerId:string;publishers:Published[]}[]; peers: {peerId:string;state:string}[]; routes: {serverId:string;path:string[]}[]; circuits: {serverId:string;circuitId:string;path:string[]}[]; deviceAccessCandidates?: NonNullable<MeshNetworkInspection['network']>['deviceAccessCandidates'] }}>(core,['mesh','inspect', ...(deviceAccess ? ['--device-access'] : [])])
  try {
    const nodes = []
    for (const label of ['M','B','C','X','Y']) {
      const core = await openPrivateCore(); cleanup.push(() => core.close()); roots.push(core.fixture.root)
      const nativeAccessKey = ['X', 'Y'].includes(label)
        ? exportPublicKey((await loadOrCreateRelayKeyPair(join(core.fixture.env.HOME!, '.agentmux', 'relay-client-keypair.json'))).publicKey)
        : null
      let originalSpaceId: string | undefined
      if (nativeAccessKey) {
        const node = await cli<NodeSettings>(core, ['settings', 'node', 'inspect'])
        await cli(core, ['settings', 'node', 'configure'], { operationId: randomUUID(), expectedRevision: node.policyRevision,
          policy: { ...node.policy, displayName: 'Studio ' + label, shareMeshProfile: true } })
        // The bare Core has no configured Desktop Workspace registry. Seed its
        // real durable spatial owner before testing authorized remote reads.
        const spatial = new AgentMuxSpatialStateStore(join(core.fixture.env.AGENTMUX_STATE_DIRECTORY!, 'spatial-state.json'))
        const space = await spatial.registerFolder({ id: 'studio-' + label, hostId: 'local', path: core.fixture.root, name: 'Studio ' + label })
        originalSpaceId = space.spaceId
      }
      const original = await settings(core)
      expect(original.configuration.members).toEqual([])
      expect(original.configuration.peers).toEqual([])
      const gateway = ['M','B','C'].includes(label)
      const listenPort = gateway ? await port() : 0
      const address = {endpoint:'127.0.0.1:' + listenPort, useTls:false}
      const configuration = { ...original.configuration, role:gateway ? 'gateway' : 'participant', networkId, members:[], peers:[],
        endpointAccess: { allowedClientKeys:[exportPublicKey(allowed.publicKey)] },
        ...(gateway ? {listen:{host:'127.0.0.1',port:listenPort},advertisedIngress:[address]} : {}) }
      nodes.push({ label, core, identity:original.identity, configuration, revision:original.revision, address, listenPort, nativeAccessKey, originalSpaceId })
    }
    const [m,b,c,x,y] = [nodes[0]!, nodes[1]!, nodes[2]!, nodes[3]!, nodes[4]!]
    expect(new Set(nodes.map(n => n.identity.peerId)).size).toBe(5)
    const created = await cli<Inspection>(m.core,['mesh','group','create'],{
      expectedRevision:m.revision,operationId:randomUUID(),configuration:m.configuration,validUntil:Date.now()+300000,
    })
    const authorityPublicKey = created.group!.authorityPublicKey
    expect(authorityPublicKey).toBe(m.identity.publicKey)
    type Node = typeof m
    const membership = (node: Node, entry: Node, operationId: string, address = entry.address, entryPeerId = entry.identity.peerId) => ({
      operationId,expectedRevision:node.revision,configuration:node.configuration,
      invitation:{authorityPublicKey,entryPeerId,entry:address,...(node.configuration.role === 'gateway' ? {issuer:m.address} : {})},
    })
    const submit = (node: Node, request: object) => cli<{receipt:Receipt;configuration:string}>(node.core,['mesh','group','join'],request)
    const approved = new Map<Node,string>()
    async function admit(node: Node, entry: Node, entryAddress = entry.address, operationId = randomUUID()) {
      const request = membership(node,entry,operationId,entryAddress)
      const waiting = await submit(node,request)
      expect(waiting).toMatchObject({configuration:'unchanged',receipt:{state:'pending',peerId:node.identity.peerId,operationId}})
      expect(waiting.receipt.directory).toBeUndefined()
      expect((await inspect(node.core)).group).toBeNull()
      const pending = (await inspect(m.core)).group!.pending
      expect(pending.filter(v=>v.peerId===node.identity.peerId)).toEqual([{operationId,peerId:node.identity.peerId,publicKey:node.identity.publicKey}])
      for (const existing of [m,...approved.keys()]) {
        const config = (await settings(existing.core)).configuration
        expect((config.members as Member[]).some(peer => peer.peerId===node.identity.peerId)).toBe(false)
        expect((config.peers as Member[]).some(peer => peer.peerId===node.identity.peerId)).toBe(false)
      }
      if (node===x) {
        // Inspect that exact pending claim through C after admission at B, then adopt via the original B.
        const fromC = await submit(node,membership(node,c,operationId))
        expect(fromC).toMatchObject({configuration:'unchanged',receipt:{state:'pending',peerId:node.identity.peerId,operationId}})
        expect((await inspect(m.core)).group!.pending.filter(v=>v.peerId===node.identity.peerId)).toHaveLength(1)
        expect((await submit(node,request)).receipt.state).toBe('pending')
        const independent = 'independent-while-pending'
        const { peerId, publicKey } = node.identity
        const independentConfiguration = { ...(await settings(node.core)).configuration, role: 'participant', networkId: independent, members: [{ peerId, publicKey }] }
        const mutation = { expectedRevision: node.revision, operationId: randomUUID(), configuration: independentConfiguration }
        await expect(cli(node.core, ['settings','mesh','configure'], mutation)).rejects.toThrow(/MESH_DOMAIN_MISMATCH/)
        const draft = await cli<MeshNetworkSettings>(node.core, ['settings', 'mesh', 'inspect', '--domain', independent])
        await cli(node.core, ['settings', 'mesh', 'configure', '--domain', independent], { ...mutation, expectedRevision: draft.revision })
        await node.core.fixture.restart()
        const listed = await cli<MeshNetworkList>(node.core, ['mesh', 'networks'])
        expect(listed).toMatchObject({ originalDomain: networkId })
        expect(listed.networks).toContainEqual(expect.objectContaining({ domain: networkId, mode: 'signed' }))
        expect(await cli(node.core, ['mesh', 'inspect', '--domain', independent])).toMatchObject({ domain: independent })
        const pendingSettings = await cli<MeshNetworkSettings>(node.core, ['settings', 'mesh', 'inspect', '--domain', networkId])
        expect(pendingSettings).toMatchObject({ domain: networkId, revision: node.revision, configuration: { networkId, role: 'disabled' } })
      }
      const decision = await cli<Inspection>(m.core,['mesh','group','approve'],{operationId,peerId:node.identity.peerId})
      expect(decision.group!.directory.members.some(v=>v.peerId===node.identity.peerId)).toBe(true)
      // Passive inspection only. The original pending operation must complete automatically, including after X restarts.
      const local = await until(()=>inspect(node.core),r=>r.group?.directory.signature===decision.group!.directory.signature,
        node.label+' auto-adopts approved original operation',20000)
      expect(local.group!.directory.members.map(v=>v.peerId)).toContain(node.identity.peerId)
      approved.set(node,operationId)
    }
    await admit(b,m)
    await admit(c,b)
    const mistakenId = randomUUID()
    await expect(submit(x, membership(x, b, mistakenId, b.address, c.identity.peerId))).rejects.toThrow(/MESH_GROUP_ADMISSION_UNCONFIRMED/)
    expect((await inspect(m.core)).group!.pending.some(request => request.operationId === mistakenId)).toBe(false)
    await admit(x, b, b.address, mistakenId)
    await admit(y, c)
    const expectedPeers = nodes.map(node => node.identity.peerId).sort()
    const signatures = new Set<string>()
    for (const node of nodes) {
      const state = await until(() => inspect(node.core), state => state.group?.directory.members.length === expectedPeers.length,
        node.label + ' group convergence')
      expect(state.group!.authorityPublicKey).toBe(authorityPublicKey)
      expect(state.group!.directory.members.map(member => member.peerId).sort()).toEqual(expectedPeers)
      signatures.add(state.group!.directory.signature)
    }
    expect(signatures.size).toBe(1)
    for (const [applicant,entry] of [[x,b],[y,c]]) {
      const seen = await until(()=>observe(applicant.core),r=>r.network.peers.some(p=>p.state==='connected'),applicant.label+' adjacent')
      expect(seen.network.peers.filter(p=>p.state==='connected').map(p=>p.peerId)).toEqual([entry.identity.peerId])
    }
    await m.core.fixture.stopOwner()
    for (const [source, target] of [[x, y], [y, x]] as const) {
      const candidate = (state: Awaited<ReturnType<typeof observe>>) =>
        state.network.deviceAccessCandidates?.find(value => value.peerId === target.identity.peerId)
      const observed = await until(() => observe(source.core, true), state => candidate(state) !== undefined,
        source.label + ' discovers the original access key of ' + target.label + ' across three hops')
      expect(candidate(observed)).toMatchObject({ networkId, authorityPublicKey, peerId: target.identity.peerId,
        runtimeId: target.core.fixture.owner.runtimeId, displayName: 'Studio ' + target.label, clientPublicKey: target.nativeAccessKey,
        keyFingerprint: 'sha256:' + createHash('sha256').update(target.nativeAccessKey!).digest('hex') })
      expect(observed.network.deviceAccessCandidates?.map(value => value.peerId)).toEqual([target.identity.peerId])
      expect((await observe(source.core)).network.deviceAccessCandidates).toBeUndefined()
    }
    const nativeKeyFile = join(y.core.fixture.env.HOME!, '.agentmux', 'relay-client-keypair.json')
    const originalKey = await loadOrCreateRelayKeyPair(nativeKeyFile)
    const keyOfX = await loadOrCreateRelayKeyPair(join(x.core.fixture.env.HOME!, '.agentmux', 'relay-client-keypair.json'))
    const originalRevision = (await settings(y.core)).revision
    const candidateOnX = (state: Awaited<ReturnType<typeof observe>>) =>
      state.network.deviceAccessCandidates?.find(value => value.peerId === y.identity.peerId)
    const candidateOnY = (state: Awaited<ReturnType<typeof observe>>) =>
      state.network.deviceAccessCandidates?.find(value => value.peerId === x.identity.peerId)
    const staleCandidate = candidateOnX(await observe(x.core, true))!
    const makeApproval = async (node: Node, candidate: NonNullable<ReturnType<typeof candidateOnX>>, change?: Partial<MeshDeviceApproval>) => {
      const { authorityPublicKey, peerId, runtimeId, epoch, revision, keyFingerprint } = candidate
      const base = await cli<MeshNetworkSettings>(node.core, ['settings', 'mesh', 'inspect'])
      return { expectedRevision: base.revision, operationId: randomUUID(),
        deviceApproval: { authorityPublicKey, peerId, runtimeId, epoch, revision, keyFingerprint, ...change },
        configuration: { ...base.configuration, endpointAccess: { allowedClientKeys: [...base.configuration.endpointAccess.allowedClientKeys, candidate.clientPublicKey] } } }
    }
    const reachDevice = async (source: Node, target: Node, relayKeyPair: typeof originalKey, admitted: boolean) => {
      const targetOffer = (await observe(target.core)).endpoint.offer
      const linked = await cli<MeshNetworkLink>(source.core, ['mesh', 'group', 'link'], {
        networkId, peerId: target.identity.peerId, runtimeId: target.core.fixture.owner.runtimeId,
        serverId: targetOffer.serverId, daemonPublicKeyB64: targetOffer.daemonPublicKeyB64 })
      const client = await connectAgentMuxRpc({ endpoint: { transport: 'relay', offer: linked.offer }, relayKeyPair })
      try {
        if (!admitted) await expect(client.call('runtime.owner.identity', {})).rejects.toThrow()
        else {
          const { owner } = await client.call('runtime.owner.identity', { expectedRuntimeId: target.core.fixture.owner.runtimeId })
          const { catalog } = await client.call('space.ls', { target: {}, directory: true }, { runtimeFence: { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId } })
          expect(catalog.spaces.some(space => space.spaceId === target.originalSpaceId)).toBe(true)
        }
      } finally { await client.dispose() }
    }
    await reachDevice(x, y, keyOfX, false)
    await reachDevice(y, x, originalKey, false)
    await rename(nativeKeyFile, nativeKeyFile + '.original')
    await until(() => observe(x.core, true), state => !candidateOnX(state), 'missing native key withdraws only its discovery claim')
    const replacementKey = await loadOrCreateRelayKeyPair(nativeKeyFile)
    const replacement = exportPublicKey(replacementKey.publicKey)
    expect(replacement).not.toBe(y.nativeAccessKey)
    const updated = await until(() => observe(x.core, true), state => candidateOnX(state)?.clientPublicKey === replacement, 'new key observed without restarting or editing its original Mesh')
    expect((await settings(y.core)).revision).toBe(originalRevision)
    for (const rejected of [
      await makeApproval(x, staleCandidate),
      await makeApproval(x, candidateOnX(updated)!, { runtimeId: b.core.fixture.owner.runtimeId })
    ]) {
      await expect(cli(x.core, ['settings', 'mesh', 'configure'], rejected)).rejects.toThrow(/MESH_DEVICE_ACCESS_CANDIDATE_CHANGED/)
      const saved = await cli<MeshNetworkSettings>(x.core, ['settings', 'mesh', 'inspect', '--operation-id', rejected.operationId])
      expect(saved).toMatchObject({ revision: rejected.expectedRevision, operation: null, configuration: { endpointAccess: x.configuration.endpointAccess } })
    }
    const approval = await makeApproval(x, candidateOnX(updated)!)
    const unconfiguredDomain = 'unconfigured-device-approval'
    const unconfigured = await cli<MeshNetworkSettings>(x.core, ['settings', 'mesh', 'inspect', '--domain', unconfiguredDomain])
    await expect(cli(x.core, ['settings', 'mesh', 'configure', '--domain', unconfiguredDomain], {
      ...approval, operationId: randomUUID(), expectedRevision: unconfigured.revision, configuration: unconfigured.configuration
    })).rejects.toThrow(/MESH_DEVICE_ACCESS_CANDIDATE_CHANGED/)
    await expect(access(join(x.core.fixture.env.AGENTMUX_STATE_DIRECTORY!, 'mesh-domains',
      createHash('sha256').update(unconfiguredDomain).digest('hex')))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(cli(x.core, ['settings', 'mesh', 'configure'], { ...approval,
      configuration: { ...approval.configuration, endpointAccess: { allowedClientKeys: [replacement] } } })).rejects.toThrow(/MESH_DEVICE_ACCESS_PIN_MISMATCH/)
    const saved = await cli<{ settings: MeshNetworkSettings; diskDurability: string }>(x.core, ['settings', 'mesh', 'configure'], approval)
    expect(saved).toMatchObject({ diskDurability: 'confirmed', settings: { operation: { operationId: approval.operationId }, configuration: approval.configuration } })
    const retry = await cli<{ settings: MeshNetworkSettings; diskDurability: string }>(x.core, ['settings', 'mesh', 'configure'], approval)
    expect(retry.settings.operation).toEqual(saved.settings.operation)
    await expect(cli(x.core, ['settings', 'mesh', 'configure'], {
      ...approval, deviceApproval: { ...approval.deviceApproval, revision: approval.deviceApproval.revision + 1 }
    })).rejects.toThrow(/MESH_OPERATION_MISMATCH/)
    await until(() => cli<MeshNetworkInspection>(x.core, ['mesh', 'inspect']), current => current.activeRevision === saved.settings.revision, 'X applies only its incoming grant')
    await reachDevice(y, x, replacementKey, true)
    await reachDevice(y, x, originalKey, false)
    await reachDevice(x, y, keyOfX, false)
    const reverse = await cli<{ settings: MeshNetworkSettings }>(y.core, ['settings', 'mesh', 'configure'], await makeApproval(y, candidateOnY(await observe(y.core, true))!))
    await until(() => cli<MeshNetworkInspection>(y.core, ['mesh', 'inspect']), current => current.activeRevision === reverse.settings.revision, 'Y independently applies the reverse grant')
    await reachDevice(x, y, keyOfX, true)
    for (const [source,target,pathNodes] of [
      [x,y,[x,b,c,y]], [y,x,[y,c,b,x]], [x,c,[x,b,c]], [y,c,[y,c]],
    ] as const) {
      const path = pathNodes.map(n=>n.identity.peerId)
      const advertised = (state: Awaited<ReturnType<typeof observe>>) =>
        state.network.records.find(r=>r.originPeerId===target.identity.peerId)?.publishers.find(p=>p.endpoint!==undefined)
      const sourceObservation = await until(()=>observe(source.core),r=>Boolean(advertised(r)),source.label+' observes '+target.label+' original endpoint')
      const descriptor = advertised(sourceObservation)!
      const frozen = {networkId,peerId:target.identity.peerId,runtimeId:descriptor.endpoint!.runtimeId,
        serverId:descriptor.serverId,daemonPublicKeyB64:descriptor.endpoint!.daemonPublicKeyB64}
      const linked = await cli<{offer:Offer;url:string;observation:{route:{path:string[];originPeerId:string}}}>(source.core,['mesh','group','link'],frozen)
      // Independent Unix source only checks outcomes. No target-private address is supplied to the resolver.
      const original = (await observe(target.core)).endpoint.offer
      expect(frozen.runtimeId).toBe(target.core.fixture.owner.runtimeId)
      expect(linked.offer).toMatchObject({serverId:original.serverId,daemonPublicKeyB64:original.daemonPublicKeyB64,originPeerId:target.identity.peerId})
      expect(parseConnectionOfferUrl(linked.url)).toEqual(linked.offer)
      expect(linked.observation.route.path).toEqual(path)
      if (source===x && target===y) {
        const wrongNetwork = networkId + '-other'
        const wrongKey = exportPublicKey(generateKeyPair().publicKey)
        for (const changed of [{runtimeId:b.core.fixture.owner.runtimeId},{daemonPublicKeyB64:wrongKey},{peerId:b.identity.peerId},{networkId:wrongNetwork}]) {
          await expect(cli(source.core,['mesh','group','link'],{...frozen,...changed})).rejects.toThrow(/MESH_LINK_UNAVAILABLE/)
        }
      }
      const client = await connectAgentMuxRpc({endpoint:{transport:'relay',offer:linked.offer},relayKeyPair:allowed})
      const stranger = await connectAgentMuxRpc({endpoint:{transport:'relay',offer:linked.offer},relayKeyPair:unapproved})
      try {
        expect((await client.call('runtime.owner.identity',{})).owner.runtimeId).toBe(target.core.fixture.owner.runtimeId)
        await expect(stranger.call('runtime.owner.identity',{})).rejects.toThrow()
        expect((await client.call('runtime.owner.identity',{})).owner.runtimeId).toBe(target.core.fixture.owner.runtimeId)
        const circuits = (await observe(source.core)).network.circuits.filter(v=>v.serverId===frozen.serverId && v.path.join('/')===path.join('/'))
        expect(circuits.length).toBeGreaterThan(0)
        for (const observer of pathNodes.slice(1)) {
          const witnessed = (await observe(observer.core)).network.circuits
          expect(circuits.some(v=>witnessed.some(c=>v.circuitId===c.circuitId && c.path.join('/')===path.join('/')))).toBe(true)
        }
      } finally { await Promise.allSettled([client.dispose(),stranger.dispose()]) }
    }
    await m.core.fixture.restart()
    const groupBeforeRenewal = await until(()=>inspect(m.core),r=>r.group?.directory.members.length===5,'restarted original authority')
    const revoke = {operationId:approved.get(y)!,peerId:y.identity.peerId}
    const renewed = await cli<Inspection>(m.core, ['mesh', 'group', 'renew'], {
      validUntil: groupBeforeRenewal.group!.directory.validUntil + 300_000
    })
    let releaseRenewal!: () => void
    const holdRenewal = new Promise<void>(resolve => { releaseRenewal = resolve })
    const heldEntry = await isolateEntry(b.listenPort, holdRenewal)
    cleanup.push(heldEntry.close)
    const renewalRequest = membership(y, b, revoke.operationId, heldEntry.address)
    const originalRenewal = submit(y, renewalRequest)
    void originalRenewal.catch(() => {})
    try {
      await until(() => heldEntry.accepted, accepted => accepted === 1, 'original admission renewal request reached its entry')
      const conflicting = submit(y, { ...renewalRequest, expectedRevision: randomUUID() }).catch(error => error)
      const rejection = await Promise.race([conflicting, delay(8000, 'original reply still held')])
      expect(rejection).toBeInstanceOf(Error)
      expect((rejection as Error).message).toContain('MESH_GROUP_OPERATION_MISMATCH')
    } finally { releaseRenewal() }
    const renewedJoin = await originalRenewal
    expect(renewedJoin).toMatchObject({ configuration: 'confirmed', receipt: { state: 'approved', operationId: revoke.operationId,
      directory: { signature: renewed.group!.directory.signature } } })
    expect(await settings(y.core)).toMatchObject({ revision: reverse.settings.revision, configuration: { endpointAccess: reverse.settings.configuration.endpointAccess } })
    const withdrawn = await cli<Inspection>(m.core,['mesh','group','revoke'],revoke)
    expect(withdrawn.group!.directory.members.map(v=>v.peerId)).not.toContain(y.identity.peerId)
    const replied = await submit(y,membership(y,b,revoke.operationId))
    expect(replied).toMatchObject({configuration:'unchanged',receipt:{state:'revoked',operationId:revoke.operationId,peerId:y.identity.peerId}})
    expect(replied.receipt.directory).toBeUndefined()
    expect(await settings(y.core)).toMatchObject({ revision: reverse.settings.revision, configuration: { endpointAccess: reverse.settings.configuration.endpointAccess } })
    for (const retained of [m,b,c,x]) {
      await until(()=>inspect(retained.core),r=>r.group?.directory.signature===withdrawn.group!.directory.signature,retained.label+' withdrawal converges')
    }
  } finally {
    const errors = []
    for (const dispose of cleanup.reverse()) { try { await dispose() } catch (error) { errors.push(error) } }
    for (const root of roots) await expect(access(root)).rejects.toMatchObject({code:'ENOENT'})
    if (errors.length) throw new AggregateError(errors,'private group cleanup')
  }
},240000)

/** Dedicated to one test entrant. Interrupts the exact entry without stopping the Core or its other links. */
async function isolateEntry(targetPort: number, replyReady?: Promise<void>) {
  const sockets = new Set<Socket>()
  let online = true, accepted = 0
  const server = createServer(inbound => {
    if (!online) { inbound.destroy(); return }
    const onward = createConnection({ host: '127.0.0.1', port: targetPort })
    accepted++
    for (const socket of [inbound, onward]) {
      sockets.add(socket)
      socket.on('error', () => socket.destroy())
      socket.once('close', () => {
        sockets.delete(socket)
        inbound.destroy()
        onward.destroy()
      })
    }
    inbound.pipe(onward)
    if (replyReady) void replyReady.then(() => { if (!inbound.destroyed) onward.pipe(inbound) })
    else onward.pipe(inbound)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('No loopback gate port')
  return {
    address: { endpoint: '127.0.0.1:' + address.port, useTls: false },
    get accepted() { return accepted },
    partition() { online = false; for (const socket of sockets) socket.destroy() },
    restore() { online = true },
    async close() {
      online = false
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    },
  }
}

it('recovers an expired directory through the original entry without resubmitting the application', async () => {
  const cleanup: (() => Promise<void>)[] = []
  const networkId = 'expiry-' + randomUUID()
  const settings = (core: PrivateCore) => cli<MeshSettings>(core, ['settings', 'mesh', 'inspect'])
  const inspect = (core: PrivateCore) => cli<Inspection>(core, ['mesh', 'group', 'inspect'])
  const mesh = (core: PrivateCore) => cli<MeshLinks>(core, ['mesh', 'inspect'])
  type MeshSettings = { identity: Member; revision: string; configuration: Record<string, unknown> }
  type MeshLinks = { owner: { runtimeId: string }; network: { peers: { peerId: string; state: string }[] } }
  try {
    async function node(role: 'gateway' | 'participant') {
      const core = await openPrivateCore()
      cleanup.push(() => core.close())
      const initial = await settings(core), listenPort = await port()
      const address = { endpoint: '127.0.0.1:' + listenPort, useTls: false }
      const listener = role === 'gateway' ? { listen: { host: '127.0.0.1', port: listenPort }, advertisedIngress: [address] } : {}
      return { core, initial, address, listenPort, configuration: { ...initial.configuration, ...listener, role, networkId } }
    }
    const manager = await node('gateway'), entry = await node('gateway'), member = await node('participant')
    const gate = await isolateEntry(entry.listenPort)
    cleanup.push(() => gate.close())
    const validUntil = Date.now() + 30_000
    const original = await cli<Inspection>(manager.core, ['mesh', 'group', 'create'], {
      operationId: randomUUID(), expectedRevision: manager.initial.revision, configuration: manager.configuration, validUntil,
    })
    for (const [joining, via] of [[entry, manager], [member, entry]] as const) {
      const operationId = randomUUID(), peerId = joining.initial.identity.peerId
      const reply = await cli<{ receipt: Receipt }>(joining.core, ['mesh', 'group', 'join'], {
        operationId, expectedRevision: joining.initial.revision, configuration: joining.configuration,
        invitation: { authorityPublicKey: original.group!.authorityPublicKey, entryPeerId: via.initial.identity.peerId,
          entry: joining === member ? gate.address : via.address, ...(joining === entry ? { issuer: manager.address } : {}) },
      })
      expect(reply.receipt.state).toBe('pending')
      await cli(manager.core, ['mesh', 'group', 'approve'], { operationId, peerId })
      await until(() => inspect(joining.core), state => state.group?.directory.validUntil === validUntil, 'original directory adopted')
    }
    const entryId = entry.initial.identity.peerId
    const connected = (state: MeshLinks) => state.network.peers.filter(peer => peer.state === 'connected').map(peer => peer.peerId)
    await until(() => mesh(member.core), state => connected(state).includes(entryId), 'original entry authenticated')
    gate.partition()
    const renewed = await cli<Inspection>(manager.core, ['mesh', 'group', 'renew'], { validUntil: Date.now() + 120_000 })
    await until(() => inspect(entry.core), state => state.group?.directory.signature === renewed.group?.directory.signature, 'entry receives renewal')
    await delay(Math.max(0, validUntil - Date.now() + 100))
    expect((await inspect(member.core)).group!.directory.validUntil).toBe(validUntil)
    expect(connected(await mesh(member.core))).toEqual([])
    gate.restore()
    const recovered = await until(() => inspect(member.core), state => state.group?.directory.signature === renewed.group?.directory.signature,
      'member automatically recovers expired membership', 25_000)
    expect(recovered.identity.peerId).toBe(member.initial.identity.peerId)
    const live = await until(() => mesh(member.core), state => connected(state).includes(entryId), 'the original adjacency authenticates again', 12_000)
    expect(live.owner.runtimeId).toBe(member.core.fixture.owner.runtimeId)
  } finally {
    const results = await Promise.allSettled(cleanup.reverse().map(dispose => dispose()))
    expect(results.filter(result => result.status === 'rejected')).toEqual([])
  }
}, 120_000)
