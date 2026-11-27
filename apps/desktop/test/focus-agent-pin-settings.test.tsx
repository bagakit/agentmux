// @vitest-environment happy-dom
import { execFile } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
vi.mock('electron', async () => { const { tmpdir } = await import('node:os'); return { app: { getPath: () => tmpdir() } } })
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { ConfigStore } from '../src/main/config-store'
import { executeSettingsControl } from '../src/main/settings-control'
import { focusSettingsModule } from '../src/renderer/src/components/settings/modules/focus'
import { settingsCatalog } from '../src/renderer/src/components/settings/settings-modules'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { configOwnerFixture } from './helpers/config-owner-fixture'
import { composerDOM } from './helpers/composer-dom-fixture'

const key = 'focus.defaultAgentPinMode'
const dom = composerDOM()
const Pane = focusSettingsModule.Pane
const field = (value: string) => `input[name="focus-default-agent-pin-mode"][value="${value}"]`

it('finds the setting and saves a new pin default from an older Focus config without changing existing pins', async () => {
  const old = { recentActivityHours: 24 as const, replyLines: 3 as const }
  const f = await configOwnerFixture({ focus: old })
  const pinnedItems = { 'focus:agents': ['["host","local","saved-agent"]'] }
  useAppStore.setState({ config: f.owner.current, pinnedItems })
  const save = vi.spyOn(api.config, 'save').mockImplementation((next, before) => f.owner.edit(before!, next))
  const target = settingsCatalog.searchResults('pinned only').find(result => result.module.id === 'focus')?.targets[0]
  expect(target?.id).toBe('default-agent-pin-mode')
  const render = () => dom.render(<Pane config={f.owner.current} active onClose={() => {}} onNavigate={() => {}} />)
  await render()
  const group = dom.container.querySelector(`[data-settings-field="${target!.id}"]`)!
  expect([...group.querySelectorAll('label')].map(label => label.textContent)).toEqual(['Pinned and in list', 'Pinned only'])
  expect(group.nextElementSibling?.textContent).toBe('Applies only to newly pinned Agents.')
  const checked = (value: string) => dom.container.querySelector<HTMLInputElement>(field(value))?.checked
  expect(checked('both')).toBe(true)
  await dom.click(field('pinned-only'))
  expect(f.owner.current.focus).toEqual(old)
  await act(async () => {
    dom.container.querySelector<HTMLButtonElement>('[data-settings-save-bar] button')!.click()
    await vi.waitFor(() => expect(f.owner.current.focus).toEqual({ ...old, defaultAgentPinMode: 'pinned-only' }))
  })
  expect((await new ConfigStore(f.store.filePath).get()).focus).toEqual(f.owner.current.focus)
  expect(useAppStore.getState().pinnedItems).toBe(pinnedItems)
  expect(save).toHaveBeenCalledTimes(1)
  await render()
  expect(checked('pinned-only')).toBe(true)
})

it('discovers and round-trips the exact enum with amux settings and rejects unsupported persisted values', async () => {
  const f = await configOwnerFixture()
  const server = new AgentMuxControlServer({ execute: request => {
    if (request.operation !== 'settings.get' && request.operation !== 'settings.set') throw Error('Expected settings operation')
    return executeSettingsControl(request, f.owner)
  } }, join(dirname(f.store.filePath), 'control.sock'))
  const run = promisify(execFile)
  const args = [resolve('packages/core/bin/amux'), '--endpoint', `unix:${server.path}`, 'settings']
  const options = { timeout: 10000, env: { ...process.env, AGENTMUX_ENV: undefined, AGENTMUX_AGENT_SESSION_ID: undefined, AGENTMUX_AGENT_CAPABILITY: undefined } }
  await server.start()
  try {
    const command = async (...values: string[]) => JSON.parse((await run(process.execPath, [...args, ...values], options)).stdout).result
    const entry = { key, kind: 'string', default: 'both', value: 'both', enum: ['both', 'pinned-only'] }
    const before = await f.bytes()
    expect((await command('inspect', 'focus')).entries).toContainEqual(entry)
    expect((await command('inspect', key)).entries).toEqual([entry])
    expect((await command('set', key, 'both')).entry).toEqual(entry)
    expect(await f.bytes()).toBe(before)
    for (const value of ['pinned-only', 'both']) {
      expect((await command('set', key, value)).entry).toEqual({ ...entry, value })
      expect((await new ConfigStore(f.store.filePath).readSaved()).focus?.defaultAgentPinMode).toBe(value)
    }
    const saved = await f.bytes()
    await expect(command('set', key, 'other')).rejects.toThrow()
    expect(() => f.store.validate({ ...f.owner.current, focus: { recentActivityHours: 24, defaultAgentPinMode: 'other' as never } })).toThrow()
    expect(await f.bytes()).toBe(saved)
  } finally { await server.stop() }
}, 30000)
