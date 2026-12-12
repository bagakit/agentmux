import { appendFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseRoomBindingParams, parseRoomBindingResult } from '../../core/src/connections.js'
import { RoomBindingHost } from '../src/room-binding.js'
import { config, context, roomBindingFixture } from './fixtures/room-binding.js'

const fixtures: Awaited<ReturnType<typeof roomBindingFixture>>[] = []
afterEach(async () => {
  const failures: unknown[] = []
  try {
    for (const f of fixtures.splice(0)) { try { await f.close() } catch (error) { failures.push(error) } }
  } finally { try { vi.restoreAllMocks() } catch (error) { failures.push(error) } }
  if (failures.length) throw new AggregateError(failures, 'Room binding test cleanup failed')
})
async function fixture(native = true) { const f = await roomBindingFixture(native); fixtures.push(f); return f }
const reply = (uuid: string, text: string) => JSON.stringify({ sessionId: 'original-native', uuid, type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } }) + '\n'

describe('original room binding and grants', () => {
  it('saves the exact first native cut and operation atomically, excluding old history without touching the Agent', async () => {
    const f = await fixture(), initial = await f.client.sessionHistoryCheckpoint(f.input.agentSessionId)
    const operation = await f.bindings.bind(f.input, context)
    expect(operation.state).toBe('applied'); if (operation.state !== 'applied') throw new Error('Binding not applied')
    expect(operation.binding).toMatchObject({ executionHostId: 'local', agentSessionId: f.input.agentSessionId, regionAnchor: f.input.regionAnchor, revision: 1, sourceCheckpoints: [initial], authorizedBy: context.actor })
    expect(await f.bindings.bind(f.input, context)).toEqual(operation)
    expect((await f.bindings.inspect({ operationId: f.input.operationId })).operation).toEqual(operation)
    await expect(f.bindings.bind({ ...f.input, externalConversationId: 'another-group' }, context)).rejects.toMatchObject({ code: 'ROOM_BINDING_OPERATION_CONFLICT' })
    await f.unchanged()
    await appendFile(f.transcript, reply('new-assistant', 'Future reply'))
    const changes = await f.client.readSessionHistoryChanges(f.input.agentSessionId, { checkpoint: operation.binding.sourceCheckpoints[0]! })
    expect(changes.items).toHaveLength(1); expect(changes.items[0]?.id).toBe('new-assistant')
    expect(f.connections.database.prepare('SELECT COUNT(*) AS n FROM room_binding_revision').get()?.n).toBe(1)
  })
  it('reuses another Region for the same Session, while audience and replacement occupants require explicit relink', async () => {
    const f = await fixture(), original = await f.bindings.bind(f.input, context)
    const reused = await f.bindings.bind({ ...f.input, operationId: 'reuse', bindingId: 'other-binding', regionAnchor: { regionId: 'other-region' } }, context)
    expect(reused).toEqual({ ...original, operationId: 'reuse', reused: true })
    const different = await f.bindings.bind({ ...f.input, operationId: 'different-group', bindingId: 'different-binding', externalConversationId: 'other-group' }, context)
    expect(different).toMatchObject({ state: 'refused', code: 'ROOM_BINDING_MAPPING_CONFLICT' })
    await f.change(graph => { graph.tabLayouts.tab!.activeRegionId = 'other-region' })
    expect(f.bindings.readCurrent(f.input.bindingId)).toEqual(original.state === 'applied' ? original.binding : null)
    await f.change(graph => { graph.regions[0]!.agentSessionId = 'replacement-agent' })
    expect(f.bindings.publicationAuthority(f.input.bindingId, 1)).toMatchObject({ authorized: true, binding: { agentSessionId: f.input.agentSessionId } })
    expect(await f.bindings.bind({ ...f.input, operationId: 'replacement' }, context)).toMatchObject({ state: 'refused', code: 'ROOM_BINDING_TARGET_CHANGED' })
    expect(await f.bindings.inspect({ operationId: f.input.operationId })).toMatchObject({ operation: original, current: { revision: 1 } })
  })
  it.each([
    ['bind', 'checkpoint'],
    ['relink', 'authority']
  ] as const)('completes %s after an unrelated spatial commit during the original %s await', async (action, barrier) => {
    const f = await fixture(), original = action === 'relink' ? await f.bindings.bind(f.input, context) : null
    let release!: () => void, reached = false, authorityChecks = 0
    const held = new Promise<void>(resolve => { release = resolve })
    let captured: Awaited<ReturnType<typeof f.checkpoint>> | undefined
    const checkpoint = async (ref: Parameters<typeof f.checkpoint>[0]) => {
      captured = await f.checkpoint(ref)
      if (barrier === 'checkpoint') { reached = true; await held }
      return captured
    }
    const bindings = new RoomBindingHost({ connections: f.connections, spatial: f.spatial, checkpoint })
    const authority = { ...context, assertCurrent: async () => {
      if (++authorityChecks === 2 && barrier === 'authority') { reached = true; await held }
    } }
    const input = { ...f.input, operationId: 'unrelated-' + action }
    const work = action === 'bind' ? bindings.bind(input, authority) : bindings.relink({ ...input, expectedRevision: 1, externalConversationId: 'relinked-group' }, authority)
    try {
      await vi.waitFor(() => expect(reached).toBe(true))
      expect((await bindings.inspect({ operationId: input.operationId })).operation?.state).toBe('preparing')
      f.connections.database.exec('BEGIN IMMEDIATE; COMMIT')
      const before = (await f.spatial.read())!
      await f.change(graph => { graph.regions[1]!.agentSessionId = 'unrelated-agent'; graph.tabLayouts.tab!.activeRegionId = 'other-region' })
      const after = (await f.spatial.read())!
      expect(after.revision).toBeGreaterThan(before.revision)
      expect(after.graph.regions.find(region => region.regionId === input.regionAnchor!.regionId)).toEqual(before.graph.regions.find(region => region.regionId === input.regionAnchor!.regionId))
    } finally { release(); await work.catch(() => {}) }
    const operation = await work
    expect(operation.state).toBe('applied'); if (operation.state !== 'applied' || !captured) throw new Error('Original binding was not completed')
    expect(operation.binding).toMatchObject({ revision: action === 'bind' ? 1 : 2, agentSessionId: f.input.agentSessionId, authorizedBy: context.actor })
    expect(operation.binding.sourceCheckpoints).toEqual(captured.checkpoint.frontier.cuts.filter(cut => cut.kind === 'native').map(cut => cut.checkpoint))
    expect((await bindings.inspect({ operationId: input.operationId })).operation).toEqual(operation)
    if (original?.state === 'applied') expect(bindings.readExact(f.input.bindingId, 1)).toEqual(original.binding)
    await f.unchanged()
  })
  it('refuses a replaced exact Region occupant across asynchronous cut without keeping a SQL transaction open', async () => {
    const f = await fixture()
    let release!: () => void
    const checkpoint = vi.fn(async (ref: Parameters<typeof f.checkpoint>[0]) => { await new Promise<void>(resolve => { release = resolve }); return await f.checkpoint(ref) })
    const bindings = new RoomBindingHost({ connections: f.connections, spatial: f.spatial, checkpoint })
    const operation = bindings.bind(f.input, context)
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    expect((await bindings.inspect({ operationId: f.input.operationId })).operation?.state).toBe('preparing')
    // A synchronous write succeeds during the Core await: no cross-owner transaction is held.
    f.connections.database.exec('BEGIN IMMEDIATE; COMMIT')
    await f.change(graph => { graph.regions[0]!.agentSessionId = 'replacement-agent' }); release()
    expect(await operation).toMatchObject({ state: 'refused', code: 'ROOM_BINDING_TARGET_CHANGED' })
    expect(bindings.readCurrent(f.input.bindingId)).toBeNull()
    await f.unchanged()
  })
  it('keeps immutable revisions and original cuts through pause, explicit fresh relink and a real owner process restart', async () => {
    const f = await fixture(), first = await f.bindings.bind(f.input, context)
    await appendFile(f.transcript, reply('during-pause', 'Private before fresh cut'))
    const paused = await f.bindings.pause({ operationId: 'pause', bindingId: f.input.bindingId, expectedRevision: 1 }, context)
    expect(paused).toMatchObject({ state: 'applied', binding: { revision: 2, state: 'paused' } })
    expect(f.bindings.publicationAuthority(f.input.bindingId, 1)).toMatchObject({ authorized: false, reason: 'binding-revised' })
    expect(f.bindings.publicationAuthority(f.input.bindingId, 2)).toMatchObject({ authorized: false, reason: 'paused' })
    expect(await f.bindings.bind({ ...f.input, operationId: 'implicit-resume' }, context)).toMatchObject({ state: 'refused', code: 'ROOM_BINDING_PAUSED' })
    const relinked = await f.bindings.relink({ ...f.input, operationId: 'explicit-relink', expectedRevision: 2, externalConversationId: 'new-group' }, context)
    expect(relinked).toMatchObject({ state: 'applied', binding: { revision: 3, externalConversationId: 'new-group' } })
    expect(f.bindings.readExact(f.input.bindingId, 1)).toEqual(first.state === 'applied' ? first.binding : null)
    expect((await f.bindings.inspect({ operationId: f.input.operationId })).operation).toEqual(first)
    if (relinked.state !== 'applied') throw new Error('Relink not applied')
    expect((await f.client.readSessionHistoryChanges(f.input.agentSessionId, { checkpoint: relinked.binding.sourceCheckpoints[0]! })).items).toEqual([])
    const script = `import {ConnectionHost,RoomBindingHost} from './packages/connectors/dist/index.js'; import {AgentMuxSpatialStateStore} from './packages/core/dist/spatial-state.js'; import {join} from 'node:path'; const root=process.argv[1];const c=new ConnectionHost({databasePath:join(root,'connections.sqlite'),secrets:{resolve:async()=>null}});const spatial=new AgentMuxSpatialStateStore(join(root,'spatial.json'));const b=new RoomBindingHost({connections:c,spatial,checkpoint:async()=>{throw new Error('Read cannot capture a fresh cut')}});console.log(JSON.stringify({original:await b.inspect({operationId:'bind-original'}),current:b.readCurrent('original-binding'),spatial:await spatial.read()}));c.close()`
    const restarted = JSON.parse((await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, f.root])).stdout)
    expect(restarted.original.operation).toEqual(first); expect(restarted.current).toEqual(relinked.binding)
    expect(restarted.spatial).toEqual(await f.spatial.read())
  })
  it('scopes actor grants to issuer, ID type, exact group and binding revision, independently of publication', async () => {
    const f = await fixture(); await f.bindings.bind(f.input, context)
    const actor = { application: config.application, idType: 'open_id', userId: 'actor' }
    const input = { operationId: 'grant-input', bindingId: f.input.bindingId, expectedBindingRevision: 1, grantId: 'actor-grant', expectedRevision: null, actor, capabilities: ['input'] as ['input'], state: 'active' as const }
    const granted = await f.bindings.grant(input, context)
    expect(granted).toMatchObject({ state: 'applied', grant: { revision: 1, bindingId: f.input.bindingId, bindingRevision: 1, capabilities: ['input'] } })
    expect(f.bindings.findGrant({ connectionId: config.connectionId, externalConversationId: f.input.externalConversationId, actor })?.capabilities).toEqual(['input'])
    expect(f.bindings.findGrant({ connectionId: config.connectionId, externalConversationId: 'other-group', actor })).toBeNull()
    expect(f.bindings.findGrant({ connectionId: config.connectionId, externalConversationId: f.input.externalConversationId, actor: { ...actor, idType: 'union_id' } })).toBeNull()
    expect(f.bindings.publicationAuthority(f.input.bindingId, 1).authorized).toBe(true)
    expect(await f.bindings.grant({ ...input, operationId: 'wrong-issuer', grantId: 'wrong-grant', actor: { ...actor, application: { ...actor.application, appId: 'other-app' } } }, context)).toMatchObject({ state: 'refused', code: 'ROOM_GRANT_ACTOR_MISMATCH' })
    expect(() => parseRoomBindingParams('connection.grant', { ...input, capabilities: ['publish'] })).toThrow()
    await f.bindings.pause({ operationId: 'pause', bindingId: f.input.bindingId, expectedRevision: 1 }, context)
    expect(f.bindings.readGrant(input.grantId, 1)?.bindingRevision).toBe(1)
    expect((await f.bindings.inspect({ bindingId: f.input.bindingId })).grants).toEqual([expect.objectContaining({ grantId: input.grantId, revision: 2, bindingRevision: 2, capabilities: ['input'] })])
    const paused = { ...input, expectedRevision: 2, expectedBindingRevision: 2 }
    expect(await f.bindings.grant({ ...paused, operationId: 'paused-expand' }, context)).toMatchObject({ state: 'refused' })
    expect(await f.bindings.grant({ ...paused, state: 'revoked', capabilities: [], operationId: 'paused-revoke' }, context)).toMatchObject({
      state: 'applied', binding: { state: 'paused' }, grant: { state: 'revoked', revision: 3 }
    })
    expect((await f.bindings.inspect({ operationId: input.operationId })).operation).toEqual(granted)
  })
  it('releases only stale grant routing after explicit relink while retaining original grant identity and receipt', async () => {
    const f = await fixture(); await f.bindings.bind(f.input, context)
    const actor = { application: config.application, idType: 'open_id', userId: 'original-actor' }
    const grant = { operationId: 'grant-original', bindingId: f.input.bindingId, expectedBindingRevision: 1, grantId: 'original-grant', expectedRevision: null, actor, capabilities: ['input'] as ['input'], state: 'active' as const }
    const first = await f.bindings.grant(grant, context)
    await f.connections.configure({ operationId: 'configure-other', expectedRevision: null, connection: { ...config, connectionId: 'other-connection' } })
    await f.bindings.relink({ ...f.input, operationId: 'move-audience', expectedRevision: 1, connectionId: 'other-connection', externalConversationId: 'other-group' }, context)
    const scope = { connectionId: config.connectionId, externalConversationId: f.input.externalConversationId, actor }
    expect(f.bindings.findGrant(scope)).toBeNull()
    const secondInput = { ...f.input, operationId: 'new-binding', bindingId: 'new-binding' }
    expect(await f.bindings.bind(secondInput, context)).toMatchObject({ state: 'applied' })
    const second = await f.bindings.grant({ ...grant, operationId: 'new-grant', bindingId: secondInput.bindingId, grantId: 'new-grant' }, context)
    expect(second).toMatchObject({ state: 'applied', grant: { grantId: 'new-grant', bindingId: 'new-binding' } })
    expect(f.bindings.findGrant(scope)?.grantId).toBe('new-grant')
    expect(f.bindings.readGrant('original-grant')).toEqual(first.state === 'applied' ? first.grant : null)
    expect(f.bindings.readGrant('original-grant', 1)).toEqual(first.state === 'applied' ? first.grant : null)
    expect((await f.bindings.inspect({ operationId: grant.operationId })).operation).toEqual(first)
    expect((await f.bindings.inspect({ operationId: f.input.operationId })).binding?.revision).toBe(1)
    await f.unchanged()
  })
  it('carries unchanged member decisions through an exact same-scope relink', async () => {
    const f = await fixture(); await f.bindings.bind(f.input, context)
    const actor = { application: config.application, idType: 'open_id', userId: 'retained-member' }
    const input = { operationId: 'grant-retained', bindingId: f.input.bindingId, expectedBindingRevision: 1, grantId: 'retained-grant', expectedRevision: null, actor, capabilities: ['input'] as ['input'], state: 'active' as const }
    const original = await f.bindings.grant(input, context)
    const linked = await f.bindings.relink({ ...f.input, operationId: 'same-scope', expectedRevision: 1 }, context)
    expect(linked).toMatchObject({ state: 'applied', binding: { revision: 2 } })
    expect(f.bindings.findGrant({ connectionId: config.connectionId, externalConversationId: f.input.externalConversationId, actor })).toMatchObject({ grantId: input.grantId, revision: 1, bindingRevision: 1, state: 'active', capabilities: ['input'] })
    expect(f.bindings.readGrant(input.grantId, 1)).toEqual(original.state === 'applied' ? original.grant : null)
    expect(f.bindings.readOperation(input.operationId)).toEqual(original)
    await f.unchanged()
  })
  it.each([true, false])('continues grants across a Connection alias only for the same native application (%s)', async sameApplication => {
    const f = await fixture(); await f.bindings.bind(f.input, context)
    const actor = { application: config.application, idType: 'open_id', userId: 'original-member' }
    const input = { operationId: 'original-member', bindingId: f.input.bindingId, expectedBindingRevision: 1, grantId: 'original-member', expectedRevision: null, actor, capabilities: ['input', 'answer'] as ['input', 'answer'], state: 'active' as const }
    const original = await f.bindings.grant(input, context)
    const alias = { ...config, connectionId: 'alternate-connection', application: sameApplication ? config.application : { ...config.application, appId: 'different-application' } }
    await f.connections.configure({ operationId: 'configure-alias', expectedRevision: null, connection: alias })
    const linked = await f.bindings.relink({ ...f.input, connectionId: alias.connectionId, operationId: 'relink-alias', expectedRevision: 1 }, context)
    expect(linked).toMatchObject({ state: 'applied', binding: { revision: 2, connectionId: alias.connectionId } })
    const current = f.bindings.findGrant({ connectionId: alias.connectionId, externalConversationId: f.input.externalConversationId, actor })
    if (sameApplication) expect(current).toMatchObject({ grantId: input.grantId, revision: 2, bindingRevision: 2, connectionId: alias.connectionId, state: 'active', capabilities: input.capabilities })
    else expect(current).toBeNull()
    expect(f.bindings.findGrant({ connectionId: config.connectionId, externalConversationId: f.input.externalConversationId, actor })).toBeNull()
    expect(f.bindings.readGrant(input.grantId, 1)).toEqual(original.state === 'applied' ? original.grant : null)
    expect(f.bindings.readOperation(input.operationId)).toEqual(original)
    await f.unchanged()
  })
  it.each([
    { dimension: 'input', state: 'active' }, { dimension: 'same-scope', state: 'active' },
    { dimension: 'input', state: 'revoked' }, { dimension: 'same-scope', state: 'revoked' }
  ] as const)('carries exact $state member decisions across a continuous $dimension edit', async ({ dimension, state }) => {
    const f = await fixture(); await f.bindings.bind(f.input, context)
    const actor = { application: config.application, idType: 'open_id', userId: 'original-member' }
    const input = { operationId: 'original-grant', bindingId: f.input.bindingId, expectedBindingRevision: 1, grantId: 'original-grant', expectedRevision: null,
      actor, capabilities: ['input', 'answer', 'permission'] as ['input', 'answer', 'permission'], state }
    const first = await f.bindings.grant(input, context)
    expect(first.state).toBe('applied'); if (first.state !== 'applied') throw new Error('Original grant not applied')
    const scope = dimension === 'input' ? { ...f.input.scope, input: 'all-messages' as const } : f.input.scope
    const linked = await f.bindings.relink({ ...f.input, operationId: 'filter-change', expectedRevision: 1, scope }, context)
    expect(linked).toMatchObject({ state: 'applied', binding: { revision: 2, scope } })
    const current = f.bindings.findGrant({ connectionId: config.connectionId, externalConversationId: f.input.externalConversationId, actor })
    expect(current, 'same-subject filtering retains the exact original member decision').toEqual(first.grant)
    expect(f.bindings.readGrant(input.grantId, 2)).toBeNull()
    expect(f.bindings.effectiveGrant(f.input.bindingId, 2, actor)).toMatchObject({ state, source: { revision: 1 } })
    expect(f.bindings.readGrant(input.grantId, 1)).toEqual(first.grant)
    expect(f.bindings.readOperation(input.operationId)).toEqual(first)
    expect(f.bindings.publicationAuthority(f.input.bindingId, 1).authorized).toBe(true)
    expect(await f.bindings.grant({ ...input, operationId: 'old-binding', expectedRevision: 1 }, context))
      .toMatchObject({ state: 'refused', code: 'ROOM_BINDING_REVISION_CONFLICT' })
    expect(await f.bindings.grant({ ...input, operationId: 'explicit-revoke', state: 'revoked', capabilities: [],
      expectedBindingRevision: 2, expectedRevision: 1 }, context)).toMatchObject({ state: 'applied', grant: { state: 'revoked', revision: 2, bindingRevision: 2 } })
    const stale = await f.bindings.grant({ ...input, operationId: 'stale-grant-write', expectedBindingRevision: 2, expectedRevision: 1 }, context)
    expect(stale).toEqual({ operationId: 'stale-grant-write', action: 'grant', state: 'refused', code: 'ROOM_GRANT_REVISION_CONFLICT' })
    expect(await f.bindings.grant({ ...input, operationId: 'other-actor', expectedBindingRevision: 2, expectedRevision: 2, actor: { ...actor, userId: 'different-member' } }, context)).toMatchObject({ state: 'refused', code: 'ROOM_GRANT_ACTOR_MISMATCH' })
    await f.unchanged()
  })
  it.each(['input-target', 'runtime'] as const)('does not carry a member decision after an exact %s subject change', async dimension => {
    const f = await fixture(); let runtime = 'original-runtime'
    const bindings = new RoomBindingHost({ connections: f.connections, spatial: f.spatial, checkpoint: f.checkpoint, executionRuntimeId: () => runtime })
    await bindings.bind(f.input, context)
    const actor = { application: config.application, idType: 'open_id', userId: 'original-member' }
    const input = { operationId: 'original-grant', bindingId: f.input.bindingId, expectedBindingRevision: 1, grantId: 'original-grant', expectedRevision: null,
      actor, capabilities: ['input', 'permission'] as ['input', 'permission'], state: 'active' as const }
    const original = await bindings.grant(input, context)
    if (dimension === 'runtime') runtime = 'replacement-runtime'
    const linked = await bindings.relink({ ...f.input, operationId: 'subject-change', expectedRevision: 1,
      ...(dimension === 'input-target' ? { inputTarget: { kind: 'native-conversation' as const, source: f.input.expectedSource } } : {}) }, context)
    expect(linked).toMatchObject({ state: 'applied', binding: { revision: 2 } })
    expect(bindings.findGrant({ connectionId: config.connectionId, externalConversationId: f.input.externalConversationId, actor })).toBeNull()
    expect(bindings.readGrant(input.grantId)).toEqual(original.state === 'applied' ? original.grant : null)
    expect(bindings.readOperation(input.operationId)).toEqual(original)
    await f.unchanged()
  })
  it('keeps one exact grant head for concurrent first saves of the same actor', async () => {
    const f = await fixture(); await f.bindings.bind(f.input, context)
    const actor = { application: config.application, idType: 'open_id', userId: 'original-member' }
    const inputs = ['grant-a', 'grant-b'].map(grantId => ({ operationId: grantId, bindingId: f.input.bindingId, expectedBindingRevision: 1,
      grantId, expectedRevision: null, actor, capabilities: ['input'] as ['input'], state: 'active' as const }))
    const attempts = await Promise.all(inputs.map(input => f.bindings.grant(input, context)))
    const applied = attempts.filter(operation => operation.state === 'applied')
    expect(applied).toHaveLength(1)
    expect(attempts.filter(operation => operation.state === 'refused')).toEqual([expect.objectContaining({ code: 'ROOM_GRANT_ACTOR_CONFLICT' })])
    expect(f.bindings.findGrant({ connectionId: config.connectionId, externalConversationId: f.input.externalConversationId, actor })).toEqual(applied[0]!.grant)
    expect(f.connections.database.prepare('SELECT COUNT(*) AS n FROM room_grant_head').get()?.n).toBe(1)
    for (const [index, input] of inputs.entries()) {
      expect(f.bindings.readOperation(input.operationId)).toEqual(attempts[index])
      expect(await f.bindings.grant(input, context)).toEqual(attempts[index])
    }
    await f.unchanged()
  })
  it('refuses unsupported or changed sources only at the new sharing boundary, preserving configuration and Agent', async () => {
    const f = await fixture(false)
    expect(await f.bindings.bind(f.input, context)).toMatchObject({ state: 'refused', code: 'ROOM_BINDING_SOURCE_UNAVAILABLE' })
    expect(f.connections.readConfiguration(config.connectionId)?.config.enabled).toBe(true)
    expect(f.bindings.readCurrent(f.input.bindingId)).toBeNull(); await f.unchanged()
    const native = await fixture()
    expect(await native.bindings.bind({ ...native.input, expectedSource: { ...native.input.expectedSource, nativeSessionId: 'private-import' } }, context)).toMatchObject({ state: 'refused', code: 'ROOM_BINDING_SOURCE_CHANGED' })
    await native.unchanged()
  })
  it('rolls back the binding and cut when its original operation receipt cannot commit', async () => {
    const f = await fixture()
    f.connections.database.exec("CREATE TRIGGER reject_applied_receipt BEFORE UPDATE ON room_binding_operation WHEN json_extract(NEW.result_json,'$.state')='applied' BEGIN SELECT RAISE(ABORT,'private-storage-detail'); END")
    await expect(f.bindings.bind(f.input, context)).rejects.toMatchObject({ code: 'ROOM_BINDING_OPERATION_UNCONFIRMED' })
    expect(f.bindings.readCurrent(f.input.bindingId)).toBeNull(); expect(f.bindings.readExact(f.input.bindingId, 1)).toBeNull()
    const original = await f.bindings.inspect({ operationId: f.input.operationId })
    expect(original.operation?.state).toBe('preparing'); expect(JSON.stringify(original)).not.toContain('private-storage-detail')
    f.connections.database.exec('DROP TRIGGER reject_applied_receipt')
    expect(await f.bindings.bind(f.input, context)).toMatchObject({ state: 'applied', binding: { revision: 1 } })
    expect(f.connections.readConfiguration(config.connectionId)?.revision).toBe(1)
    await f.unchanged()
  })
  it('coalesces in-flight original intent while conflicting authority cannot reuse its operation', async () => {
    const f = await fixture(); let release!: () => void
    const checkpoint = vi.fn(async (ref: Parameters<typeof f.checkpoint>[0]) => { await new Promise<void>(resolve => { release = resolve }); return await f.checkpoint(ref) })
    const bindings = new RoomBindingHost({ connections: f.connections, spatial: f.spatial, checkpoint })
    const first = bindings.bind(f.input, context)
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    const duplicate = bindings.bind(f.input, context)
    await expect(bindings.bind(f.input, { actor: { kind: 'device', id: 'other-authority' } })).rejects.toMatchObject({ code: 'ROOM_BINDING_OPERATION_CONFLICT' })
    release(); expect(await duplicate).toEqual(await first); expect(checkpoint).toHaveBeenCalledTimes(1)
    expect(bindings.listActive({ executionHostId: 'local', agentSessionId: f.input.agentSessionId })).toHaveLength(1)
    await f.unchanged()
  })
  it('preserves a prepared original operation after authority observation fails and reconciles the same intent', async () => {
    const f = await fixture(); let n = 0
    await expect(f.bindings.bind(f.input, { actor: context.actor, assertCurrent: () => { if (++n === 2) throw new Error('private-path-or-credential') } })).rejects.toMatchObject({ code: 'ROOM_BINDING_OPERATION_UNCONFIRMED' })
    expect((await f.bindings.inspect({ operationId: f.input.operationId })).operation?.state).toBe('preparing')
    const restored = new RoomBindingHost({ connections: f.connections, spatial: f.spatial, checkpoint: f.checkpoint })
    const result = await restored.bind(f.input, context)
    expect(result).toMatchObject({ state: 'applied', binding: { revision: 1 } })
    expect(JSON.stringify(await restored.inspect({ operationId: f.input.operationId }))).not.toContain('private-path-or-credential')
    if (result.state !== 'applied') throw new Error('Binding not applied')
    expect(() => parseRoomBindingResult('connection.bind', { ...result, binding: { ...result.binding, agentSessionId: 'another-session' } }, f.input)).toThrow()
  })
})

