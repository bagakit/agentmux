import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { AgentMuxError } from '../../core/dist/errors.js'
import { AgentMuxControlServer } from '../../core/dist/public-rpc-server.js'
import { connectAgentMuxRpc } from '../../core/dist/public-rpc-client.js'
import { AgentMuxRpcService } from '../../core/dist/public-rpc-service.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../core/test/helpers/object-cli-rpc.js'
import { createConnectionServices } from '../src/connection-services.js'
import { config, roomBindingFixture } from './fixtures/room-binding.js'

const cleanup: Array<() => void | Promise<void>> = []
const memberEvidence: unknown[] = []
afterAll(async () => { if (process.env.AGENTMUX_MEMBER_ACCESS_OWNER_FACTS) await writeFile(process.env.AGENTMUX_MEMBER_ACCESS_OWNER_FACTS, JSON.stringify({ schema: 'agentmux.member-access-owner-consumer.v1', scenarios: memberEvidence }, null, 2) + '\n') })
afterEach(async () => {
  const failures: unknown[] = []
  try {
    for (const close of cleanup.splice(0).reverse()) { try { await close() } catch (error) { failures.push(error) } }
  } finally { try { vi.restoreAllMocks() } catch (error) { failures.push(error) } }
  if (failures.length) throw new AggregateError(failures, 'Public room binding test cleanup failed')
})
async function fixture(retired = true) {
  const f = await roomBindingFixture(true, { retired }); cleanup.push(() => f.close())
  // The original Desktop Host composition shares its one database, spatial owner and exact Core client.
  const services = await createConnectionServices({ directory: join(f.root, 'desktop-connections'), bindings: { spatial: f.spatial, checkpoint: f.checkpoint, session: async ref => ref.hostId === 'local' ? await f.client.readAgentSession(ref.agentSessionId) : null } })
  cleanup.push(() => services.close())
  const socketPath = join(f.root, 'public.sock'), server = new AgentMuxControlServer({ socketPath, connections: services.connections, spatialState: f.spatial, coreClients: () => [{ hostId: 'local', client: f.client }] })
  await server.start(); cleanup.push(() => server.stop())
  const env = objectCliEnvironment(f.root)
  const cli = (args: string[], input?: unknown) => runCompiledObjectCli(['--endpoint', 'unix:' + socketPath, 'connection', ...args], env, input === undefined ? '' : JSON.stringify(input))
  const configured = await cli(['configure', '--input', '-'], { operationId: 'configure-public', expectedRevision: null, connection: config })
  expect(configured.code, configured.stdout + configured.stderr).toBe(0)
  return { ...f, services, server, socketPath, cli, env }
}
function result(output: { code: number | null; stdout: string; stderr: string }) { expect(output.code, output.stdout + output.stderr).toBe(0); return JSON.parse(output.stdout).result }

