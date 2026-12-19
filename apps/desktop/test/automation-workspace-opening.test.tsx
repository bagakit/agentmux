// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { WindowUtilityBar } from '../src/renderer/src/components/WindowUtilityBar'
import { ToolkitStatusBar } from '../src/renderer/src/components/toolkit/ToolkitStatusBar'
import { AutomationEntry, renderScheduleCopy } from '../src/renderer/src/components/automation/AutomationEntry'
import { api } from '../src/renderer/src/lib/api'
import { agentScheduleTarget } from '../src/renderer/src/lib/schedule-draft'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const session = composerSession()
const windowPath = '../src/renderer/src/components/automation/AutomationWindow'
afterEach(() => { vi.doUnmock(windowPath) })

// Hold delivery of the real module so even a warm import exercises the pending state.
function holdWindow() {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const load = vi.fn(async () => {
    await pending
    return vi.importActual<typeof import('../src/renderer/src/components/automation/AutomationWindow')>(windowPath)
  })
  vi.doMock(windowPath, load)
  const deliver = async () => { await act(async () => { release(); await vi.dynamicImportSettled() }) }
  onTestFinished(deliver)
  return { load, deliver }
}

it.each(['session', 'global', 'composer'])('keeps loading feedback inside the original %s button until the dialog mounts', async entry => {
  const { load, deliver } = holdWindow()
  const progress = vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  const schedules = vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  const overview = vi.spyOn(api.automation, 'workspace').mockResolvedValue({ asOf: 1, rows: [], coverage: [] })
  const readMessage = vi.fn(() => dom.draft())
  await dom.render(entry === 'global' ? <WindowUtilityBar toolkit={<ToolkitStatusBar />} /> : entry === 'composer'
    ? renderScheduleCopy(session, readMessage) : <AutomationEntry session={session} />)
  const button = dom.container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
  const label = button.getAttribute('aria-label')
  const title = button.title
  const neighbor = button.nextElementSibling
  const icon = entry === 'composer' ? 'object.schedule' : 'object.automation'
  expect(button.querySelector('svg')?.dataset.semanticIcon).toBe(icon)
  expect(load).not.toHaveBeenCalled()
  await act(async () => { button.focus(); button.click() })
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1))
  expect(document.activeElement).toBe(button)
  expect(button.disabled).toBe(false)
  expect(button.getAttribute('aria-label')).toBe(label)
  expect(button.title).toBe(title)
  expect(button.getAttribute('aria-busy')).toBe('true')
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(button.nextElementSibling).toBe(neighbor)
  expect(button.textContent).toBe('')
  const spinner = button.querySelector('[data-icon-animation="spin"] [data-semantic-icon="status.loading"]')
  expect(spinner?.getAttribute('width')).toBe('14')
  expect(spinner?.getAttribute('height')).toBe('14')
  expect(spinner?.getAttribute('aria-hidden')).toBe('true')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  for (const reader of [progress, schedules, overview]) expect(reader).not.toHaveBeenCalled()
  readMessage.mockReturnValue('A later edit')
  await act(async () => button.click())
  expect(readMessage).toHaveBeenCalledTimes(entry === 'composer' ? 1 : 0)
  await deliver()
  expect(button.getAttribute('aria-busy')).toBe('false')
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(button.querySelector('[data-icon-animation]')).toBeNull()
  expect(button.querySelector('svg')?.dataset.semanticIcon).toBe(icon)
  const dialog = document.querySelector<HTMLElement>('.automation-window')!
  expect(dialog.dataset.mode).toBe(entry === 'global' ? 'global' : 'session')
  if (entry === 'composer') expect(dialog.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')?.value).toBe('Keep my draft')
  await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="Close Automation"], [aria-label="Close"]')!.click())
  await vi.waitFor(() => expect(document.activeElement).toBe(button))
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(dom.draft()).toBe('Keep my draft')
})

it('can retry a failed download from the same button without submitting or clearing the draft', async () => {
  vi.doMock(windowPath, () => { throw new Error('Module unavailable') })
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  const create = vi.spyOn(api.schedule, 'create')
  await dom.render(renderScheduleCopy(session, () => dom.draft()))
  const button = dom.container.querySelector<HTMLButtonElement>('button')!
  await act(async () => { button.focus(); button.click(); await vi.dynamicImportSettled() })
  await vi.waitFor(() => expect(useAppStore.getState().error).toContain('Could not load Automation'))
  expect(document.activeElement).toBe(button)
  expect(button.getAttribute('aria-busy')).toBe('false')
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(button.querySelector('svg')?.dataset.semanticIcon).toBe('object.schedule')
  expect(dom.draft()).toBe('Keep my draft')
  vi.doUnmock(windowPath)
  await act(async () => { button.click(); await vi.dynamicImportSettled() })
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')?.value).toBe('Keep my draft')
  expect(create).not.toHaveBeenCalled()
})

it('never opens a delayed draft on a replacement session', async () => {
  const { load, deliver } = holdWindow()
  await dom.render(renderScheduleCopy(session, () => 'First session'))
  await dom.click('button')
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1))
  await dom.render(renderScheduleCopy(composerSession('next'), () => 'Next session'))
  await deliver()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(dom.container.querySelector('button')?.getAttribute('aria-busy')).toBe('false')
})

it.each(['directory', 'provider', 'host', 'session', 'same destination'])('keeps a delayed copy bound to its original %s', async change => {
  const { load, deliver } = holdWindow()
  const list = vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  const next = { ...session, label: 'New name', control: { ...session.control, run: { runId: 'next' } } }
  if (change === 'directory') next.workspacePath += '-other'
  if (change === 'provider') next.providerId = 'other'
  if (change === 'host') next.hostId = next.control.hostId = 'other'
  if (change === 'session') next.control.agentSessionId = 'other'
  const create = vi.spyOn(api.schedule, 'create')
  await dom.render(renderScheduleCopy(session, () => 'Original text'))
  await dom.click('button')
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
  await dom.render(renderScheduleCopy(next, () => 'New text'))
  await deliver()
  const copied = () => document.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')?.value
  if (change === 'same destination') {
    expect(copied()).toBe('Original text')
  } else {
    expect(copied()).toBeUndefined()
    expect(list).not.toHaveBeenCalled()
    await dom.click('button')
    await act(async () => { await vi.dynamicImportSettled() })
    expect(copied()).toBe('New text')
  }
  expect(list).toHaveBeenCalledWith({ target: agentScheduleTarget(next) })
  expect(create).not.toHaveBeenCalled()
})

it('keeps edits on the original destination after an open copy changes directory', async () => {
  const previous = useLauncherState.getState()
  onTestFinished(() => { useLauncherState.setState(previous, true) })
  const list = vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  const changed = { ...session, workspacePath: session.workspacePath + '-other' }
  const field = () => document.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')
  const open = async () => {
    await dom.click('button')
    await act(async () => { await vi.dynamicImportSettled() })
  }
  await dom.render(renderScheduleCopy(session, () => 'A'))
  await open()
  const original = field()!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(original, 'Edited A')
    original.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await dom.render(renderScheduleCopy({ ...session, label: 'Renamed' }, () => 'Later A'))
  expect(field()).toBe(original)
  expect(field()?.value).toBe('Edited A')
  await dom.render(renderScheduleCopy(changed, () => 'B'))
  expect(field()).toBeNull()
  expect(list).not.toHaveBeenCalledWith({ target: agentScheduleTarget(changed) })
  await open()
  expect(field()?.value).toBe('B')
  await dom.render(renderScheduleCopy(session, () => 'Later A'))
  await open()
  expect(field()?.value).toBe('Edited A')
})
