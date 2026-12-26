import { configOwnerFixture } from './helpers/config-owner-fixture.js'
import { expect, it } from 'vitest'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { ConfigStore } from '../src/main/config-store.js'
import { observeHumanContextPageDefaults } from '../src/main/settings/modules/human-context.js'
import { executeSettingsControl } from '../src/main/settings-control.js'
import { scalarSettingsSchemaKeys } from './helpers/settings-schema-keys.js'

const envelope = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: 'page-settings' } as const

it('saves one page preference through the shared settings owner and reads it back on a fresh owner', async () => {
  const { owner, store, bytes, save } = await configOwnerFixture()
  const local = { transport: 'unix', principal: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') } } as const
  const original = await rpcOwnerFixture(['managed'])
  const agent = { ...local, caller: original.credentials }
  const client = Object.assign(original.client, { runtimeOwnerIdentity: () => ({ runtimeId: 'original', availability: 'connected' }) })
  const bounds = { x: 0, y: 0, width: 1, height: 1 }
  const document = { windowId: 'main', documentGeneration: 'original' }
  const target = { ...document, surface: 'human-context' } as const
  let shots = 0
  const create = (config: Pick<typeof owner, 'current' | 'subscribe'>) => new AgentMuxRpcService({
    coreClients: () => [{ hostId: 'local', client: client as never }],
    observeHumanContextPageDefaults: observeHumanContextPageDefaults(config),
    windows: { call: async () => ({ windows: [{ ...document, target: null, focused: true, presentation: 'visible', bounds }], recordedOperation: null }) },
    captures: { call: async (_method, _input, context) => {
      await context.assertCurrent?.()
      shots++
      return { target, startedAt: 1, observedAt: 2, bounds, layers: [{ kind: 'renderer', webContentsId: 1, browserId: null, bounds }],
        image: { width: 1, height: 1, format: 'png', scale: 1,
          data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' } } as never
    } },
    execute: async request => {
      if (request.operation !== 'settings.set' && request.operation !== 'settings.get') throw new Error('Unexpected operation')
      return executeSettingsControl(request, owner)
    }
  })
  const service = create(owner)
  const observed: unknown[] = []
  const release = observeHumanContextPageDefaults(owner)(value => observed.push(value))
  const key = 'humanContext.agentPage.capture'
  const request = { ...envelope, operation: 'settings.set', key, value: 'false' } as const
  const before = Buffer.byteLength(await bytes())
  try {
    expect(await executeSettingsControl({ ...envelope, operation: 'settings.get', target: 'humanContext.agentPage' }, owner))
      .toMatchObject({ entries: ['focus', 'scroll', 'capture'].map(field => ({ key: 'humanContext.agentPage.' + field, default: true, value: true })) })
    const discovered = (await scalarSettingsSchemaKeys()).filter(field => field.startsWith('humanContext.'))
    const inspected = await service.call('settings.inspect', { target: 'humanContext.agentPage' }, agent)
    expect(inspected.entries.map(entry => entry.key)).toEqual(discovered)
    expect((await service.call('app.capture', { target }, agent)).target).toEqual(target)
    expect(save).not.toHaveBeenCalled()
    await service.call('settings.set', { key, value: 'false' }, local)
    const denied = { code: 'CONTROL_PERMISSION_DENIED' }
    await expect(service.call('app.capture', { target }, agent)).rejects.toMatchObject(denied)
    await expect(service.call('settings.set', { key, value: 'true' }, agent)).rejects.toMatchObject(denied)
    const length = Buffer.byteLength(await bytes())
    expect(length - before).toBeGreaterThan(0)
    expect(length - before).toBeLessThan(128)
    expect(observed).toEqual([{}, { capture: false }])
    const reopened = await new ConfigStore(store.filePath).readSaved()
    expect(reopened.humanContext).toEqual({ agentPage: { capture: false } })
    const fresh = create({ current: reopened, subscribe: () => () => {} })
    try { await expect(fresh.call('app.capture', { target }, agent)).rejects.toMatchObject(denied) }
    finally { await fresh.dispose() }
    expect(shots).toBe(1)
    await executeSettingsControl(request, owner)
    expect(save).toHaveBeenCalledTimes(1)
    expect(Buffer.byteLength(await bytes())).toBe(length)
    const change = (enabled: boolean) => ({ ...reopened, humanContext: { agentPage: { capture: enabled } } })
    await executeSettingsControl({ ...request, key: 'humanContext.agentPage.scroll' }, owner)
    await owner.edit(change(false), change(true))
    expect(observed.at(-1)).toEqual({ scroll: false, capture: true })
    expect((await service.call('app.capture', { target }, agent)).target).toEqual(target)
    expect(shots).toBe(2)
  } finally { release(); await service.dispose(); await original.close() }
})

it.each(['humanContext.agentPage.capture', 'browser.agentScreenshots'])('skips redundant confirmation and preserves a concurrent revocation for %s', async key => {
  const { owner, save } = await configOwnerFixture()
  const write = (value: string, confirm?: (key: string) => Promise<void>) =>
    executeSettingsControl({ ...envelope, operation: 'settings.set', key, value }, owner, undefined, confirm)
  let confirmations = 0
  const approve = async () => { confirmations++ }
  expect(await write('true', approve)).toMatchObject({ entry: { key, value: true } })
  expect(confirmations).toBe(0)
  expect(save).not.toHaveBeenCalled()
  await write('false')
  await expect(write('true')).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(write('true', async () => {
    await write('true', approve)
    await write('false')
  })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(confirmations).toBe(1)
  expect(await write('true', approve)).toMatchObject({ entry: { key, value: true } })
  expect(confirmations).toBe(2)
})
