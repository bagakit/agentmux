// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { AutomationEntry } from '../src/renderer/src/components/automation/AutomationEntry'
import { CreateArrangement } from '../src/renderer/src/components/automation/CreateArrangement'
import { automationSession, mergeAutomationPage, useAutomationDirectory } from '../src/renderer/src/components/automation/use-automation-directory'

const dom = composerDOM()
async function change(selector: string, value: string) {
  const input = dom.container.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(selector)!
  await act(async () => {
    const type = input instanceof HTMLSelectElement ? HTMLSelectElement : input instanceof HTMLInputElement ? HTMLInputElement : HTMLTextAreaElement
    Object.getOwnPropertyDescriptor(type.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}

it('requires a destination, invalidates review after editing and keeps separate same-name drafts', async () => {
  useLauncherState.setState({ drafts: {}, persistenceIssue: null })
  useAppStore.setState({ sessions: [composerSession(), composerSession('neighbor')] })
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  const create = vi.spyOn(api.schedule, 'create').mockRejectedValue(Error('lost reply'))
  const saved = vi.fn()
  await dom.render(<CreateArrangement onSaved={saved} />)
  const picker = '[aria-label="Automation destination"]', prompt = '[aria-label="Arranged message"]'
  const choices = dom.container.querySelector<HTMLSelectElement>(picker)!.options
  expect(dom.container.querySelector(prompt)).toBeNull()
  await change(picker, choices[1]!.value)
  await change(prompt, 'Original draft')
  await dom.click('.automation-submit')
  expect(dom.container.querySelector('.automation-review')?.textContent).toContain('Original draft')
  await change(prompt, 'Edited draft')
  expect(dom.container.querySelector('.automation-review')).toBeNull()
  await change(picker, choices[2]!.value)
  expect(dom.container.querySelector<HTMLTextAreaElement>(prompt)!.value).toBe('')
  await change(picker, choices[1]!.value)
  expect(dom.container.querySelector<HTMLTextAreaElement>(prompt)!.value).toBe('Edited draft')
  await dom.click('.automation-submit')
  expect(create).not.toHaveBeenCalled()
  await dom.click('.automation-submit')
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  const request = create.mock.calls[0]![0]
  expect(request).toMatchObject({ target: { agentSessionId: 'agent-1', hostId: 'local' }, prompt: 'Edited draft' })
  expect(saved).not.toHaveBeenCalled()
  await dom.render(<CreateArrangement fixed={composerSession()} draft="Fresh copy" onSaved={saved} />)
  expect(Object.values(useLauncherState.getState().drafts).map(d => d.schedule?.pending?.params.operationId)).toContain(request.operationId)
  expect(dom.container.querySelector<HTMLButtonElement>('.automation-submit')?.disabled).toBe(true)
  vi.spyOn(api.schedule, 'inspect').mockResolvedValue({ schedule: { ...request.target!, loopId: 'held', creationOperationId: request.operationId,
    prompt: request.prompt, intervalMs: 300000, everyMs: 300000, status: 'paused', nextCheckAt: 1, pause: { reason: 'preparation' } },
    executionScope: 'connected-host' })
  await dom.click('.calendar-schedules__actions button')
  expect(saved).not.toHaveBeenCalled()
  expect(dom.container.textContent).toContain('still unconfirmed')
  expect(dom.draft()).toBe('Keep my draft')
})

it('avoids background queries for closed entries and routes a remote rule only to its own host', async () => {
  const list = vi.spyOn(api.automation, 'workspace'), progress = vi.spyOn(api.continuousProgress, 'list')
  const schedules = vi.spyOn(api.schedule, 'list')
  const local = composerSession()
  const remote = { ...local, hostId: 'other', control: { ...local.control, hostId: 'other' } }
  for (const count of [1, 256]) {
    await dom.render(<>{Array.from({ length: count }, (_, i) => <AutomationEntry key={i} session={local} />)}</>)
    expect(dom.container.querySelectorAll('button').length).toBe(count)
    expect([list, progress, schedules].map(spy => spy.mock.calls.length)).toEqual([0, 0, 0])
  }
  const rows = mergeAutomationPage('other', { asOf: 1, coverage: [], rows: [{
    ref: { kind: 'schedule', hostId: 'local', scheduleId: 'rule' }, agentSessionId: local.control.agentSessionId,
    target: { kind: 'agent', id: 'original', label: 'same' }, targetHostId: 'local', title: 'check',
    ruleLabel: 'daily', origin: 'manual', state: 'active', basis: 'one', actions: ['inspect']
  }] })
  const entry = [...rows.values()][0]!
  expect(automationSession([local, remote], entry)).toBe(remote)
  expect(automationSession([local], entry)).toBeUndefined()
  expect(() => mergeAutomationPage('local', { asOf: 1, coverage: [], rows: [entry] })).toThrow()
})

it('never offers a replacement loop when source management was opened for the stopped original', async () => {
  const { ContinuousProgressControl } = await import('../src/renderer/src/components/ContinuousProgressControl')
  const session = composerSession()
  const target = { hostId: session.hostId, agentSessionId: session.control.agentSessionId, providerId: session.providerId, workspacePath: session.workspacePath }
  const common = { ...target, intervalMs: 60000, nextCheckAt: 120000, targetAgentId: 'durable' }
  const source = vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [
    { ...common, loopId: 'old', prompt: 'Original content', status: 'stopped' },
    { ...common, loopId: 'new', prompt: 'Other content', status: 'active' }
  ], agentScope: { agentId: 'durable', target } })
  await dom.render(<ContinuousProgressControl session={session} selectedRule={{ agentId: 'durable', loopId: 'old' }} />)
  await vi.waitFor(() => expect(source).toHaveBeenCalled())
  expect(dom.container.textContent).toContain('Original content')
  expect(dom.container.textContent).not.toContain('Other content')
  expect(dom.container.textContent).not.toContain('Pause')
  await dom.render(<ContinuousProgressControl session={session} selectedRule={{ agentId: 'different', loopId: 'old' }} />)
  expect(dom.container.textContent).not.toContain('Original content')
  expect(dom.container.querySelector('button')).toBeNull()
})

it('keeps the loaded range on refresh, publishes pages together and drops revoked rows', async () => {
  function Directory() {
    const { hosts, refresh, more } = useAutomationDirectory()
    const host = hosts[0]
    return <><button id="refresh" onClick={refresh} /><button id="more" onClick={() => more('local')} />
      <output>{host?.page?.rows.map(row => row.title).join(',')}</output><span>{host?.issue}</span></>
  }
  function page(id: string, title: string, nextCursor?: string) {
    return { asOf: 1, coverage: [], nextCursor, rows: [{
      ref: { kind: 'schedule' as const, hostId: 'local', scheduleId: id },
      target: { kind: 'agent' as const, id: 'agent-1', label: 'Writer' }, title, ruleLabel: 'daily',
      origin: 'manual' as const, state: 'active' as const, basis: 'one', actions: ['inspect']
    }] }
  }
  const list = vi.spyOn(api.automation, 'workspace')
    .mockResolvedValueOnce(page('a', 'A', 'cursor'))
    .mockResolvedValueOnce(page('b', 'B'))
    .mockResolvedValueOnce(page('a', 'Changed', 'next'))
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValueOnce(page('a', 'New A', 'new'))
    .mockResolvedValueOnce(page('b', 'New B', 'further'))
    .mockRejectedValueOnce(Object.assign(new Error('revoked'), { code: 'CONTROL_PERMISSION_DENIED' }))
  const labels = () => dom.container.querySelector('output')?.textContent
  await dom.render(<Directory />)
  expect(labels()).toBe('A')
  await dom.click('#more')
  expect(labels()).toBe('A,B')
  await dom.click('#refresh')
  expect(labels()).toBe('A,B')
  expect(dom.container.querySelector('span')?.textContent).toContain('unavailable')
  await dom.click('#refresh')
  expect(labels()).toBe('New A,New B')
  expect(list.mock.calls.map(([, , args]) => 'cursor' in args ? args.cursor : undefined))
    .toEqual([undefined, 'cursor', undefined, 'next', undefined, 'new'])
  await dom.click('#refresh')
  expect(labels()).toBe('')
})
