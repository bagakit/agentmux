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
  await dom.click('[data-open-browser-permissions]')
  await dom.click('[data-settings-field="agent-automation"] input')
  await dom.click('[data-settings-pane="context-access"] [data-settings-save-bar] button')
  expect(useAppStore.getState().config?.browser).toEqual({ ...browser, agentAutomation: false })
  expect(field('Exit check address').value).toBe('http://invalid.test/')
  expect(field('Automatically release safe idle pages').checked).toBe(false)
  expect(dom.container.querySelector('[data-settings-save-blocked]')).not.toBeNull()
})

it('keeps Survey failures visible when folded and clears discarded feedback without losing start page edits', async () => {
  vi.mocked(api.config.save).mockRejectedValueOnce(new Error('Test declined'))
  await panel('survey')
  const summaries = dom.container.querySelectorAll('.settings-survey-pane summary')
  const summary = '.settings-survey-pane details summary'
  await dom.click(summary)
  await fill('Research thumbnail height', '90')
  await dom.click('.settings-survey-thumbnails [data-settings-save-bar] button')
  await dom.click(summary)
  expect(summaries[0]?.textContent).toContain('Save failed')
  await dom.click('.settings-survey-pane details:nth-child(2) summary')
  await fill('Cards on first view', '1')
  expect(dom.container.querySelectorAll('.settings-survey__history div span')).toHaveLength(1)
  await fill('Cards on first view', '0')
  expect(dom.container.querySelector('.settings-survey__history')).toBeNull()
  await fill('Cards on first view', '2')
  expect(dom.container.querySelectorAll('.settings-survey__history div span')).toHaveLength(2)
  await dom.click(summary)
  await dom.click('.settings-survey-thumbnails__reset button:last-child')
  expect(field('Research thumbnail height').value).toBe('52')
  expect(dom.container.querySelector('.settings-survey-thumbnails [role="alert"]')).toBeNull()
  expect(summaries[1]?.textContent).toContain('Unsaved')
  expect(field('Cards on first view').value).toBe('2')
})

it('distinguishes identically named prompt references and keeps their exact action IDs', async () => {
  useAppStore.setState({ config: { ...composerConfig, composerShortcuts: ['a', 'b'].map(id => ({
    id, label: 'Review', keyword: 'review-' + id, body: 'Review ' + id
  })) } })
  await panel('goals')
  await dom.click('.settings-goals-actions__toolbar button:nth-child(2)')
  for (const id of ['a', 'b']) {
    const selector = `[data-common-add="prompt:${id}"]`
    expect(dom.container.querySelector(selector)?.textContent).toContain('review-' + id)
    await dom.click(selector)
  }
  await dom.click('[aria-label="Remove from Goals Review · /review-b"]')
  expect(dom.container.querySelector('[data-common-ref="prompt:a"]')).not.toBeNull()
  expect(dom.container.querySelector('[data-common-ref="prompt:b"]')).toBeNull()
})

it('previews the chosen Focus view and restores motion together with Map settings', async () => {
  await panel('focus')
  for (const name of ['map', 'list', 'cards']) {
    await dom.click(`[name="focus-default-view"][value="${name}"]`)
    await dom.click('[data-settings-preview-open="project-scanning"]')
    expect(dom.container.querySelector<HTMLElement>('.focus-settings-preview__canvas')?.dataset.scene).toBe(name === 'cards' ? 'board' : name)
  }
  await dom.click('[name="focus-map-motion"][value="off"]')
  await dom.click('[data-settings-field="map"] header button')
  expect(dom.container.querySelector<HTMLInputElement>('[name="focus-map-motion"][value="system"]')?.checked).toBe(true)
  expect(api.config.save).not.toHaveBeenCalled()
})