it('preserves local inspection when application defaults are unavailable and reads them once', async () => {
  const f = await fixture(), bindingId = f.input.bindingId
  await f.bindings.bind(f.input, context)
  const actor = { application: config.application, idType: 'open_id', userId: 'actor' }
  await f.bindings.grant({ operationId: 'grant-local', bindingId, expectedBindingRevision: 1, grantId: 'local', expectedRevision: null, actor, capabilities: ['input'], state: 'active' }, context)
  const defaults = vi.spyOn(f.connections.applicationAccess, 'grants').mockImplementationOnce(() => { throw Error('unavailable defaults') })
  const inspect = async () => parseRoomBindingResult('connection.binding.inspect', await f.bindings.inspect({ bindingId }), { bindingId })
  expect(await inspect()).toMatchObject({ current: { bindingId }, grants: [{ grantId: 'local' }], accessIssue: 'application-unconfirmed',
    access: [{ actor, local: { kind: 'override' }, effective: { capabilities: ['input'], source: { kind: 'room' } } }] })
  expect(await inspect()).not.toHaveProperty('accessIssue')
  expect(defaults).toHaveBeenCalledTimes(2)
})
it('allows only a strict reduction of current local rights while paused', async () => {
  const f = await fixture(), bindingId = f.input.bindingId
  await f.bindings.bind(f.input, context)
  const actor = { application: config.application, idType: 'open_id', userId: 'actor' }
  const input = { bindingId, grantId: 'local', actor, state: 'active' as const }
  await f.bindings.grant({ ...input, operationId: 'both', expectedBindingRevision: 1, expectedRevision: null, capabilities: ['input', 'answer'] }, context)
  await f.bindings.pause({ operationId: 'pause', bindingId, expectedRevision: 1 }, context)
  const paused = { ...input, expectedRevision: 2, expectedBindingRevision: 2 }
  expect(await f.bindings.grant({ ...paused, operationId: 'swap', capabilities: ['permission'] }, context)).toMatchObject({ state: 'refused' })
  expect(await f.bindings.grant({ ...paused, operationId: 'reduce', capabilities: ['input'] }, context)).toMatchObject({ state: 'applied', binding: { state: 'paused' }, grant: { revision: 3, capabilities: ['input'] } })
  expect(await f.bindings.grant({ ...paused, operationId: 'expand', expectedRevision: 3, capabilities: ['input', 'answer'] }, context)).toMatchObject({ state: 'refused' })
})