describe('room binding real public consumers', () => {
  it('binds and relinks an exact durable Session without a Region through the public CLI', async () => {
    const f = await fixture(false), { regionAnchor: _presentation, ...input } = f.input
    const read = vi.spyOn(f.spatial, 'read').mockRejectedValue(new Error('No GUI graph is available'))
    const saved = result(await f.cli(['bind', '--input', '-'], input))
    expect(saved, JSON.stringify(saved)).toMatchObject({ state: 'applied', binding: { agentSessionId: input.agentSessionId, executionHostId: 'local', revision: 1 } })
    expect(saved.binding).not.toHaveProperty('regionAnchor')
    expect(saved.binding.sourceCheckpoints).toEqual([await f.client.sessionHistoryCheckpoint(input.agentSessionId)])
    const linked = result(await f.cli(['binding', 'relink', '--input', '-'], { ...input, operationId: 'headless-relink', expectedRevision: 1, externalConversationId: 'next-exact-group' }))
    expect(linked).toMatchObject({ state: 'applied', binding: { revision: 2, externalConversationId: 'next-exact-group' } })
    expect(linked.binding).not.toHaveProperty('regionAnchor')
    const wrong = result(await f.cli(['binding', 'relink', '--input', '-'], { ...input, operationId: 'headless-foreign-host', expectedRevision: 2, executionHostId: 'foreign-host' }))
    expect(wrong).toEqual({ operationId: 'headless-foreign-host', action: 'relink', state: 'refused', code: 'ROOM_BINDING_TARGET_CHANGED' })
    const missing = result(await f.cli(['binding', 'relink', '--input', '-'], { ...input, operationId: 'headless-missing-session', expectedRevision: 2, agentSessionId: 'missing-session' }))
    expect(missing).toEqual({ operationId: 'headless-missing-session', action: 'relink', state: 'refused', code: 'ROOM_BINDING_TARGET_CHANGED' })
    const source = result(await f.cli(['binding', 'relink', '--input', '-'], { ...input, operationId: 'headless-foreign-source', expectedRevision: 2, expectedSource: { ...input.expectedSource, nativeSessionId: 'foreign-source' } }))
    expect(source).toEqual({ operationId: 'headless-foreign-source', action: 'relink', state: 'refused', code: 'ROOM_BINDING_SOURCE_CHANGED' })
    expect(result(await f.cli(['binding', 'inspect', '--binding', input.bindingId])).binding).toEqual(linked.binding)
    expect(read).not.toHaveBeenCalled()
    read.mockRestore(); await f.unchanged()
  }, 20_000)
  it('binds through compiled CLI and original Desktop Host ports, then SDK inspects and CLI pauses and explicitly relinks', async () => {
    const f = await fixture(); f.input.externalConversationId = 'room/project-alpha'
    const saved = result(await f.cli(['bind', '--input', '-'], f.input))
    expect(saved).toMatchObject({ state: 'applied', binding: { revision: 1, executionHostId: 'local', agentSessionId: f.input.agentSessionId, externalConversationId: 'room/project-alpha', authorizedBy: { kind: 'user' } } })
    expect(saved.binding.sourceCheckpoints).toEqual([await f.client.sessionHistoryCheckpoint(f.input.agentSessionId)])
    const sdk = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.socketPath } }); cleanup.push(() => sdk.dispose())
    expect((await sdk.call('connection.binding.inspect', { operationId: f.input.operationId })).operation).toEqual(saved)
    const found = result(await f.cli(['binding', 'ls', '--host', 'local', '--session', f.input.agentSessionId]))
    expect(found.bindings).toEqual([saved.binding])
    const paused = result(await f.cli(['binding', 'pause', '--input', '-'], { operationId: 'public-pause', bindingId: f.input.bindingId, expectedRevision: 1 }))
    expect(paused).toMatchObject({ state: 'applied', binding: { revision: 2, state: 'paused' } })
    const relinked = result(await f.cli(['binding', 'relink', '--input', '-'], { ...f.input, operationId: 'public-relink', expectedRevision: 2, externalConversationId: 'new-group' }))
    expect(relinked).toMatchObject({ state: 'applied', binding: { revision: 3, externalConversationId: 'new-group' } })
    expect(result(await f.cli(['binding', 'inspect', '--operation-id', f.input.operationId])).operation).toEqual(saved)
    expect(result(await f.cli(['binding', 'inspect', '--binding', f.input.bindingId, '--revision', '1'])).binding).toEqual(saved.binding)
    expect(f.services.bindings?.publicationAuthority(f.input.bindingId, 1)).toMatchObject({ authorized: false, binding: saved.binding })
    expect(f.services.bindings?.publicationAuthority(f.input.bindingId, 3).authorized).toBe(true)
    await f.unchanged()
  }, 20_000)
  it('uses the same original operation after a lost delivery response and requires exact actor grants', async () => {
    const f = await fixture(), bindings = f.services.connections.bindings!
    const original = bindings.bind.bind(bindings)
    vi.spyOn(bindings, 'bind').mockImplementationOnce(async (input, context) => { await original(input, context); throw new AgentMuxError('The response could not confirm the original operation.', 'CONTROL_UNAVAILABLE') })
    const unknown = await f.cli(['bind', '--input', '-'], f.input)
    expect(unknown.code).not.toBe(0)
    const inspected = result(await f.cli(['binding', 'inspect', '--operation-id', f.input.operationId]))
    expect(inspected.operation).toMatchObject({ operationId: f.input.operationId, state: 'applied', binding: { revision: 1 } })
    expect(result(await f.cli(['bind', '--input', '-'], f.input))).toEqual(inspected.operation)
    const granted = result(await f.cli(['grant', '--input', '-'], { operationId: 'public-grant', bindingId: f.input.bindingId, expectedBindingRevision: 1, grantId: 'input-actor', expectedRevision: null, actor: { application: config.application, idType: 'open_id', userId: 'acct@example.test/成员' }, capabilities: ['input', 'answer'], state: 'active' }))
    expect(granted.grant).toMatchObject({ bindingRevision: 1, externalConversationId: f.input.externalConversationId, capabilities: ['input', 'answer'] })
    expect(granted.grant.capabilities).not.toContain('permission')
    const forged = await f.cli(['bind', '--input', '-'], { ...f.input, operationId: 'forged', authorizedBy: { kind: 'user', id: 'forged-human' } })
    expect(forged.code).not.toBe(0)
    expect(result(await f.cli(['binding', 'inspect', '--operation-id', 'forged'])).operation).toBeNull()
    await f.unchanged()
  }, 20_000)
  it('keeps exact public bind and relink usable across unrelated commits, while a changed Host or native source preserves the old binding and grant', async () => {
    const f = await fixture(), nativeCheckpoint = f.client.conversationCheckpoint.bind(f.client)
    const checkpoints = vi.spyOn(f.client, 'conversationCheckpoint')
    const sdk = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.socketPath } }); cleanup.push(() => sdk.dispose())
    async function interleave<T>(call: () => Promise<T>, change: Parameters<typeof f.change>[0]): Promise<T> {
      let reached = false, release!: () => void
      const held = new Promise<void>(resolve => { release = resolve })
      checkpoints.mockImplementationOnce(async ref => {
        expect(ref).toEqual({ hostId: f.input.executionHostId, agentSessionId: f.input.agentSessionId })
        const cut = await nativeCheckpoint(ref)
        reached = true; await held; return cut
      })
      const work = call()
      try { await vi.waitFor(() => expect(reached).toBe(true), { timeout: 5_000 }); await f.change(change) }
      finally { release(); await work.catch(() => {}) }
      return await work
    }
    const saved = result(await interleave(() => f.cli(['bind', '--input', '-'], f.input), graph => { graph.regions[1]!.agentSessionId = 'unrelated-agent' }))
    expect(saved).toMatchObject({ state: 'applied', binding: { revision: 1, executionHostId: f.input.executionHostId, agentSessionId: f.input.agentSessionId } })
    expect(saved.binding.sourceCheckpoints).toEqual([await f.client.sessionHistoryCheckpoint(f.input.agentSessionId)])
    const relink = { ...f.input, operationId: 'interleaved-public-relink', expectedRevision: 1, externalConversationId: 'new-group' }
    const linked = await interleave(() => sdk.call('connection.binding.relink', relink), graph => { graph.tabLayouts.tab!.activeRegionId = 'other-region' })
    expect(linked).toMatchObject({ state: 'applied', binding: { revision: 2, externalConversationId: 'new-group' } })
    if (linked.state !== 'applied') throw new Error('Original public relink was not completed')
    const grant = await sdk.call('connection.grant', { operationId: 'interleaved-grant', bindingId: f.input.bindingId, expectedBindingRevision: 2, grantId: 'original-actor-grant', expectedRevision: null,
      actor: { application: config.application, idType: 'open_id', userId: 'original-actor' }, capabilities: ['input'], state: 'active' })
    expect(grant).toMatchObject({ state: 'applied', grant: { bindingRevision: 2 } })
    const before = await sdk.call('connection.binding.inspect', { bindingId: f.input.bindingId })
    const wrongHost = result(await interleave(() => f.cli(['binding', 'relink', '--input', '-'], { ...relink, operationId: 'late-wrong-host', expectedRevision: 2 }), graph => {
      graph.regions.find(region => region.regionId === f.input.regionAnchor!.regionId)!.execution!.hostId = 'other-host'
    }))
    expect(wrongHost).toEqual({ operationId: 'late-wrong-host', action: 'relink', state: 'refused', code: 'ROOM_BINDING_TARGET_CHANGED' })
    expect(await sdk.call('connection.binding.inspect', { bindingId: f.input.bindingId })).toEqual(before)
    await f.change(graph => { graph.regions.find(region => region.regionId === f.input.regionAnchor!.regionId)!.execution!.hostId = f.input.executionHostId })
    const wrongSource = await sdk.call('connection.binding.relink', { ...relink, operationId: 'wrong-public-source', expectedRevision: 2, expectedSource: { ...f.input.expectedSource, nativeSessionId: 'another-native-source' } })
    expect(wrongSource).toEqual({ operationId: 'wrong-public-source', action: 'relink', state: 'refused', code: 'ROOM_BINDING_SOURCE_CHANGED' })
    expect(await sdk.call('connection.binding.inspect', { bindingId: f.input.bindingId })).toEqual(before)
    expect(result(await f.cli(['binding', 'inspect', '--operation-id', f.input.operationId])).operation).toEqual(saved)
    await f.unchanged()
  }, 20_000)
  it('preserves saved member decisions through public SDK and compiled CLI filter edits without replaying the original grant', async () => {
    const f = await fixture(), sdk = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.socketPath } }); cleanup.push(() => sdk.dispose())
    const saved = result(await f.cli(['bind', '--input', '-'], f.input))
    const owner = f.services.connections.bindings!, originalGrant = owner.grant.bind(owner)
    const dispatch = vi.spyOn(owner, 'grant').mockImplementationOnce(async (input, context) => { await originalGrant(input, context); throw new AgentMuxError('The original grant reply was not confirmed.', 'CONTROL_UNAVAILABLE') })
    const firstInput = { operationId: 'original-member-save', bindingId: f.input.bindingId, expectedBindingRevision: 1, grantId: 'original-member', expectedRevision: null,
      actor: { application: config.application, idType: 'open_id', userId: 'original-member' }, capabilities: ['input', 'answer', 'permission'] as ['input', 'answer', 'permission'], state: 'active' as const }
    const lost = await f.cli(['grant', '--input', '-'], firstInput)
    expect(lost.code).not.toBe(0)
    const confirmed = await sdk.call('connection.binding.inspect', { operationId: firstInput.operationId })
    expect(confirmed.operation).toMatchObject({ state: 'applied', grant: { revision: 1, bindingRevision: 1, capabilities: firstInput.capabilities } })
    if (confirmed.operation?.state !== 'applied' || !confirmed.operation.grant) throw new Error('Original grant receipt missing')
    const revokedInput = { ...firstInput, operationId: 'revoked-member-save', grantId: 'revoked-member', actor: { ...firstInput.actor, userId: 'revoked-member' }, capabilities: ['input'] as ['input'], state: 'revoked' as const }
    const revoked = await sdk.call('connection.grant', revokedInput)
    expect(revoked.state).toBe('applied'); if (revoked.state !== 'applied' || !revoked.grant) throw new Error('Original revoked grant receipt missing')
    const inputScope = { ...f.input.scope, input: 'all-messages' as const }
    const inputEdit = await sdk.call('connection.binding.relink', { ...f.input, operationId: 'explicit-input-filter', expectedRevision: 1, scope: inputScope })
    const afterInput = await sdk.call('connection.binding.inspect', { bindingId: f.input.bindingId })
    memberEvidence.push({ stage: 'input-filter', saved, originalGrant: confirmed.operation, revoked, inputEdit, current: afterInput, grantDispatches: dispatch.mock.calls.length })
    expect(afterInput.grants, 'public filtering retains both original active and revoked member decisions').toEqual([
      confirmed.operation.grant, revoked.grant
    ])
    const publicationScope = f.input.scope
    const publicationEdit = result(await f.cli(['binding', 'relink', '--input', '-'], { ...f.input, operationId: 'explicit-publication-filter', expectedRevision: 2, scope: publicationScope }))
    const afterPublication = result(await f.cli(['binding', 'inspect', '--binding', f.input.bindingId]))
    expect(afterPublication.current).toMatchObject({ revision: 3, publicationBoundary: { revision: 1 } })
    expect(afterPublication.grants).toEqual([confirmed.operation.grant, revoked.grant])
    expect(result(await f.cli(['binding', 'inspect', '--operation-id', firstInput.operationId])).operation).toEqual(confirmed.operation)
    expect(result(await f.cli(['binding', 'inspect', '--operation-id', revokedInput.operationId])).operation).toEqual(revoked)
    expect(await sdk.call('connection.grant', { ...firstInput, operationId: 'stale-binding-save', expectedRevision: 1 })).toMatchObject({ state: 'refused', code: 'ROOM_BINDING_REVISION_CONFLICT' })
    expect(await sdk.call('connection.grant', { ...firstInput, operationId: 'explicit-revoke', expectedBindingRevision: 3,
      expectedRevision: 1, state: 'revoked', capabilities: [] })).toMatchObject({ state: 'applied', grant: { state: 'revoked', revision: 2, bindingRevision: 3 } })
    expect(await sdk.call('connection.grant', { ...firstInput, operationId: 'stale-member-save', expectedBindingRevision: 3, expectedRevision: 1 })).toMatchObject({ state: 'refused', code: 'ROOM_GRANT_REVISION_CONFLICT' })
    expect(f.services.bindings!.publicationAuthority(f.input.bindingId, 1).authorized).toBe(true)
    expect(f.services.bindings!.publicationAuthority(f.input.bindingId, 3).authorized).toBe(true)
    expect(dispatch.mock.calls.filter(([input]) => input.operationId === firstInput.operationId), 'scope editing only inspects the original unknown grant; it never resends it').toHaveLength(1)
    expect(await sdk.call('connection.binding.inspect', { operationId: f.input.operationId })).toMatchObject({ operation: saved })
    await f.unchanged()
    memberEvidence.push({ stage: 'publication-filter', publicationEdit, current: afterPublication, originalGrant: await sdk.call('connection.binding.inspect', { operationId: firstInput.operationId }), originalGrantDispatches: dispatch.mock.calls.filter(([input]) => input.operationId === firstInput.operationId).length })
  }, 30_000)
  it('keeps absent binding owners local and publishes usable generated help', async () => {
    const f = await fixture(), service = new AgentMuxRpcService({ connections: f.connections, spatialState: f.spatial }), principal = { principal: { kind: 'user' as const, id: 'fixture-user' } }
    cleanup.push(() => service.dispose())
    const bindHelp = await runCompiledObjectCli(['connection', 'bind', '--help'], f.env)
    expect(bindHelp.code).toBe(0); expect(bindHelp.stdout).toContain('expectedSource'); expect(bindHelp.stdout).toContain('Existing history is excluded')
    const skill = await runCompiledObjectCli(['connection', '--skill'], f.env)
    expect(skill.code).toBe(0); expect(skill.stdout).toContain('# connection module'); expect(skill.stdout).toContain('The connection owner holds configured adapters, bindings, grants, ingress and delivery')
    const inspectHelp = await runCompiledObjectCli(['connection', 'binding', 'inspect', '--help'], f.env)
    expect(inspectHelp.code).toBe(0); expect(inspectHelp.stdout).toContain('connection binding inspect')
    const grantHelp = await runCompiledObjectCli(['connection', 'grant', '--help'], f.env)
    expect(grantHelp.code).toBe(0); expect(grantHelp.stdout).toContain('connection grant')
    await expect(service.call('connection.bind', f.input, {})).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
    delete f.connections.bindings
    await expect(service.call('connection.bind', f.input, principal)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
    expect(await service.call('connection.ls', {}, principal)).toHaveProperty('connections')
    expect(await service.call('space.state', {}, principal)).toHaveProperty('state.graph')
    await f.unchanged()
  }, 20_000)
})
