import { mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError } from '@agentmux/core'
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
