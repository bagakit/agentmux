import { expect, it } from 'vitest'
import type { AgentMuxRpcParams } from '../../../packages/core/src/public-rpc.js'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service.js'
import { settingsCliCommand } from '../../../packages/core/test/helpers/settings-command.js'
import { configOwnerFixture } from './helpers/config-owner-fixture.js'
import { executeSettingsControl } from '../src/main/settings-control.js'
import { resolveAgentObservationMetric, resolveAgentObservationPreferences, type AgentObservationScope } from '../src/shared/toolkit-preferences.js'

const root = 'toolkit.agentObservation'
const session = { kind: 'session', hostId: 'host-a', agentSessionId: 'session-a' } as const

function settings(fixture: Awaited<ReturnType<typeof configOwnerFixture>>) {
  const rpc = new AgentMuxRpcService({ execute: request => {
    if (request.operation !== 'settings.get' && request.operation !== 'settings.set') throw new Error('Unexpected settings operation')
    return executeSettingsControl(request, fixture.owner)
  } })
  async function call<M extends 'settings.inspect' | 'settings.set'>(method: M, args: string[]) {
    const command = await settingsCliCommand(args)
    expect(command.method).toBe(method)
    return rpc.call(method, command.params as AgentMuxRpcParams<M>, { transport: 'unix', principal: { kind: 'user', id: 'observation-test' } })
  }
  return {
    inspect: () => call('settings.inspect', ['inspect', root]),
    set: (key: string, value: string) => call('settings.set', ['set', root + '.' + key, value])
  }
}

it('discovers effective defaults and saves exact addresses without discarding the session reading', async () => {
  const f = await configOwnerFixture()
  const { inspect, set } = settings(f), before = await f.bytes()
  expect((await inspect()).entries).toEqual([
    { key: root + '.enabled', kind: 'boolean', default: true, value: true },
    { key: root + '.scope', kind: 'string', default: '{"kind":"machine"}', value: '{"kind":"machine"}' },
    { key: root + '.sessionMetric', kind: 'string', default: 'session', value: 'session', enum: ['fleet', 'session', 'decode'] }
  ])
  await set('scope', '{"kind":"machine"}')
  await set('enabled', 'true')
  expect(await f.bytes()).toBe(before)
  expect(f.publish).not.toHaveBeenCalled()
  await set('enabled', 'false')
  expect((await f.disk()).toolkit?.agentObservation).toEqual({ enabled: false })
  expect(resolveAgentObservationMetric(resolveAgentObservationPreferences(await f.disk()))).toBe('fleet')
  await set('scope', '{"kind":"focus"}')
  expect(resolveAgentObservationMetric(resolveAgentObservationPreferences(await f.disk()))).toBe('session')
  await set('sessionMetric', 'decode')
  for (const scope of [session, { kind: 'agentmux' }, { kind: 'executor', executorId: 'offline' }, { kind: 'machine' }, { kind: 'focus' }] satisfies AgentObservationScope[]) {
    expect((await set('scope', JSON.stringify(scope))).entry.value).toBe(JSON.stringify(scope))
    const saved = resolveAgentObservationPreferences(await f.disk())
    expect(saved).toEqual({ enabled: false, scope, metric: 'decode' })
    expect(resolveAgentObservationMetric(saved)).toBe(scope.kind === 'session' || scope.kind === 'focus' ? 'decode' : 'fleet')
  }
  await set('sessionMetric', 'fleet')
  await set('enabled', 'true')
  expect((await f.disk()).toolkit?.agentObservation).toEqual({ enabled: true, scope: { kind: 'focus' }, metric: 'fleet' })
})

it('rejects partial, mixed or malformed targets in CLI and file validation without changing a saved target', async () => {
  const f = await configOwnerFixture({ toolkit: { agentObservation: { scope: session } } })
  const { set } = settings(f), before = await f.bytes()
  for (const scope of [{ kind: 'session', hostId: 'one' }, { ...session, hostId: ' ' }, { ...session, agentSessionId: ' x' },
    { kind: 'focus', executorId: 'ignored' }, { kind: 'executor', executorId: '' }, { kind: 'other' }]) {
    expect(() => f.store.validate({ ...f.owner.current, toolkit: { agentObservation: { scope } } } as never)).toThrow()
    await expect(set('scope', JSON.stringify(scope))).rejects.toMatchObject({ code: 'INVALID_SETTING_VALUE' })
  }
  await expect(set('scope', 'not-json')).rejects.toMatchObject({ code: 'INVALID_SETTING_VALUE' })
  await expect(set('sessionMetric', 'unknown')).rejects.toMatchObject({ code: 'INVALID_SETTING_VALUE' })
  expect(await f.bytes()).toBe(before)
})

it('merges independent display edits but never splices Host and AgentSession from competing changes', async () => {
  const f = await configOwnerFixture({ toolkit: { agentObservation: { enabled: false, scope: session } } })
  const { set } = settings(f), original = f.owner.current
  const edit = (scope: AgentObservationScope, enabled = false) => ({
    ...original, toolkit: { agentObservation: { ...resolveAgentObservationPreferences(original), scope, enabled } }
  })
  const moved = { ...session, hostId: 'host-b' }
  await set('scope', JSON.stringify(moved))
  await set('sessionMetric', 'decode')
  await f.owner.edit(edit(session), edit(session, true))
  await expect(f.owner.edit(edit(session), edit({ ...session, agentSessionId: 'session-b' })))
    .rejects.toMatchObject({ code: 'CONFIG_CONFLICT', field: root + '.scope' })
  expect((await f.disk()).toolkit?.agentObservation).toEqual({ enabled: true, scope: moved, metric: 'decode' })
})
