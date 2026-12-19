// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { resolveAgentObservationPreferences } from '../src/shared/toolkit-preferences'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { configOwnerFixture } from './helpers/config-owner-fixture'

const dom = composerDOM()
const panel = 'section[aria-label="Agent observation"]'
const trigger = () => dom.container.querySelector<HTMLButtonElement>(panel + ' [aria-label="Observation scope"]')!
const radio = () => dom.container.querySelector<HTMLInputElement>(panel + ' input[type="radio"]:checked')
const preview = () => dom.container.querySelector(panel + ' .toolkit-settings__preview-tool')!.textContent
const open = () => dom.press('Enter', {}, trigger())
const options = () => [...document.querySelectorAll<HTMLButtonElement>('[role=option]')]
async function select(text: string) {
  const option = options().find(node => node.textContent?.includes(text))
  expect(option).toBeDefined()
  await act(async () => option!.click())
}

async function editor() {
  const f = await configOwnerFixture({ hosts: [
    { id: 'local', kind: 'local', label: 'This Mac' },
    { id: 'studio', kind: 'ssh', label: 'Studio', hostname: 'studio.invalid', runtimeId: 'studio-runtime' }
  ] })
  const local = composerSession('original')
  const remote = { ...local, id: 'view-remote', hostId: 'studio', control: { ...local.control, hostId: 'studio' } }
  const duplicate = { ...remote, id: 'view-second' }
  const mismatch = { ...local, id: 'view-mismatch', control: { ...local.control, hostId: 'studio', agentSessionId: 'wrong' } }
  useAppStore.setState({ config: f.owner.current, loading: false, tabs: {}, browserAnnotationsByBrowserId: {},
    sessions: [local, remote, duplicate, mismatch], agentNames: { [local.id]: 'Peer', [remote.id]: 'Peer' } })
  let pending: ReturnType<typeof api.config.save> | undefined
  const save = vi.spyOn(api.config, 'save').mockImplementation((value, expected) => pending = f.owner.edit(expected!, value))
  await dom.render(<SettingsPanel initialSection="toolkit-observation" onClose={() => {}} />)
  expect(dom.container.querySelector(".toolkit-library")).toBeNull()
  return { local, save, executorId: Object.keys(f.owner.current.executors)[0]!, async commit() {
    pending = undefined
    await dom.click(panel + ' + [data-settings-save-bar] button')
    expect(pending).toBeDefined()
    await act(async () => { await pending })
    return resolveAgentObservationPreferences(await f.disk())
  } }
}

it('uses Fleet on first open, defaults to Session on focus and preserves Decode across aggregate scopes', async () => {
  const { save, commit, executorId } = await editor()
  expect(dom.container.querySelector<HTMLInputElement>(panel + ' input')?.checked).toBe(true)
  expect(trigger().textContent).toContain('This machine')
  expect(preview()).toBe('Fleet—')
  expect(radio()).toBeNull()
  await open()
  await select('Follow focused Agent')
  expect(radio()?.value).toBe('session')
  expect(preview()).toBe('Session—')
  await dom.click(panel + ' input[value="decode"]')
  expect(preview()).toBe('Decode—')
  expect(save).not.toHaveBeenCalled()
  await open()
  await select('All AgentMux hosts')
  expect(radio()).toBeNull()
  expect(preview()).toContain('Fleet')
  expect(await commit()).toEqual({ enabled: true, scope: { kind: 'agentmux' }, metric: 'decode' })
  await open()
  await select(executorId + ' · All AgentMux hosts')
  expect(radio()).toBeNull()
  expect(await commit()).toEqual({ enabled: true, scope: { kind: 'executor', executorId }, metric: 'decode' })
  await open()
  await select('Follow focused Agent')
  expect(radio()?.value).toBe('decode')
  expect(await commit()).toEqual({ enabled: true, scope: { kind: 'focus' }, metric: 'decode' })
})

it('pins the exact Agent on its host once, preserving the unavailable selection on a later visibility edit', async () => {
  const { local, commit } = await editor()
  await open()
  expect(options().filter(node => node.textContent?.includes('original'))).toHaveLength(2)
  expect(options().some(node => node.textContent?.includes('wrong'))).toBe(false)
  await select('Studio')
  const scope = { kind: 'session', hostId: 'studio', agentSessionId: 'original' }
  expect(await commit()).toEqual({ enabled: true, scope, metric: 'session' })
  await act(async () => useAppStore.setState({ sessions: [local] }))
  await open()
  expect(trigger().textContent).toContain('Saved target unavailable')
  expect(dom.container.querySelector(panel)?.textContent).toContain('studio / original')
  await dom.press('Escape', {}, document.querySelector<HTMLInputElement>('[aria-label="Find observation scope"]')!)
  await dom.click(panel + ' input[type="checkbox"]')
  expect(dom.container.querySelector(panel + ' .toolkit-settings__preview-tool')?.getAttribute('data-enabled')).toBe('false')
  expect(dom.container.querySelector(panel)?.textContent).toContain('Hidden from status bar')
  expect(await commit()).toEqual({ enabled: false, scope, metric: 'session' })
})

it('previews unsaved Performance choices in status bar order without starting an observation', async () => {
  const observe = vi.spyOn(api.toolkit, 'observe').mockReturnValue({ dispose: vi.fn() })
  const { save } = await editor()
  await dom.click('.settings-sidebar [data-settings-target="toolkit-performance"]')
  const tool = dom.container.querySelector('section[aria-label="Performance tool"]')!
  const display = () => tool.querySelector('.toolkit-settings__preview-tool')!
  expect(display().textContent).toBe('')
  await dom.click('section[aria-label="Performance tool"] input[value="label"]')
  expect(display().textContent).toBe('Performance')
  for (const name of ['Agent Runs memory (RSS)', 'System CPU', 'AgentMux app memory (RSS)', 'Physical memory used']) {
    const option = [...tool.querySelectorAll('label')].find(label => label.textContent === name)!
    await act(async () => option.click())
  }
  expect([...display().querySelectorAll('.toolkit-status-metric')].map(metric => metric.textContent))
    .toEqual(['CPU—', 'MEM—', 'App—', 'Runs—'])
  await dom.click('section[aria-label="Performance tool"] .toolkit-settings__toggle input')
  expect(display().getAttribute('data-enabled')).toBe('false')
  await dom.click('section[aria-label="Performance tool"] .toolkit-settings__toggle input')
  expect(display().textContent).toBe('PerformanceCPU—MEM—App—Runs—')
  expect(observe).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})
