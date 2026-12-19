import { contextScopeId } from '../src/mote/preferences.js'
import { expect, it, vi } from 'vitest'
import { parseUserContextChange, type UserContextChange, type UserContextPort } from '../src/context/amux.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import { AGENTMUX_CLI_COMMANDS } from '../src/agentmux-cli-commands.js'

const home = { spaceId: 'space', zoneId: JSON.stringify(['resource-marker', 'home']), expectedResource: {
  workspacePath: 'resource-marker', workspaceId: 'workspace', hostId: 'local'
} }
const scopeId = contextScopeId(home)
const source = { adapterId: 'adapter', accountId: 'person', channelId: 'room' }
const local = { transport: 'unix', principal: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') } } as const

it('publishes the local watch in Context help and accepts only scoped invalidations', () => {
  expect(AGENTMUX_CLI_COMMANDS.find(command => command.method === 'context.watch')?.stream).toBe(true)
  expect(agentMuxCommandHelp('context')).toContain('amux context watch')
  expect(agentMuxCommandHelp('context.watch')).toContain('Local user only')
  expect(scopeId).not.toContain(home.expectedResource.workspacePath)
  expect(scopeId).not.toBe(contextScopeId({ ...home, spaceId: 'another' }))
  const reference = { source, subscriptionId: 'sub', scopeId }
  for (const kind of ['subscription', 'hook', 'activity']) {
    expect(parseUserContextChange({ kind, ...reference })).toEqual({ kind, ...reference })
    expect(() => parseUserContextChange({ kind, source })).toThrow()
  }
  for (const kind of ['source', 'collection']) {
    expect(parseUserContextChange({ kind, source })).toEqual({ kind, source })
    expect(() => parseUserContextChange({ kind, ...reference })).toThrow()
  }
  for (const value of [{ kind: 'snapshot', ...reference }, { kind: 'hook', ...reference, text: 'body' },
    { kind: 'source', source: { ...source, cursor: 'private' } }, { kind: 'subscription', ...reference, scopeId: home.zoneId }])
    expect(() => parseUserContextChange(value)).toThrow()
})

it('rejects nonlocal readers before opening, and retires a changed transport before publishing', async () => {
  let publish!: (change: UserContextChange) => void
  const dispose = vi.fn(), emit = vi.fn()
  const watch = vi.fn<NonNullable<UserContextPort['watch']>>(changed => { publish = changed; return dispose })
  const service = new AgentMuxRpcService({ userContext: { watch, call: async () => { throw Error('Unexpected Context action') } } })
  const denied = { code: 'CONTROL_PERMISSION_DENIED' }
  for (const transport of ['http', 'relay'] as const)
    await expect(service.subscribe('context.watch', {}, emit, { ...local, transport })).rejects.toMatchObject(denied)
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
