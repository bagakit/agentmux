import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { AgentMuxControlServer, connectAgentMuxRpc, formatAmuxObjectLink, parseAmuxObjectLink } from '@agentmux/core'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { objectCliEnvironment } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { runSourceObjectCli } from '../../../packages/core/test/helpers/source-object-cli.js'
import { fixture, person, source } from './helpers/context-heartbeat.js'

const missing = { code: 'CONTROL_UNAVAILABLE' }
const id = 'external-message-id'
const configure = { source, enabled: true, retention: 'full' as const }

it('stores chat and message addresses in one archive, never in a link recipient or a subscription alone', async () => {
  const sample = fixture(), other = fixture()
  const owner = sample.host.owner
  await sample.grant()
  await expect(owner.call('context.link', { source }, person)).rejects.toMatchObject(missing)
  await owner.call('context.source', configure, person)
  const chat = await owner.call('context.link', { source }, person)
  sample.batch(id)
  await owner.call('context.collect', { source }, person)
  const message = { sequence: 1, id }
  const item = await owner.call('context.link', { source, message }, person)
  expect(chat.url).toMatch(/^amux:\/\/context\/human\/chat\/[A-Za-z0-9]{12}$/)
  expect(item.url.startsWith(chat.url + '/message/')).toBe(true)
  expect(item.url.slice(chat.url.length)).toMatch(/^\/message\/[A-Za-z0-9]{12}$/)
  expect(await owner.call('context.link', { source, message }, person)).toEqual(item)
  expect(await owner.call('context.resolve-link', item, person)).toEqual({ source, message })
  await expect(other.host.owner.call('context.resolve-link', item, person)).rejects.toMatchObject(missing)
  expect(existsSync(other.path)).toBe(false)
  await other.host.owner.call('context.source', configure, person)
  await expect(other.host.owner.call('context.resolve-link', chat, person)).rejects.toMatchObject(missing)
  const check = new DatabaseSync(other.path, { readOnly: true })
  try { expect(check.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'personal_%_links'").all()).toEqual([]) }
  finally { check.close() }
  expect(await other.host.owner.call('context.link', { source }, person)).not.toEqual(chat)
  sample.reopen()
  expect(await sample.host.owner.call('context.resolve-link', item, person)).toEqual({ source, message })
  expect(await sample.host.owner.call('context.link', { source }, person)).toEqual(chat)
  expect(await sample.host.owner.call('context.resolve-link', chat, person)).toEqual({ source })
  expect(sample.collect).toHaveBeenCalledTimes(1)
  expect(sample.send).not.toHaveBeenCalled()
  expect(other.collect).not.toHaveBeenCalled()
})

it('pins the original across edits and rejects outdated, crossed or withdrawn messages', async () => {
  const sample = fixture()
  const owner = sample.host.owner
  const second = { ...source, channelId: 'second' }
  for (const saved of [source, second]) {
    await owner.call('context.source', { ...configure, source: saved }, person)
    sample.batch(id)
    await owner.call('context.collect', { source: saved }, person)
  }
  const original = await owner.call('context.link', { source, message: { id, sequence: 1 } }, person)
  const another = await owner.call('context.link', { source: second, message: { id, sequence: 2 } }, person)
  const a = parseAmuxObjectLink(original.url), b = parseAmuxObjectLink(another.url)
  if (a.kind !== 'human-chat' || b.kind !== 'human-chat' || !a.messageId) throw Error('Expected saved message links')
  expect(b.chatId).not.toEqual(a.chatId)
  expect(b.messageId).not.toEqual(a.messageId)
  const mixed = { url: formatAmuxObjectLink({ ...b, messageId: a.messageId }) }
  await expect(owner.call('context.resolve-link', mixed, person)).rejects.toMatchObject(missing)
  for (const message of [{ id, sequence: 2 }, { id: 'other', sequence: 1 }]) {
    await expect(owner.call('context.link', { source, message }, person)).rejects.toMatchObject(missing)
  }
  const event = { id, at: 1, kind: 'text' as const, senderId: 'sender', updatedAt: 2, edited: true as const, text: 'changed' }
  sample.collect.mockResolvedValueOnce({ cursor: 'updated', more: false, events: [event] })
  await owner.call('context.collect', {source}, person)
  const latest = { source, message: { id, sequence: 3 } }
  expect(await owner.call('context.resolve-link', original, person)).toEqual(latest)
  expect(await owner.call('context.link', latest, person)).toEqual(original)
  await expect(owner.call('context.link', { source, message: { id, sequence: 1 } }, person)).rejects.toMatchObject(missing)
  sample.collect.mockResolvedValueOnce({ cursor: 'removed', more: false, events: [{...event, deleted: true, text: ''}] })
  await owner.call('context.collect', {source}, person)
  await expect(owner.call('context.resolve-link', original, person)).rejects.toMatchObject(missing)
  await expect(owner.call('context.link', { source, message: { id, sequence: 4 } }, person)).rejects.toMatchObject(missing)
  expect(await owner.call('context.resolve-link', another, person)).toEqual({source: second, message: { id, sequence: 2 }})
})

it('rolls back over-quota allocation and keeps old links readable without creating tables', async () => {
  const sample = fixture()
  await sample.host.owner.call('context.source', configure, person)
  const chat = await sample.host.owner.call('context.link', { source }, person)
  sample.batch(id)
  await sample.host.owner.call('context.collect', { source }, person)
  sample.reopen(1)
  const input = { source, message: { id, sequence: 1 } }
  await expect(sample.host.owner.call('context.link', input, person)).rejects.toMatchObject({code: 'CONTEXT_STORAGE_QUOTA_EXCEEDED'})
  expect(await sample.host.owner.call('context.link', { source }, person)).toEqual(chat)
  const reader = new DatabaseSync(sample.path, { readOnly: true })
  try { expect(reader.prepare("SELECT name FROM sqlite_schema WHERE name='personal_message_links'").get()).toBeUndefined() }
  finally { reader.close() }
  sample.reopen()
  const link = await sample.host.owner.call('context.link', input, person)
  sample.reopen(1)
  expect(await sample.host.owner.call('context.resolve-link', link, person)).toEqual(input)
  const identity = sample.path + '.sqlite-identity'
  const original = readFileSync(identity)
  sample.reopen()
  writeFileSync(identity, 'other-archive')
  try { await expect(sample.host.owner.call('context.resolve-link', link, person)).rejects.toMatchObject(missing) }
  finally { writeFileSync(identity, original) }
  expect(await sample.host.owner.call('context.resolve-link', link, person)).toEqual(input)
})

it('round-trips through the real CLI and Unix owner while excluding an authenticated Agent', async () => {
  const registry = await rpcOwnerFixture(['private'])
  const sample = fixture()
  const server = new AgentMuxControlServer({ socketPath: join(registry.root, 'links.sock'), coreClients: registry.coreClients, userContext: sample.host.owner })
  try {
    await sample.host.owner.call('context.source', configure, person)
    await sample.grant()
    sample.batch(id)
    await sample.sync()
    await server.start()
    const env = objectCliEnvironment(registry.root, { HOME: registry.root, TMPDIR: registry.root, NODE_OPTIONS: '--experimental-transform-types --no-warnings' })
    const loader = new URL('../../../packages/core/test/fixtures/agent-takeover-source-loader.mjs', import.meta.url)
    async function cli(action: string, input: unknown) {
      const reply = await runSourceObjectCli(['--endpoint', 'unix:' + server.path, 'context', action, '--input', '-'], env, JSON.stringify(input), 30_000, loader)
      expect(reply.code, reply.stderr + reply.stdout).toBe(0)
      const envelope = JSON.parse(reply.stdout)
      expect(envelope).toMatchObject({ ok: true, operation: 'context.' + action })
      return envelope.result
    }
    const address = { source, message: { id, sequence: 1 } }
    const link = await cli('link', address)
    expect(Object.keys(link)).toEqual(['url'])
    expect(await cli('resolve-link', link)).toEqual(address)
    const agent = await connectAgentMuxRpc({endpoint: { transport:'unix', path:server.path }, credentials:registry.credentials})
    try {
      const denied = {code:'CONTROL_PERMISSION_DENIED'}
      await expect(agent.call('context.link', address)).rejects.toMatchObject(denied)
      await expect(agent.call('context.resolve-link', link)).rejects.toMatchObject(denied)
    } finally { agent.dispose() }
    expect(sample.collect).toHaveBeenCalledOnce()
  } finally {
    await server.stop()
    await registry.close()
  }
}, 80_000)
