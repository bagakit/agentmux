import { configOwnerFixture } from './helpers/config-owner-fixture.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core'
import { AgentMuxControlServer, connectAgentMuxRpc } from '../../../packages/core/src/control-host.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { ConfigStore, DEFAULT_CONFIG } from '../src/main/config-store.js'
import { executeSettingsControl } from '../src/main/settings-control.js'

const key = 'browser.surveySiteNotes'
const topicId = '6u9wznB3GqsH'

it('discovers and saves one personal Survey site notes choice without a Project or Browser grant', async () => {
  const f = await configOwnerFixture({ browser: { ...DEFAULT_CONFIG.browser, surveyBrowsing: { reuseOpenPages: false }, appLinkSchemes: { custom: 'deny' } } })
  const original = structuredClone(f.owner.current)
  expect(original.workspaces).toEqual([])
  const directory = await mkdtemp(join(tmpdir(), 'survey-settings-'))
  const server = new AgentMuxControlServer({ socketPath: join(directory, 'control.sock'), coreClients: () => [],
    execute: request => {
      if (request.operation !== 'settings.get' && request.operation !== 'settings.set') throw Error('Unexpected non-settings operation')
      return executeSettingsControl(request, f.owner)
    } })
  await server.start()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  const cli = (...args: string[]) => runCompiledObjectCli(['settings', ...args], objectCliEnvironment(directory))
  try {
    const bytes = await f.bytes()
    const entry = { key, kind: 'string', value: 'off', default: 'off' }
    expect(await rpc.call('settings.inspect', { target: key })).toEqual({ partial: true, entries: [entry] })
    expect((await rpc.call('settings.inspect', { target: 'browser' })).entries).toContainEqual(entry)
    await rpc.call('settings.set', { key, value: 'off' })
    expect(await f.bytes()).toBe(bytes)
    expect(f.publish).not.toHaveBeenCalled()
    const inspect = await cli('inspect', key)
    expect(inspect.code, inspect.stderr).toBe(0)
    expect(JSON.parse(inspect.stdout).result.entries).toEqual([entry])
    const choose = await cli('set', key, 'personal')
    expect(choose.code, choose.stderr).toBe(0)
    expect(JSON.parse(choose.stdout).result.entry).toEqual({ ...entry, value: 'personal' })
    expect((await f.disk()).browser).toEqual({ ...original.browser, surveySiteNotes: 'personal' })
    const saved = await rpc.call('settings.set', { key, value: topicId })
    expect(saved.entry).toEqual({ ...entry, value: topicId })
    expect(f.owner.current).toEqual({ ...original, browser: { ...original.browser, surveySiteNotes: topicId } })
    expect((await new ConfigStore(f.store.filePath).readSaved()).browser).toEqual(f.owner.current.browser)
    const retained = await f.bytes()
    await rpc.call('settings.set', { key, value: topicId })
    const invalid = await cli('set', key, '0' + topicId.slice(1))
    expect(invalid.code).toBe(1)
    expect(invalid.stderr + invalid.stdout).toContain('INVALID_SETTING_VALUE')
    expect(await f.bytes()).toBe(retained)
    expect(f.publish).toHaveBeenCalledTimes(2)
    await rpc.call('settings.set', { key, value: 'off' })
    expect((await rpc.call('settings.inspect', { target: key })).entries).toEqual([entry])
    expect((await f.disk()).browser).toEqual({ ...original.browser, surveySiteNotes: 'off' })
  } finally { rpc.dispose(); await server.stop(); await rm(directory, { recursive: true, force: true }) }
}, 30_000)

it('rejects malformed destinations before writing and keeps an unrelated edit from replacing the saved choice', async () => {
  const f = await configOwnerFixture()
  const original = f.owner.current, bytes = await f.bytes()
  const set = (value: string) => executeSettingsControl({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: 'survey-site-notes', operation: 'settings.set', key, value }, f.owner)
  for (const value of ['', 'Personal', ' personal', 'off ', 'workspace', topicId.slice(1), topicId + 'x', '0' + topicId.slice(1)]) {
    await expect(set(value)).rejects.toMatchObject({ code: 'INVALID_SETTING_VALUE' })
    expect(() => f.store.validate({ ...original, browser: { ...original.browser, surveySiteNotes: value } })).toThrow()
  }
  expect(await f.bytes()).toBe(bytes)
  expect(f.save).not.toHaveBeenCalled()
  expect(f.publish).not.toHaveBeenCalled()
  await set(topicId)
  await f.owner.edit(original, { ...original, browser: { ...original.browser, surveySiteNotes: 'off', automaticMemoryRelease: false } })
  expect((await f.disk()).browser).toEqual({ ...original.browser, automaticMemoryRelease: false, surveySiteNotes: topicId })
})
