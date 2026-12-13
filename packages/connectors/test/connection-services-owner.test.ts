import { mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError } from '@agentmux/core'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { MoteChatHost } from '../src/mote-chat.js'
import { ConnectionSecrets } from '../src/connection-secrets.js'
import { createConnectionServices } from '../src/connection-services.js'
import type { PublicationConversationPort } from '../src/publication-host.js'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  try { for (const close of cleanup.splice(0).reverse()) await close() }
  finally { vi.useRealTimers(); vi.restoreAllMocks() }
})

it('keeps one receive/publication owner while independent management reads remain available', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'amux-channel-owner-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const noSource = vi.fn(async () => { throw Error('An empty binding owner cannot read a conversation') })
  const publication: PublicationConversationPort = { checkpoint: noSource, changes: noSource, inspect: noSource, observe: noSource, notification: noSource, message: noSource }
  const options = { directory, adapters: [], publication,
    bindings: { spatial: { read: async () => null }, checkpoint: noSource } }
  const first = await createConnectionServices(options); cleanup.push(() => first.close())
  const second = await createConnectionServices(options); cleanup.push(() => second.close())
  expect(first.database).not.toBeNull(); expect(second.database).toBeNull()
  await expect(second.connections.list()).rejects.toMatchObject({ code: 'CONNECTION_OWNER_BUSY' })
  expect(await first.connections.list()).toEqual({ connections: [] })
  const reader = await createConnectionServices({ directory, adapters: [] }); cleanup.push(() => reader.close())
  expect(await reader.connections.list()).toEqual({ connections: [] })
  expect(noSource).not.toHaveBeenCalled()
  await first.close()
  expect(await second.connections.list()).toEqual({ connections: [] })
  expect(second.database).not.toBeNull()
})

