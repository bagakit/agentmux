import { objectCliEnvironment, runCompiledObjectCli } from '../../core/test/helpers/object-cli-rpc.js'
import type { ChannelMetadataSubject } from '@agentmux/core/connections'
import { afterEach, expect, it, vi } from 'vitest'
import { channelMetadataFixture, actor, actorSubject, groupSubject } from './fixtures/channel-metadata.js'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks() })
const fixture = () => channelMetadataFixture(cleanup)

it('default Desktop native SDK intake reaches the same typed metadata owner through public SDK and compiled CLI, with durable isolation and exact clear', async () => {
  const f = await fixture()
  const before = await f.get(); expect(before.entry).toMatchObject({ cacheRevision: null, observation: { state: 'unknown', reason: 'not-observed' } })
  expect(f.requests()).toHaveLength(0)
  await f.submit('first')
  await vi.waitFor(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  await vi.waitFor(async () => expect((await f.get()).entry.observation).toMatchObject({ state: 'observed', profile: { name: 'Original native person', avatarUrl: 'https://cdn.example/person.png' } }))
  await vi.waitFor(async () => expect((await f.get(groupSubject)).entry.observation).toMatchObject({ state: 'observed', profile: { name: 'Original native group' } }))
  expect(f.changes).toContainEqual({ connectionId: f.config.connectionId, application: f.config.application, subject: groupSubject })
  const cached = await f.get(), count = f.requests().length
  const cause = { kind: 'incoming-message', externalConversationId: 'original-room', at: cached.entry.observation.checkedAt }
  const traceInput = { connectionId: f.config.connectionId, subject: actorSubject, includeSource: true } as const
  expect(cached).not.toHaveProperty('source')
  expect(await f.cli(['get', '--input', '-'], traceInput)).toEqual({ ...cached, source: { first: cause, latest: cause, name: cause, avatar: cause } })
  expect(await f.cli(['get', '--input', '-'], { connectionId: f.config.connectionId, subject: actorSubject })).toEqual(cached)
  expect(await f.cli(['ls', '--connection', f.config.connectionId, '--kind', 'actor', '--limit', '1'])).toMatchObject({ entries: [cached.entry], next: null })
  expect(f.requests()).toHaveLength(count)
  expect((await f.get({ kind: 'actor', actor: { ...actor, idType: 'user_id' } })).entry.observation.profile).toBeNull()
  await expect(f.get({ kind: 'actor', actor: { ...actor, application: { ...actor.application, appId: 'another-app' } } })).rejects.toMatchObject({ code: 'INVALID_CHANNEL_METADATA' })
  const otherConfig = { ...f.config, connectionId: 'isolated-app', application: { ...f.config.application, appId: 'another-app' }, enabled: false }
  await f.sdk.call('connection.configure', { operationId: 'metadata-other', expectedRevision: null, connection: otherConfig })
  const other = await f.sdk.call('connection.metadata.get', { connectionId: otherConfig.connectionId, subject: { kind: 'actor', actor: { ...actor, application: otherConfig.application } } })
  expect(other.entry.observation.profile).toBeNull()
  const otherGroup = await f.sdk.call('connection.metadata.get', { connectionId: otherConfig.connectionId, subject: groupSubject })
  expect(otherGroup.entry.observation).toMatchObject({ state: 'unknown', profile: null, reason: 'not-observed' })
  const retained = new Uint8Array([0, 255, 128, 1])
  // An unrelated native effect remains private to the original Channel namespace.
  f.services.database!.prepare('INSERT INTO channel_storage VALUES (?,?,?,?,?,?,?)').run(f.config.adapterId, f.config.application.domain, f.config.application.appId, 'retained-operation:unknown', 'retained-revision', 'bytes', retained)
  const secondSubject: ChannelMetadataSubject = { kind: 'actor', actor: { ...actor, userId: 'second-human' } }
  // A second exact metadata subject creates a real bounded second page through native refresh.
  await f.sdk.call('connection.metadata.refresh', { connectionId: f.config.connectionId, expectedConnectionRevision: 1, subject: secondSubject })
  const firstPage = await f.sdk.call('connection.metadata.ls', { connectionId: f.config.connectionId, kind: 'actor', limit: 1 })
  expect(firstPage.entries).toHaveLength(1); expect(firstPage.next).toEqual(expect.any(String))
  const secondPage = await f.sdk.call('connection.metadata.ls', { connectionId: f.config.connectionId, kind: 'actor', limit: 1, cursor: firstPage.next! })
  expect(secondPage.entries).toHaveLength(1); expect(secondPage.next).toBeNull()
  expect(firstPage.entries[0]!.subject).not.toEqual(secondPage.entries[0]!.subject)
  expect(JSON.stringify([firstPage, secondPage])).not.toMatch(/private-field|private-fixture|retained-operation|tenant_access_token/)
  const disabled = { ...f.config, enabled: false }
  await f.sdk.call('connection.configure', { operationId: 'metadata-disable', expectedRevision: 1, connection: disabled })
  expect((await f.get()).entry).toEqual(cached.entry)
  await f.sdk.dispose(); await f.server.stop(); f.services.close()
  const reopened = await f.open()
  const restored = await reopened.cli(['get', '--input', '-'], { connectionId: f.config.connectionId, subject: actorSubject })
  expect(restored.entry).toEqual(cached.entry); expect(restored.connectionRevision).toBe(2)
  await expect(reopened.sdk.call('connection.metadata.clear', { connectionId: f.config.connectionId, expectedConnectionRevision: 1, subject: actorSubject, expectedCacheRevision: cached.entry.cacheRevision })).rejects.toMatchObject({ code: 'CONNECTION_REVISION_CONFLICT' })
  await expect(reopened.sdk.call('connection.metadata.clear', { connectionId: f.config.connectionId, expectedConnectionRevision: 2, subject: actorSubject, expectedCacheRevision: 'wrong-revision' })).rejects.toMatchObject({ code: 'CHANNEL_STORAGE_CONFLICT' })
  const cleared = await reopened.cli(['clear', '--input', '-'], { connectionId: f.config.connectionId, expectedConnectionRevision: 2, subject: actorSubject, expectedCacheRevision: cached.entry.cacheRevision })
  expect(cleared).toMatchObject({ cleared: true, entry: { cacheRevision: null, observation: { state: 'unknown', profile: null } } })
  const remaining = await reopened.sdk.call('connection.metadata.ls', { connectionId: f.config.connectionId, kind: 'actor' })
  expect(remaining.entries).toHaveLength(1); expect(remaining.entries[0]!.subject).toEqual(secondSubject)
  expect(new Uint8Array(reopened.services.database!.prepare('SELECT value FROM channel_storage WHERE storage_key=?').get('retained-operation:unknown')!.value as Uint8Array)).toEqual(retained)
  expect(f.inner.kernel.stop).not.toHaveBeenCalled(); expect(f.inner.kernel.attach).not.toHaveBeenCalled()
}, 20_000)

it('native group rename refreshes only its original display cache and notifies; failed observations retain the group, authority and healthy input', async () => {
  const f = await fixture(); await f.submit('before-rename')
  await vi.waitFor(async () => expect((await f.get(groupSubject)).entry.observation.profile?.name).toBe('Original native group'))
  const binding = await f.sdk.call('connection.binding.inspect', { bindingId: f.input.bindingId }), graph = await f.spatial.read()
  const before = await f.get(groupSubject), requests = f.requests().length, changes = f.changes.length
  f.source('Renamed person', 'Renamed native group')
  const event = { schema: '2.0', header: { app_id: f.config.application.appId, event_type: 'im.chat.updated_v1', event_id: 'native-rename' }, event: { chat_id: 'original-room', after_change: { name: 'Renamed native group' } } }
  await f.transport.receive(event)
  expect(f.transport.ack().at(-1)).toEqual({ code: 200 })
  await vi.waitFor(async () => expect((await f.get(groupSubject)).entry.observation.profile?.name).toBe('Renamed native group'))
  expect(f.requests().slice(requests)).toHaveLength(1); expect(f.requests().at(-1)![0].url).toContain('/im/v1/chats/original-room')
  expect(f.changes.slice(changes)).toEqual([{ connectionId: f.config.connectionId, application: f.config.application, subject: groupSubject }])
  expect(await f.sdk.call('connection.binding.inspect', { bindingId: f.input.bindingId })).toEqual(binding)
  expect(await f.spatial.read()).toEqual(graph)
  expect((await f.get(groupSubject)).entry.cacheRevision).not.toBe(before.entry.cacheRevision)
  f.source('Ignored failed person', 'Ignored failed group', true)
  const failed = await f.cli(['refresh', '--input', '-'], { connectionId: f.config.connectionId, expectedConnectionRevision: 1, subject: groupSubject })
  expect(failed.entry.observation).toMatchObject({ state: 'unavailable', freshness: 'stale', reason: 'source-unconfirmed', profile: { name: 'Renamed native group' } })
  const failedActor = await f.sdk.call('connection.metadata.refresh', { connectionId: f.config.connectionId, expectedConnectionRevision: 1, subject: actorSubject })
  expect(failedActor.entry.observation).toMatchObject({ state: 'unavailable', freshness: 'stale', profile: { name: 'Original native person' } })
  await f.submit('during-failure')
  await vi.waitFor(() => expect(f.inner.kernel.input).toHaveBeenCalledTimes(2))
  expect(await f.sdk.call('connection.binding.inspect', { bindingId: f.input.bindingId })).toEqual(binding)
  expect(JSON.stringify([failed, failedActor])).not.toMatch(/Private|Ignored failed/)
  f.source('Recovered person', 'Recovered group')
  const recovered = await f.cli(['refresh', '--input', '-'], { connectionId: f.config.connectionId, expectedConnectionRevision: 1, subject: groupSubject })
  expect(recovered.entry.observation).toMatchObject({ state: 'observed', freshness: 'current', profile: { name: 'Recovered group' } })
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
}, 20_000)

it('compiled command and module discovery describe local reads, exact refresh/clear and preserved healthy input', async () => {
  const f = await fixture(), outputs: string[] = []
  for (const args of [['--help'], ['--help', '--full', 'connection', 'metadata'], ['--help', '--full', 'connection', 'metadata', 'clear'], ['connection', '--skill']]) {
    const result = await runCompiledObjectCli(args, objectCliEnvironment(f.root))
    expect(result.code, result.stderr).toBe(0); outputs.push(result.stdout)
  }
  expect(outputs[0]).toContain('connection')
  expect(outputs[1]).toContain('connection metadata get --input FILE|-')
  expect(outputs[1]).toContain('no network request')
  expect(outputs[2]).toContain('expectedConnectionRevision')
  expect(outputs[2]).toContain('expectedCacheRevision')
  expect(outputs[2]).toContain('unknown-effect resources')
  expect(outputs[3]).toContain('No cache result authorizes input, answers, permissions or sharing')
  expect(outputs[3]).toContain('query failure does not stop authenticated intake')
  expect(f.requests()).toHaveLength(0)
})

it('scopes native failures to the requested person and preserves the last confirmed profile through public reads', async () => {
  const f = await fixture(), request = f.transport.request.getMockImplementation()!
  const input = { connectionId: f.config.connectionId, expectedConnectionRevision: 1, subject: actorSubject }
  const confirmed = await f.sdk.call('connection.metadata.refresh', input)
  const denied = { code: 41050, msg: 'private-platform-message' }
  const reject = (status: number) => { throw Object.assign(Error('private-response'), { response: { status, data: denied } }) }
  for (const [response, reason] of [
    [() => reject(400), 'access-denied'], [() => denied, 'access-denied'],
    [() => reject(429), 'rate-limited'], [() => reject(500), 'source-unconfirmed'],
    [() => { throw Object.assign(Error('private-response'), { code: 'ETIMEDOUT' }) }, 'timed-out'],
    [() => ({ code: 0, data: { user: { open_id: 'other', name: 'Foreign person' } } }), 'identity-mismatch'],
    [() => ({ code: 0, data: { user: { open_id: actor.userId } } }), 'not-visible']
  ] as const) {
    f.transport.request.mockImplementation(async options => options.url?.includes('/contact/v3/users/') ? response() : request(options))
    const refreshed = await f.sdk.call('connection.metadata.refresh', input)
    expect(refreshed.entry.observation).toMatchObject({ state: 'unavailable', reason, freshness: 'stale', profile: confirmed.entry.observation.profile })
    expect((await f.get()).entry).toEqual(refreshed.entry)
    expect(JSON.stringify(refreshed)).not.toMatch(/private-|Foreign person/)
  }
}, 20_000)

it('shares one native read across acknowledged input and Settings, defers repeated denial and lets a manual check recover', async () => {
  const f = await fixture(), request = f.transport.request.getMockImplementation()!
  const input = { connectionId: f.config.connectionId, expectedConnectionRevision: 1, subject: actorSubject }
  const gate = Promise.withResolvers<void>()
  const contacts = () => f.requests().filter(([q]) => q.url?.includes('/contact/v3/users/')).length
  f.transport.request.mockImplementation(async options => {
    if (!options.url?.includes('/contact/v3/users/')) return request(options)
    await gate.promise
    throw Object.assign(Error('private'), { response: { status: 400, data: { code: 41050 } } })
  })
  await f.submit('denied')
  await vi.waitFor(() => expect(contacts()).toBe(1))
  const readers = f.services.connections.metadata!
  const cancel = new AbortController()
  const cancelled = readers.refresh(input, { actor: { kind: 'user', id: 'fixture' }, signal: cancel.signal })
  const joined = readers.refresh(input)
  await f.submit('overlap')
  cancel.abort()
  try { await expect(cancelled).rejects.toThrow() } finally { gate.resolve() }
  const result = await joined
  expect(result.entry.observation).toMatchObject({ state: 'unavailable', reason: 'access-denied', profile: null })
  expect(contacts()).toBe(1)
  expect(f.changes.filter(change => change.subject.kind === 'actor')).toHaveLength(1)
  await f.submit('during-cooldown')
  expect(f.transport.ack()).toEqual([{ code: 200 }, { code: 200 }, { code: 200 }])
  await vi.waitFor(() => expect(f.inner.kernel.input).toHaveBeenCalled())
  expect((await f.cli(['get', '--input', '-'], { connectionId: f.config.connectionId, subject: actorSubject })).entry).toEqual(result.entry)
  expect(contacts()).toBe(1)
  f.transport.request.mockImplementation(request)
  const recovered = await f.sdk.call('connection.metadata.refresh', input)
  expect(recovered.entry.observation).toMatchObject({ state: 'observed', profile: { name: 'Original native person' } })
  expect(contacts()).toBe(2)
}, 20_000)

it('rejects the old revision and fences its native write when the same bot is reconfigured mid-lookup', async () => {
  const f = await fixture(), request = f.transport.request.getMockImplementation()!
  const gate = Promise.withResolvers<void>(), started = Promise.withResolvers<void>()
  const connectionId = f.config.connectionId
  f.transport.request.mockImplementation(async options => {
    if (!options.url?.includes('/contact/v3/users/')) return request(options)
    started.resolve()
    await gate.promise
    return { code: 0, data: { user: { open_id: actor.userId, name: 'Obsolete response' } } }
  })
  const old = f.services.connections.metadata!.refresh({ connectionId, expectedConnectionRevision: 1, subject: actorSubject })
  await started.promise
  try {
    await f.sdk.call('connection.configure', { operationId: 'rename-pending', expectedRevision: 1, connection: { ...f.config, label: 'Changed' } })
  } finally { gate.resolve() }
  await expect(old).rejects.toMatchObject({ code: 'CONNECTION_REVISION_CONFLICT' })
  expect((await f.get()).entry.cacheRevision).toBeNull()
  f.transport.request.mockImplementation(request)
  const fresh = await f.sdk.call('connection.metadata.refresh', { connectionId, expectedConnectionRevision: 2, subject: actorSubject })
  expect(fresh.entry.observation.profile?.name).toBe('Original native person')
}, 20_000)
