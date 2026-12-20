import { describe, expect, it } from 'vitest'
import { parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { parseAppScrollRequest, parseAppPermissionParams, type AppPageGrantRequest } from '../src/app-permission.js'
import { parseRpcNativeResult } from '../src/rpc-native-codec.js'

const input: AppPageGrantRequest = { agentSessionId: 'agent', runId: 'run', operationId: 'op', surface: 'human-context',
  windowId: 'window', documentGeneration: 'document', allow: ['capture', 'focus'] }
const grant = { ...input, grantId: 'grant', runtimeId: 'runtime', ttlMs: 300_000, grantedAt: 10, expiresAt: 300_010 }
describe('page permission contract', () => {
  it('parses exact page, Run and operation through command discovery', async () => {
    const args = ['app', 'permission', 'grant', '--operation-id', 'op', '--session', 'agent', '--run', 'run', '--window', 'window',
      '--document-generation', 'document', '--surface', 'human-context', '--allow', 'focus,capture']
    expect(await parseAgentMuxCliInvocation(args)).toMatchObject({ command: { method: 'app.permission.grant' }, params: { ...input, ttlMs: 300_000 } })
    expect(await parseAgentMuxCliInvocation([...args, '--ttl-ms', '3600000'])).toMatchObject({ params: { ttlMs: 3_600_000 } })
    await expect(parseAgentMuxCliInvocation([...args, '--ttl-ms', '3600001'])).rejects.toThrow()
    expect(await parseAgentMuxCliInvocation(['app', 'permission', 'ls'])).toMatchObject({ command: { method: 'app.permission.ls' }, params: {} })
    expect(await parseAgentMuxCliInvocation(['app', 'permission', 'revoke', '--grant', 'grant'])).toMatchObject({ params: { grantId: 'grant' } })
  })
  it('rejects ambiguous identities, unknown actions and wire-supplied authority', () => {
    for (const bad of [{ runId: 'self' }, { agentSessionId: ' ' }, { documentGeneration: undefined }, { surface: 'settings' },
      { ttlMs: 0 }, { ttlMs: 1.5 }, { allow: ['record'] }, { allow: [] }, { allow: ['focus', 'focus'] }, { originalLocalUser: true }])
      expect(() => parseAppPermissionParams('app.permission.grant', { ...input, ...bad })).toThrow()
    expect(() => parseAppPermissionParams('app.permission.ls', { caller: {} })).toThrow()
    expect(parseAppPermissionParams('app.permission.grant', { ...input, surface: 'survey' })).toMatchObject({ surface: 'survey' })
  })
  it('checks result identities, duration, action set and revoke receipt against the original intent', () => {
    expect(parseRpcNativeResult('app.permission.grant', { grant }, input)).toEqual({ grant })
    for (const wrong of [{ windowId: 'other' }, { surface: 'space' }, { allow: ['capture'] }, { expiresAt: grant.expiresAt + 1 },
      { ttlMs: 100, expiresAt: 110 }, { runId: 'other' }, { runtimeId: '' }])
      expect(() => parseRpcNativeResult('app.permission.grant', { grant: { ...grant, ...wrong } }, input)).toThrow()
    expect(() => parseRpcNativeResult('app.permission.ls', { grants: [grant, grant] }, {})).toThrow()
    expect(() => parseRpcNativeResult('app.permission.revoke', { grantId: 'other', revoked: true }, { grantId: 'grant' })).toThrow()
  })
})

it('exposes only a named reading area and one-page direction with an exact minimal receipt', async () => {
  const args = ['app', 'scroll', '--window', 'window', '--document-generation', 'document', '--surface', 'human-context',
    '--viewport', 'thread', '--direction', 'up']
  const page = { windowId: 'window', documentGeneration: 'document', surface: 'human-context', viewport: 'thread', direction: 'up' } as const
  expect(await parseAgentMuxCliInvocation(args)).toMatchObject({ command: { method: 'app.scroll' }, params: page })
  for (const bad of [{ windowId: 'self' }, { direction: 'left' }, { viewport: '#any' }, { offset: 1 }, { script: 'run' }, { grant: 'self' }])
    expect(() => parseAppScrollRequest({ ...page, ...bad })).toThrow()
  expect(parseRpcNativeResult('app.scroll', { ...page, outcome: 'moved' }, page)).toEqual({ ...page, outcome: 'moved' })
  for (const bad of [{ viewport: 'main' }, { direction: 'down' }, { outcome: 'pending' }, { text: 'private' }])
    expect(() => parseRpcNativeResult('app.scroll', { ...page, outcome: 'boundary', ...bad }, page)).toThrow()
  expect(parseAppPermissionParams('app.permission.grant', { ...input, allow: ['focus', 'capture', 'scroll'] }))
    .toMatchObject({ allow: ['capture', 'focus', 'scroll'] })
})