it('reacquires the same background database after its previous owner exits without a client read', async () => {
  vi.useFakeTimers()
  const directory = await mkdtemp(join(tmpdir(), 'amux-channel-recovery-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const noSource = vi.fn(async () => { throw Error('No source exists') })
  const options = { directory, adapters: [],
    publication: { checkpoint: noSource, changes: noSource, inspect: noSource, observe: noSource, notification: noSource, message: noSource },
    bindings: { spatial: { read: async () => null }, checkpoint: noSource } }
  const first = await createConnectionServices(options); cleanup.push(() => first.close())
  const second = await createConnectionServices(options); cleanup.push(() => second.close())
  expect(second.database).toBeNull()
  await first.close()
  await vi.advanceTimersByTimeAsync(5_000)
  await vi.waitFor(() => expect(second.database).not.toBeNull())
  expect(noSource).not.toHaveBeenCalled()
  await second.close()
  expect(vi.getTimerCount()).toBe(0)
})

it('forwards current administration authority through the real facade after a secure-backend wait', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'amux-channel-entry-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  let release!: () => void, reached = false, authorized = true
  const held = new Promise<void>(resolve => { release = resolve })
  // Delay only the original private storage observation; the facade must retain its current-authority callback.
  const available = ConnectionSecrets.prototype.assertAvailable
  vi.spyOn(ConnectionSecrets.prototype, 'assertAvailable').mockImplementationOnce(async function () { reached = true; await held; await available.call(this) })
  const owner = await createConnectionServices({ directory, adapters: [] }); cleanup.push(() => owner.close())
  const write = owner.secrets.store({ operationId: 'original-entry', secret: 'synthetic-value' }, () => {
    if (!authorized) throw new AgentMuxError('The original operator was revoked.', 'CONTROL_PERMISSION_DENIED')
  })
  const outcome = write.then(value => ({ value }), error => ({ error }))
  try { await vi.waitFor(() => expect(reached).toBe(true)); authorized = false }
  finally { release() }
  expect(await outcome).toMatchObject({ error: { code: 'CONTROL_PERMISSION_DENIED' } })
  expect(await owner.secrets.inspect('original-entry')).toBeNull()
})

it('retains the original connection directory during a publication table failure and retries the same database', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'amux-query-directory-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const database = new DatabaseSync(join(directory, 'connections.sqlite'))
  database.exec('CREATE TABLE connector_publication_operation (retained TEXT)')
  database.close()
  const noSource = vi.fn(async () => { throw Error('An empty binding owner cannot read a conversation') })
  const services = await createConnectionServices({ directory, adapters: [], ingress: { core: () => undefined }, publication: {
    checkpoint: noSource, changes: noSource, inspect: noSource, observe: noSource, notification: noSource, message: noSource
  }, bindings: { spatial: { read: async () => null }, checkpoint: noSource } })
  cleanup.push(() => services.close())
  expect(await services.connections.list()).toEqual({ connections: [] })
  expect((await services.connections.enrollment!.list({})).operations).toEqual([])
  const original = await services.openDatabase()
  const actor = { kind: 'user' as const, id: 'management' }
  const application = { domain: 'chat.example', appId: 'chat' }
  const connection = { connectionId: 'original', adapterId: 'sample', label: 'Bot', enabled: true, application, credentialRef: 'fixture' }
  const c = services.connections
  await c.configure({ operationId: 'save', expectedRevision: null, connection })
  const grant = { connectionId: 'original', expectedConnectionRevision: 1, grantId: 'member', actor: { application, idType: 'user', userId: 'person' }, capabilities: ['input' as const] }
  await c.applicationAccess!.configure({ ...grant, operationId: 'allow', expectedRevision: null, state: 'active' }, { actor })
  await c.applicationAccess!.configure({ ...grant, operationId: 'revoke', expectedRevision: 1, state: 'revoked' }, { actor })
  expect((await c.applicationAccess!.get({ connectionId: 'original' })).grants[0]?.state).toBe('revoked')
  await c.configure({ operationId: 'disable', expectedRevision: 1, connection: { ...connection, enabled: false } })
  expect((await c.inspect({ connectionId: 'original' })).connection?.config.enabled).toBe(false)
  await c.service!.configure({ operationId: 'stop', expectedRevision: 0, service: { enabled: false } })
  expect((await c.service!.get({})).enabled).toBe(false)
  expect(await c.api!.inspect({ operationId: 'missing' }, { actor })).toEqual({ operation: null })
  expect(await c.bindings!.list({})).toEqual({ bindings: [] })
  expect(await c.ingress!.list({ connectionId: 'original' })).toMatchObject({ ingresses: [] })
  const authorize = vi.fn()
  expect(await c.ingress!.inspect({ ingressId: 'original-read' }, { authorize })).toMatchObject({ ingress: null })
  expect(authorize).toHaveBeenCalledWith(null)
  expect(services.publication).toBeNull()
  original.prepare('INSERT INTO connection_configuration VALUES(?,?,?)').run('broken', '{}', 1)
  expect(await c.list()).toMatchObject({ connections: [{ config: { connectionId: 'original' } }], unconfirmed: 1 })
  await expect(c.inspect({ connectionId: 'broken' })).rejects.toThrow()
  original.prepare('DELETE FROM connection_configuration WHERE connection_id=?').run('broken')
  expect(original.prepare('SELECT * FROM connector_publication_operation').all()).toEqual([])
  await expect(services.connections.delivery!.inspect({ operationId: 'original-delivery' })).rejects.toMatchObject({ code: 'CONNECTION_STORAGE_UNAVAILABLE' })
  expect(await services.secrets.inspect('unchanged')).toBeNull()
  original.exec('ALTER TABLE connector_publication_operation RENAME TO retained_original_table')
  expect(await services.connections.delivery!.inspect({ operationId: 'original-delivery' })).toEqual({ delivery: null })
  await expect(services.connections.delivery!.list({ connectionId: 'original', bindingId: 'absent', bindingRevision: 1 })).rejects.toMatchObject({ code: 'PUBLICATION_SOURCE_CONFLICT' })
  expect(await services.openDatabase()).toBe(original)
  expect(noSource).not.toHaveBeenCalled()
})