it('sets the five-minute minimum without rounding a fractional hour', async () => {
  await panel('automation-check-in')
  const label = 'Minimum silence before follow-up'
  const unit = field(label + ' unit')
  await act(async () => {
    unit.value = 'minutes'
    unit.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(dom.container.querySelector<HTMLButtonElement>('[data-settings-pane="automation-check-in"] [data-settings-save-bar] button')?.disabled).toBe(true)
  await fill(label, '5')
  await dom.click('[data-settings-pane="automation-check-in"] [data-settings-save-bar] button')
  expect(useAppStore.getState().config?.automation?.checkInSilenceMs).toBe(300_000)
})

it('keeps unsupported detection fallback distinct from the continuation master switch', async () => {
  await panel('automation-continuation')
  const fallback = field('Use active state when interruption detection is unsupported')
  const master = field('Continue interrupted work after recovery')
  for (const enabled of [true, false]) for (const active of [false, true]) {
    if (master.checked !== enabled) await act(async () => master.click())
    if (fallback.checked !== active) await act(async () => fallback.click())
    const summary = dom.container.querySelector('.continuation-detection summary')!
    expect(summary.textContent).toContain(active ? 'fallback: On' : 'fallback: Off')
    expect(summary.textContent?.includes('Inactive')).toBe(!enabled)
    expect(dom.container.querySelector('.continuity-preview')?.textContent?.includes('model turn')).toBe(enabled)
  }
})

it('accepts a fractional minute from settings in the new progress form and submits the same milliseconds', async () => {
  await panel('automation-progress')
  await fill('Default progress interval', '1.5')
  await dom.click('[data-settings-pane="automation-progress"] [data-settings-save-bar] button')
  expect(useAppStore.getState().config?.automation?.progressIntervalMs).toBe(90_000)
  const { ContinuousProgressControl } = await import('../src/renderer/src/components/ContinuousProgressControl')
  const { composerSession } = await import('./helpers/composer-dom-fixture')
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  const create = vi.spyOn(api.continuousProgress, 'create').mockRejectedValue(new Error('Controlled request'))
  await dom.render(<ContinuousProgressControl session={composerSession()} />)
  await act(async () => [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'New automation')!.click())
  await dom.click('[aria-label="Automation type"] input[value="progress"]')
  const form = dom.container.querySelector<HTMLFormElement>('form[aria-label="Continuous progress setup"]')!
  const interval = form.querySelector('input[type="number"]') as HTMLInputElement
  expect(interval.value).toBe('1.5')
  expect(interval.validity.stepMismatch).toBe(false)
  const prompt = form.querySelector('textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(prompt, 'Review the current draft')
    prompt.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
  expect(create.mock.calls[0]?.[0]).toMatchObject({ intervalMs: 90_000, prompt: 'Review the current draft' })
})

it('distinguishes external pages in a partial result, an unsuccessful observation and a confirmed empty directory', async () => {
  const original = { id: 'external', workspaceId: 'workspace', source: 'external' as const, status: 'ready' as const,
    url: 'https://example.test/', title: 'Original tab', navigationId: 'navigation', capabilities: ['snapshot' as const] }
  const read = vi.spyOn(api.browser, 'listTargets')
    .mockResolvedValueOnce({ coverage: 'complete', targets: [original] })
    .mockResolvedValueOnce({ coverage: 'partial', targets: [original] })
    .mockRejectedValueOnce(new Error('Directory unavailable'))
    .mockResolvedValueOnce({ coverage: 'complete', targets: [] })
  let refresh!: () => void
  vi.spyOn(api.browser, 'onTargetsChanged').mockImplementation(listener => { refresh = listener; return () => {} })
  await panel('browser')
  await act(async () => {
    dom.container.querySelector<HTMLElement>('.settings-browser > details summary')!.click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  const header = () => dom.container.querySelector('.external-browser-connections header small')?.textContent
  expect(header()).toBe('1 ready in latest query')
  await act(async () => refresh())
  expect(header()).toBe('Partial results · 1 confirmed ready')
  await act(async () => refresh())
  expect(header()).toBe('Ready count unconfirmed')
  expect(dom.container.querySelector('.external-browser-connections')?.textContent).toContain('Original tab')
  await act(async () => refresh())
  expect(header()).toBe('0 ready in latest query')
  expect(read).toHaveBeenCalledTimes(4)
})
