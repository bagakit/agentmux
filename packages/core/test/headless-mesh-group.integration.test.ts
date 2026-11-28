import { createServer } from 'node:net'
import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { generateKeyPair, exportPublicKey } from '../../relay/src/e2ee.js'
import { headlessFixture, until } from './helpers/headless-runtime-fixture.js'
import { runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { parseConnectionOfferUrl } from '../../relay/src/connection-offer.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'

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

it('joins and revokes via independently addressed real Core entry points', async () => {
  const cleanup: (() => Promise<void>)[] = []
  const roots: string[] = []
  const allowed = generateKeyPair(), unapproved = generateKeyPair(), networkId = 'convergence-' + randomUUID()
  const settings = (core: PrivateCore) => cli<{ identity: Member; revision: string; configuration: Record<string, unknown> }>(core, ['settings','mesh','inspect'])
  const inspect = (core: PrivateCore) => cli<Inspection>(core, ['mesh','group','inspect'])
  const observe = (core: PrivateCore) => cli<{ endpoint: {state: string; offer: Offer}; network: { records:{originPeerId:string;publishers:Published[]}[]; peers: {peerId:string;state:string}[]; routes: {serverId:string;path:string[]}[]; circuits: {serverId:string;circuitId:string;path:string[]}[] }}>(core,['mesh','inspect'])
  try {
    const nodes = []
    for (const label of ['M','B','C','X','Y']) {
      const core = await openPrivateCore(); cleanup.push(() => core.close()); roots.push(core.fixture.root)
      const original = await settings(core)
      expect(original.configuration.members).toEqual([])
      expect(original.configuration.peers).toEqual([])
      const gateway = ['M','B','C'].includes(label)
      const listenPort = gateway ? await port() : 0
      const address = {endpoint:'127.0.0.1:' + listenPort, useTls:false}
      const configuration = { ...original.configuration, role:gateway ? 'gateway' : 'participant', networkId, members:[], peers:[],
        endpointAccess: { allowedClientKeys:[exportPublicKey(allowed.publicKey)] },
        ...(gateway ? {listen:{host:'127.0.0.1',port:listenPort},advertisedIngress:[address]} : {}) }
      nodes.push({ label, core, identity:original.identity, configuration, revision:original.revision, address, listenPort })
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
        await node.core.fixture.restart()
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
    await until(()=>inspect(m.core),r=>r.group?.directory.members.length===5,'restarted original authority')
    const revoke = {operationId:approved.get(y)!,peerId:y.identity.peerId}
    const withdrawn = await cli<Inspection>(m.core,['mesh','group','revoke'],revoke)
    expect(withdrawn.group!.directory.members.map(v=>v.peerId)).not.toContain(y.identity.peerId)
    const replied = await submit(y,membership(y,b,revoke.operationId))
    expect(replied).toMatchObject({configuration:'unchanged',receipt:{state:'revoked',operationId:revoke.operationId,peerId:y.identity.peerId}})
    expect(replied.receipt.directory).toBeUndefined()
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
