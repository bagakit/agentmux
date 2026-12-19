import { contextScopeId } from '../src/mote/preferences.js'
import { expect, it, vi } from 'vitest'
import { parseUserContextChange, type UserContextChange, type UserContextPort } from '../src/context/amux.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { ObjectCliProbe } from './helpers/object-cli-rpc.js'
import { agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import { AGENTMUX_CLI_COMMANDS } from '../src/agentmux-cli-commands.js'

const home = { spaceId: 'space', zoneId: JSON.stringify(['resource-marker', 'home']), expectedResource: {
  workspacePath: 'resource-marker', workspaceId: 'workspace', hostId: 'local'
} }
const scopeId = contextScopeId(home)
const source = { adapterId: 'adapter', accountId: 'person', channelId: 'room' }
const local = { transport: 'unix', principal: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') } } as const

it('publishes the local watch in Context help and accepts only scoped invalidations', async () => {
  const watch = AGENTMUX_CLI_COMMANDS.find(command => command.method === 'context.watch')!
  expect(watch.stream).toBe(true)
  expect(await watch.parse([])).toEqual({})
  expect(await watch.parse(['--review'])).toEqual({ review: true })
  await expect(watch.parse(['--review=false'])).rejects.toMatchObject({ code: 'INVALID_CLI_ARGUMENT' })
  expect(agentMuxCommandHelp('context')).toContain('amux context watch')
  expect(agentMuxCommandHelp('context.watch')).toContain('Local user only')
  expect(agentMuxCommandHelp('context.watch')).toContain('--review')
  expect(scopeId).not.toContain(home.expectedResource.workspacePath)
  expect(scopeId).not.toBe(contextScopeId({ ...home, spaceId: 'another' }))
  const reference = { source, subscriptionId: 'sub', scopeId }
  for (const kind of ['subscription', 'review', 'hook', 'activity']) {
    expect(parseUserContextChange({ kind, ...reference })).toEqual({ kind, ...reference })
    expect(() => parseUserContextChange({ kind, source })).toThrow()
  }
  for (const kind of ['source', 'collection']) {
    expect(parseUserContextChange({ kind, source })).toEqual({ kind, source })
    expect(() => parseUserContextChange({ kind, ...reference })).toThrow()
  }
  for (const value of [{ kind: 'snapshot', ...reference }, { kind: 'hook', ...reference, text: 'body' },
    { kind: 'review', ...reference, reviewed: 3 }, { kind: 'review', ...reference, subscriptionId: '' },
    { kind: 'source', source: { ...source, cursor: 'private' } }, { kind: 'subscription', ...reference, scopeId: home.zoneId }])
    expect(() => parseUserContextChange(value)).toThrow()
})

it('rejects nonlocal readers before opening, and retires a changed transport before publishing', async () => {
  let publish!: (change: UserContextChange) => void
  const dispose = vi.fn(), emit = vi.fn()
  const watch = vi.fn<NonNullable<UserContextPort['watch']>>(changed => { publish = changed; return dispose })
  const service = new AgentMuxRpcService({ userContext: { watch, call: async () => { throw Error('Unexpected Context action') } } })
  const denied = { code: 'CONTROL_PERMISSION_DENIED' }
  for (const review of [false, null, 1, 'true'])
    await expect(service.subscribe('context.watch', { review }, emit, local)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  for (const transport of ['http', 'relay'] as const)
    await expect(service.subscribe('context.watch', { review: true }, emit, { ...local, transport })).rejects.toMatchObject(denied)
  await expect(service.subscribe('context.watch', {}, emit, { ...local, principal: { kind: 'device', id: local.principal.id } })).rejects.toMatchObject(denied)
  expect(watch).not.toHaveBeenCalled()
  let current = true
  const reader = await service.subscribe('context.watch', {}, emit, { ...local,
    assertCurrent() { if (!current) throw Error('Reader retired') } })
  expect(reader.initial).toEqual({})
  current = false
  publish({ kind: 'source', source })
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce())
  expect(emit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'error' }))
  await reader.dispose()
  expect(dispose).toHaveBeenCalledOnce()
})

it.each([true, false])('validates review events against the original offer when the caller reuses its options (review=%s)', async offered => {
  const options: { review?: true } = offered ? { review: true } : {}
  const event = { type: 'change', data: { kind: 'review', source, scopeId, subscriptionId: 'grant' } }
  const probe = new ObjectCliProbe(({ id, method }, socket) => {
    const reader = { method, subscriptionId: 'reader' }
    socket.write(JSON.stringify({ jsonrpc: '2.0', id, result: { ...reader, initial: {} } }) + '\n')
    socket.write(JSON.stringify({ jsonrpc: '2.0', method: 'system.subscription.event', params: { ...reader, sequence: 1, event } }) + '\n')
  })
  await probe.start()
  try {
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: probe.socketPath } })
    const onEvent = vi.fn(), onEnd = vi.fn()
    try {
      await client.subscribe('context.watch', options, {
        onInitial() {
          if (offered) delete options.review
          else options.review = true
        },
        onEvent, onEnd
      })
      expect(probe.requests[0]?.params).toEqual(offered ? { review: true } : {})
      expect(options).toEqual(offered ? {} : { review: true })
      if (offered) {
        await vi.waitFor(() => expect(onEvent).toHaveBeenCalledExactlyOnceWith(event))
        expect(onEnd).not.toHaveBeenCalled()
      } else {
        await vi.waitFor(() => expect(onEnd).toHaveBeenCalledWith(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' })))
        expect(onEvent).not.toHaveBeenCalled()
      }
    } finally { await client.dispose() }
  } finally { await probe.stop() }
})