it('reads original delivery receipts without a healthy ingress runtime', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'amux-receipt-reader-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const database = new DatabaseSync(join(directory, 'connections.sqlite'))
  database.exec('CREATE TABLE connection_ingress_message (retained TEXT)')
  database.close()
  const unused = vi.fn(async () => { throw Error('receipt reads should not start live traffic') })
  const services = await createConnectionServices({ directory, adapters: [], ingress: { core: () => undefined },
    publication: { checkpoint: unused, changes: unused, inspect: unused, observe: unused, notification: unused, message: unused },
    bindings: { spatial: { read: async () => null }, checkpoint: unused } })
  cleanup.push(() => services.close())
  expect(services.publication).toBeNull()
  expect(await services.connections.delivery!.inspect({ operationId: 'receipt' })).toEqual({ delivery: null })
  await expect(services.connections.delivery!.list({ connectionId: 'original', bindingId: 'absent', bindingRevision: 1 })).rejects.toMatchObject({ code: 'PUBLICATION_SOURCE_CONFLICT' })
  expect(services.ingress).toBeNull()
  expect(unused).not.toHaveBeenCalled()
})

async function originalRoom(fault: 'ingress' | 'provisioning' | 'mote' | 'alias' | 'sibling' | 'retirement') {
  const { roomBindingFixture, config, context } = await import('./fixtures/room-binding.js')
  const f = await roomBindingFixture(true)
  cleanup.push(f.close)
  const db = f.connections.database
  const { bindingId, agentSessionId } = f.input
  expect((await f.bindings.bind(f.input, context)).state).toBe('applied')
  const actor = { application: config.application, idType: 'user', userId: 'alice' }
  const grant = { operationId: 'allow', bindingId, expectedBindingRevision: 1, grantId: 'local', expectedRevision: null,
    actor, state: 'active' as const, capabilities: ['input' as const, 'permission' as const] }
  expect((await f.bindings.grant(grant, context)).state).toBe('applied')
  if (fault === 'ingress') db.exec('CREATE TABLE connection_ingress_message (retained TEXT)')
  if (fault === 'mote') db.exec('CREATE TABLE mote_chat_generation (retained TEXT)')
  if (fault === 'provisioning') db.exec('CREATE TABLE room_provisioning_operation (retained TEXT)')
  if (fault === 'alias' || fault === 'sibling') {
    await f.connections.configure({ operationId: 'alias', expectedRevision: null, connection: { ...config, connectionId: 'alias' } })
    expect((await f.bindings.bind({ ...f.input, operationId: 'other-bind', bindingId: 'other', connectionId: 'alias',
      externalConversationId: 'other-group' }, context)).state).toBe('applied')
    if (fault === 'sibling') db.prepare('UPDATE room_binding_revision SET snapshot_json=? WHERE binding_id=?').run('{}', 'other')
  }
  const unexpected = vi.fn(async () => { throw Error('No native request or Agent action expected') })
  const chat = { agents: { prepare: unexpected, create: unexpected, inspect: unexpected,
    prepareInput: unexpected, activity: unexpected }, assertTarget: unexpected }
  const services = await createConnectionServices({ directory: f.root, bindings: { spatial: f.spatial, checkpoint: f.checkpoint },
    adapters: [{ adapterId: config.adapterId, test: unexpected, api: { description: { documentationUrl: 'https://chat.example/api',
      requestFormats: ['json'], responseFormats: ['json'] }, validate: unexpected, request: unexpected } }],
    ingress: { core: () => undefined }, publication: { checkpoint: unexpected, changes: unexpected, inspect: unexpected,
      observe: unexpected, notification: unexpected, message: unexpected },
    ...(fault === 'mote' ? { moteChat: chat } : {}) })
  cleanup.push(() => services.close())
  const c = services.connections
  const identities = () => c.api!.identities({ agentSessionId }, { actor: { kind: 'agent', id: agentSessionId }, session: { hostId: 'local', agentSessionId } })
  return { c, services, context, grant, config, db, bindingId, identities, unexpected,
    mote: () => new MoteChatHost({ connections: f.connections, ...chat }) }
}

it('preserves ordinary public speech even when it contains an exact quiet frame and chat storage is unavailable', async () => {
  const { mote, bindingId, unexpected } = await originalRoom('mote')
  const chat = mote()
  const marker = renderAmuxProtocol('channel-input', 'mote-group-quiet', { ingress: 'original123' })
  expect(chat.quietGroupResponse(bindingId, marker)).toBeUndefined()
  expect(() => chat.store).toThrow(expect.objectContaining({ code: 'MOTE_CHAT_STORAGE_UNCONFIRMED' }))
  expect(unexpected).not.toHaveBeenCalled()
})

