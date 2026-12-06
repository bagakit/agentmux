// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { SettingsPanel, type SettingsPageId } from '../src/renderer/src/components/SettingsPanel'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { applyConfigEdit } from '../src/shared/config-edit'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
beforeEach(() => {
  useAppStore.setState({ config: structuredClone(composerConfig), loading: false, detectExecutors: async () => {}, checkHost: async () => {} })
  vi.spyOn(api.config, 'save').mockImplementation(async (next, expected) => applyConfigEdit(useAppStore.getState().config!, expected!, next))
})
const panel = (section: SettingsPageId) => dom.render(<SettingsPanel initialSection={section} onClose={() => {}} />)
const field = (label: string) => dom.container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
async function fill(label: string, value: string) {
  const input = field(label)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('reapplies only edited limits on the latest reviewer and rechecks the workflow before saving', async () => {
  const workflow = (runtime: string) => ({ template: 'execution-review' as const, reviewerHostId: 'local', reviewerRuntimeId: runtime, reviewerSessionId: 'same-name' })
  const external = (runtime: string) => act(async () => useAppStore.setState({ config: { ...composerConfig, goals: { workflow: workflow(runtime) } } }))
  await external('old-runtime')
  await panel('goals')
  await dom.click('[data-settings-target="goals:goal-workflows"]')
  await fill('Concurrent dispatches', '11')
  const save = '.goal-workflows-settings [data-settings-save-bar] button'
  for (const runtime of ['new-runtime', 'newer-runtime']) {
    await external(runtime)
    await dom.click(save)
    await dom.click('[data-settings-conflict-action="keep-mine"]')
    expect(field('Reviewer Runtime ID').value).toBe(runtime)
    expect(field('Concurrent dispatches').value).toBe('11')
  }
  await dom.click(save)
  expect(useAppStore.getState().config?.goals?.workflow).toMatchObject({ ...workflow('newer-runtime'), maxConcurrent: 11 })
})

it('can revoke Browser Use alone while an invalid check address and memory edit remain unsaved', async () => {
  const browser = { ...composerConfig.browser, agentAutomation: true, exitCheckUrl: 'https://example.test/ip', automaticMemoryRelease: true }
  useAppStore.setState({ config: { ...composerConfig, browser } })
  await panel('browser')
  await dom.click('.settings-browser details.settings-disclosure summary')
  await fill('Exit check address', 'http://invalid.test/')
  await dom.click('.settings-browser details.settings-disclosure summary')
  await dom.click('[data-settings-field="automatic-memory-release"] input')
  await dom.click('[data-settings-field="agent-automation"] input')
  await dom.click('[data-disable-browser-use]')
  expect(useAppStore.getState().config?.browser).toEqual({ ...browser, agentAutomation: false })
  expect(field('Exit check address').value).toBe('http://invalid.test/')
  expect(field('Automatically release safe idle pages').checked).toBe(false)
  expect(dom.container.querySelector('[data-settings-save-blocked]')).not.toBeNull()
})
