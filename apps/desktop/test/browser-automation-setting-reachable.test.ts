// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { expect, it, vi } from 'vitest'
import { configOwnerFixture } from './helpers/config-owner-fixture.js'
import { composerDOM } from './helpers/composer-dom-fixture.js'
import { createBrowserAutomationGate } from '../src/main/browser-automation-gate.js'
import { SettingsPanel, visibleSettingsSections } from '../src/renderer/src/components/SettingsPanel.js'
import { useAppStore } from '../src/renderer/src/store.js'
import { api } from '../src/renderer/src/lib/api.js'

vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
const dom = composerDOM()

it('finds Browser from the real refusal and saves screenshot and interaction choices independently', async () => {
  const f = await configOwnerFixture()
  const publish = f.publish.getMockImplementation()!
  f.publish.mockImplementation(saved => { publish(saved); useAppStore.setState({ config: saved }) })
  useAppStore.setState({ config: f.owner.current })
  const save = vi.spyOn(api.config, 'save').mockImplementation(async (next, expected) => f.owner.edit(expected!, next))
  const ports = { profileOf: async () => null, agentAccess: () => true }
  const caller = { agentSessionId: 'managed' }
  const interact = createBrowserAutomationGate({ ...ports, automation: () => f.owner.current.browser.agentAutomation === true })
  const capture = createBrowserAutomationGate({ ...ports, automation: () => f.owner.current.browser.agentScreenshots === true }, 'capture')
  const refusal = await interact('page', caller).catch((error: Error) => error)
  expect(refusal).toMatchObject({ code: 'BROWSER_AUTOMATION_DISABLED' })
  const name = (refusal as Error).message.match(/Settings › ([^.]+)/u)?.[1]
  expect(name).toBeTruthy()
  expect(visibleSettingsSections(name!).map(section => section.id)).toContain('context-access')
  expect(visibleSettingsSections('zzzznotakeyword')).toEqual([])
  await capture('page', caller)

  await dom.render(createElement(SettingsPanel, { initialSection: 'browser', onClose() {} }))
  expect(dom.container.querySelector('[data-settings-field="agent-automation"]')).toBeNull()
  await dom.click('[data-open-browser-permissions]')
  expect(dom.container.querySelector('[data-settings-pane="context-access"]:not([hidden]) [data-settings-field="agent-page"]')).not.toBeNull()
  expect(dom.container.querySelector('[data-settings-field="host-access"]')).not.toBeNull()
  const submit = async () => {
    await dom.click('[data-settings-pane="context-access"] [data-settings-save-bar] button')
    await act(async () => { await save.mock.results.at(-1)?.value })
  }
  await dom.click('[aria-label="Allow page screenshots"]')
  await capture('page', caller)
  await submit()
  const denied = { code: 'BROWSER_AUTOMATION_DISABLED' }
  await expect(capture('page', caller)).rejects.toMatchObject(denied)
  await expect(interact('page', caller)).rejects.toMatchObject(denied)
  await dom.click('[aria-label="Let agents interact with browser pages"]')
  await submit()
  await interact('page', caller)
  await expect(capture('page', caller)).rejects.toMatchObject(denied)
  expect(JSON.parse(await f.bytes()).browser).toMatchObject({ agentAutomation: true, agentScreenshots: false })
  expect(save.mock.calls.at(-1)?.[1]?.browser).toMatchObject({ agentAutomation: false, agentScreenshots: false })
})
