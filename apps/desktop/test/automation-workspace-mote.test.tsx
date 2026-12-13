// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { Row } from '@agentmux/automation'
import { automationHomeRef } from '@agentmux/core/continuous-progress-scheduler'
import { AutomationOverview } from '../src/renderer/src/components/automation/AutomationOverview'
import { contextRoute, selectedSubscription } from '../src/renderer/src/components/settings/context/ContextHome'
import * as local from '../src/renderer/src/components/settings/context/LocalMotePane'
import { api } from '../src/renderer/src/lib/api'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { useAppStore } from '../src/renderer/src/store'
import { directoryIdentity, homeZoneId } from '../src/shared/space-addresses'
import { customAgent, defaultAgent, moteConfig, moteTopics, scratchWorkspace, seedMoteWorkface } from './fixtures/mote-workface'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
function home(path: string) {
  const spaceId = directoryIdentity('local', path)
  const expectedResource = { hostId: 'local', workspaceId: scratchWorkspace.id, workspacePath: scratchWorkspace.path }
  const target = { spaceId, zoneId: homeZoneId(spaceId), expectedResource }
  return { target, name: 'Analyst', path, id: JSON.stringify(target), scheduleScope: spaceId, archived: false, issue: undefined }
}
const original = home(customAgent.workspacePath), neighbor = home(defaultAgent.workspacePath)
const homeRef = automationHomeRef(original.target.spaceId)
const subscriptionId = 'original-subscription'
const scheduleId = 'original-schedule'
const panel = () => document.querySelector<HTMLElement>('.automation-window__body')!

function rule(kind: 'event' | 'schedule', title: string): Row {
  const common = { hostId: 'local', homeRef, subscriptionId }
  return {
    ref: kind === 'schedule' ? { kind, hostId: 'local', scheduleId } : { ...common, kind, event: 'mention' },
    homeRef, target: { kind: 'mote', id: homeRef, label: homeRef }, title,
    state: 'active', basis: 'initial', origin: kind === 'schedule' ? 'manual' : 'subscription',
    actions: ['inspect', 'manage'], ruleLabel: kind === 'event' ? 'mention' : 'daily'
  }
}

async function open(kind: 'event' | 'schedule', remote = false, homes = [neighbor, original]) {
  seedMoteWorkface()
  if (remote) useAppStore.setState({
    config: { ...moteConfig, hosts: [...moteConfig.hosts, { id: 'other', kind: 'ssh', hostname: 'other', label: 'Other' }] },
    hostTransports: { other: { state: 'connected', transport: 'ssh', fallback: false, observedAt: 2, establishedAt: 1 } }
  })
  vi.spyOn(local, 'useLocalMoteHomes').mockImplementation(active => ({
    homes: active ? homes : [], retry: vi.fn(),
    directory: { topics: moteTopics, error: null, discoveryError: null, status: 'ready', complete: true, reading: false }
  }))
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  const read = vi.spyOn(api.automation, 'workspace').mockImplementation((async (host: string) => ({
    rows: [rule(kind, host + ' arrangement')], asOf: 1, coverage: []
  })) as typeof api.automation.workspace)
  const hooks = vi.fn()
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={hooks} />)
  const owner = remote ? 'other' : 'local'
  expect(read).toHaveBeenCalledWith(owner, 'automation.list', expect.objectContaining({ view: 'all' }))
  const row = dom.container.querySelector<HTMLButtonElement>('.aw-rule[title^="' + owner + ' arrangement"]')!
  expect(row.textContent).not.toContain(scratchWorkspace.path)
  if (remote) {
    expect(dom.container.querySelector('.aw-rule[title^="local arrangement"]')?.textContent).toContain(original.name)
    expect(row.textContent).not.toContain(original.name)
  } else if (homes.length === 2) expect(row.textContent).toContain(original.name)
  await act(async () => row.click())
  await dom.click('.aw-detail section button')
  expect(panel()).toBeTruthy()
  return hooks
}

it('opens the exact subscription in the original local Home despite a same-name neighbor', async () => {
  const hooks = await open('event')
  await act(async () => panel().querySelector('button')!.click())
  expect(hooks).toHaveBeenCalledOnce()
  const field = hooks.mock.calls[0]![0]
  expect(contextRoute(field)).toEqual({ target: original.target, subscriptionId })
  expect(selectedSubscription(field, neighbor.target)).toBeUndefined()
})

it.each(['remote', 'missing', 'ambiguous'])('offers no local event action for a %s Home', async mode => {
  const homes = mode === 'missing' ? [neighbor] : [neighbor, original]
  if (mode === 'ambiguous') homes.push({ ...original, id: 'alternate' })
  const hooks = await open('event', mode === 'remote', homes)
  expect(panel().querySelector('[role="status"]')?.textContent).toContain('unavailable')
  expect(panel().querySelector('button')).toBeNull()
  expect(hooks).not.toHaveBeenCalled()
})

it.each(['original', 'foreign', 'remote'])('checks the %s schedule against its owner and opaque Home before offering edits', async mode => {
  const remote = mode === 'remote'
  const mote = mode === 'foreign' ? neighbor.target : original.target
  const prompt = 'Instructions from ' + mode
  const inspect = vi.spyOn(api.schedule, 'inspect').mockResolvedValue({
    executionScope: 'connected-host',
    schedule: {
      loopId: scheduleId, hostId: 'local', agentSessionId: '', providerId: '', workspacePath: scratchWorkspace.path,
      intervalMs: 60000, everyMs: 60000, nextCheckAt: Date.now() + 60000, status: 'active', revision: 1, prompt,
      moteWork: { kind: 'internal', thread: 'shared', mote }
    }
  })
  const hooks = await open('schedule', remote)
  expect(inspect.mock.calls).toEqual([[{ scheduleId }, remote ? 'other' : undefined]])
  if (mode === 'foreign') {
    expect(panel().textContent).toContain('unconfirmed')
    expect(panel().textContent).not.toContain(prompt)
  } else expect(panel().textContent).toContain(prompt)
  const control = panel().querySelector<HTMLButtonElement>('.schedule-arrangement__toggle')
  if (mode === 'original') expect(control?.disabled).toBe(false)
  else expect(control).toBeNull()
  expect(hooks).not.toHaveBeenCalled()
})