it.each(['ingress', 'provisioning', 'mote'] as const)('retains original revocation, pause and detach when %s storage cannot initialize', async fault => {
  const { c, context, grant, bindingId, identities, unexpected } = await originalRoom(fault)
  expect((await identities()).identities).toHaveLength(1)
  const room = c.bindings!
  expect((await room.inspect({ bindingId })).current?.state).toBe('active')
  const revoke = await room.grant({ ...grant, operationId: 'revoke', expectedRevision: 1, state: 'revoked', capabilities: [] }, context)
  expect(revoke).toMatchObject({ state: 'applied', grant: { state: 'revoked' } })
  expect((await room.inspect({ operationId: 'revoke' })).operation).toEqual(revoke)
  expect(await room.pause({ operationId: 'pause', bindingId, expectedRevision: 1 }, context)).toMatchObject({ state: 'applied', binding: { state: 'paused' } })
  // Pausing synchronization preserves on-demand use, but never the previous revision.
  expect((await identities()).identities).toMatchObject([{ bindingId, bindingRevision: 2 }])
  expect(await room.detach({ operationId: 'detach', bindingId, expectedRevision: 2 }, context)).toMatchObject({ state: 'applied' })
  expect((await room.inspect({ bindingId })).current?.state).toBe('detached')
  expect((await identities()).identities).toHaveLength(0)
  expect(unexpected).not.toHaveBeenCalled()
})

it('keeps an independent publication and marks the incomplete binding page when a sibling cannot be read', async () => {
  const { c, bindingId, config, identities } = await originalRoom('sibling')
  expect(await c.bindings!.list({})).toMatchObject({ bindings: [{ bindingId }], bindingsUnconfirmed: true })
  expect(await identities()).toMatchObject({ identities: [{ bindingId }], bindingsUnconfirmed: true })
  const delivery = await c.delivery!.list({ connectionId: config.connectionId, bindingId, bindingRevision: 1 })
  expect(delivery.observation).toEqual({ state: 'unavailable', reason: 'adapter-unavailable' })
})

it('does not turn a committed application revoke into failure when a sibling alias fails during refresh', async () => {
  const { c, db, grant, context, config } = await originalRoom('alias')
  const access = c.applicationAccess!
  const app = { connectionId: config.connectionId, expectedConnectionRevision: 1, actor: grant.actor, state: 'active' as const,
    capabilities: grant.capabilities, operationId: 'app-allow', grantId: 'app-member', expectedRevision: null }
  expect((await access.configure(app, context)).state).toBe('applied')
  db.prepare('UPDATE connection_configuration SET config_json=? WHERE connection_id=?').run('{}', 'alias')
  const revoke = { ...app, operationId: 'app-stop', expectedRevision: 1, state: 'revoked' as const, capabilities: [] }
  const saved = await access.configure(revoke, context)
  expect(saved).toMatchObject({ state: 'applied', grant: { state: 'revoked' } })
  expect((await access.inspect({ operationId: revoke.operationId })).operation).toEqual(saved)
  expect(await access.configure(revoke, context)).toEqual(saved)
  expect((await access.get({ connectionId: config.connectionId, actor: grant.actor })).grants[0]?.state).toBe('revoked')
})

it('rolls back the pause if required retirement fails, then completes the same retained operation', async () => {
  const { services, c, context, bindingId } = await originalRoom('retirement')
  const failure = vi.spyOn(services.publication!.store, 'retireBindingPending').mockImplementationOnce(() => { throw Error('retirement unavailable') })
  const input = { operationId: 'pause-original', bindingId, expectedRevision: 1 }
  const room = c.bindings!
  await expect(room.pause(input, context)).rejects.toMatchObject({ code: 'ROOM_BINDING_OPERATION_UNCONFIRMED' })
  expect((await room.inspect({ bindingId })).current?.state).toBe('active')
  expect((await room.inspect({ operationId: input.operationId })).operation?.state).toBe('preparing')
  expect(await room.pause(input, context)).toMatchObject({ state: 'applied', binding: { revision: 2, state: 'paused' } })
  expect(failure).toHaveBeenCalledTimes(2)
})
