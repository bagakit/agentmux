// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { recoveryObservations, reviewedRecoveryObservations } from '../scripts/fixtures/recovery-activity/observations'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

vi.mock('../src/renderer/src/components/settings/ToolkitScriptEditor', () => ({ default: () => <textarea /> }))

const dom = composerDOM()
const pane = () => dom.container.querySelector<HTMLElement>('[aria-label="Recovery activity"]')!
const mount = () => dom.render(<SettingsPanel onClose={() => {}} initialSection="continuity" />)
beforeEach(() => {
  useAppStore.setState({ config: structuredClone(composerConfig), loading: false, sessions: [
    { ...composerSession('conversation-runtime'), label: 'Runtime investigation' }
  ], mainSurface: 'workbench', detectExecutors: vi.fn(async () => {}), checkHost: vi.fn(async () => {}) })
})

it('shows live queue evidence, links a dependency to the original receipt and navigates without a recovery action', async () => {
  const activity = recoveryObservations()
  const read = vi.spyOn(api.hosts, 'recoveryActivity').mockResolvedValue({ activity, since: activity.coveredFrom - 1000 })
  const focus = vi.fn()
  useAppStore.setState({ revealFocusAgent: focus })
  const recover = vi.spyOn(api.sessions, 'recover')
  await mount()
  expect(read).toHaveBeenCalledWith('local', 'launch')
  expect(pane().textContent).toContain('Recovery is in progress')
  expect(pane().textContent).toContain('Earlier in this window is outside this Core’s observation.')
  expect(pane().textContent).toContain('Runtime investigation')
  expect(pane().textContent).toContain('Result unconfirmed')
  expect(pane().textContent).toContain('Automatic checks are paused.')
  expect(pane().textContent).toContain('Original conversation restored')
  const wait = '[aria-label="Recovery dependency wait heatmap"] button[aria-label^="Provider"][aria-label*="54 seconds"]'
  await dom.click(wait)
  expect(pane().querySelector(wait)?.getAttribute('aria-pressed')).toBe('true')
  expect(pane().querySelectorAll('.recovery-operation-row')).toHaveLength(1)
  expect(pane().querySelector('.recovery-operation-row')?.textContent).toContain('Checking original Session')
  await dom.click('.recovery-operation-row')
  expect(pane().querySelector('.recovery-receipt')?.textContent).toContain('recovery-conversation-tests')
  const open = pane().querySelector<HTMLButtonElement>('.recovery-receipt header button')!
  await act(async () => open.click())
  expect(focus).toHaveBeenCalledWith({ hostId: 'local', agentSessionId: 'conversation-tests' })
  expect(recover).not.toHaveBeenCalled()
})

it('preserves a stale observation with an explicit warning and keeps the Policy editor reachable', async () => {
  const activity = recoveryObservations()
  const read = vi.spyOn(api.hosts, 'recoveryActivity')
    .mockResolvedValueOnce({ activity, since: activity.coveredFrom }).mockRejectedValue(new Error('Host offline'))
  await mount()
  await dom.click('.recovery-activity-toolbar button')
  expect(pane().querySelector('[role="status"]')?.textContent).toContain('Showing the observation')
  expect(pane().textContent).toContain('Current progress is unconfirmed')
  await dom.click('[aria-label="Session recovery views"] button:last-child')
  expect(pane().closest<HTMLElement>('[data-settings-field="recoveryActivity"]')?.hidden).toBe(true)
  expect(dom.container.querySelector('[aria-label="Recovery wait"]')?.closest('[hidden]')).toBeNull()
  expect(read).toHaveBeenCalledTimes(2)
})

it('shows explicit unavailability when the original Host has never responded', async () => {
  vi.spyOn(api.hosts, 'recoveryActivity').mockRejectedValue(new Error('Host offline'))
  await mount()
  expect(pane().querySelector('[role="status"]')?.textContent).toContain('The original Host could not report recovery activity')
  expect(pane().querySelector('.recovery-live-counts')).toBeNull()
  expect(pane().querySelector('.recovery-activity-charts')).toBeNull()
})


it('keeps an ended Run, a pending verification and an unconfirmed frontend distinct', async () => {
  const activity = reviewedRecoveryObservations()
  vi.spyOn(api.hosts, 'recoveryActivity').mockResolvedValue({ activity, since: activity.coveredFrom })
  await mount()
  const results = pane().querySelector('[aria-label="Observed recovery outcomes"]')
  expect(results?.textContent).toContain('0 original Runs available')
  const rows = [...pane().querySelectorAll<HTMLButtonElement>('.recovery-operation-row')]
  const ended = rows.find(row => row.textContent?.includes('Original Run ended'))!
  expect(ended.textContent).toContain('No retry is scheduled')
  await act(async () => ended.click())
  expect(pane().querySelector('.recovery-waterfall')?.textContent).toContain('Original Run ended')
  const verification = rows.find(row => row.textContent?.includes('Run verification pending'))!
  expect(verification.textContent).toContain('The last observed Run state was running.')
  expect(verification.textContent).toContain('Eligible to check again')
  await act(async () => verification.click())
  expect(pane().querySelector('.recovery-receipt h3')?.textContent).toBe('Run verification pending')
  expect(pane().querySelector('.recovery-waterfall')?.textContent).toContain('Earlier Run continuation accepted')
  expect(pane().querySelector('.recovery-waterfall')?.textContent).toContain('earlier-release-run')
  const cancelled = rows.find(row => row.textContent?.includes('Cancelled'))!
  expect(cancelled.textContent).toContain('The earlier frontend reconnection is unconfirmed.')
})


it('retains an ended Run beside its unresolved frontend receipt and honors fresh context proof', async () => {
  const activity = recoveryObservations()
  const events = activity.events.map(event => {
    if (event.kind !== 'receipt') return event
    if (event.status === 'pending') return { ...event, action: 'frontend' as const, phase: 'settled' as const,
      supervisionReason: 'frontend-backend-ended', process: 'exited' as const }
    if (event.status === 'resumed') return { ...event, phase: 'settled' as const, supervisionReason: 'context-observed',
      contextConfirmed: true, hasError: true }
    return event
  })
  vi.spyOn(api.hosts, 'recoveryActivity').mockResolvedValue({ activity: { ...activity, events }, since: activity.coveredFrom })
  await mount()
  const rows = [...pane().querySelectorAll<HTMLButtonElement>('.recovery-operation-row')]
  const ended = rows.find(row => row.textContent?.includes('Original Run ended'))
  expect(ended).toBeDefined()
  expect(ended!.textContent).toContain('The earlier frontend reconnection remains unconfirmed.')
  expect(ended!.textContent).toContain('No retry is scheduled')
  await act(async () => ended!.click())
  expect(pane().querySelector('.recovery-waterfall')?.textContent).toContain('Original Run ended · receipt unconfirmed')
  expect(rows.some(row => row.textContent?.includes('Original conversation restored'))).toBe(true)
  expect(rows.some(row => row.textContent?.includes('Recovery unavailable'))).toBe(false)
})

it('resolves the nickname from the unique display of the original Host and Session', async () => {
  const original = composerSession('conversation-runtime')
  const local = { ...original, id: 'local-display' }
  const remote = { ...original, hostId: 'remote', control: { ...original.control, hostId: 'remote' } }
  useAppStore.setState({ sessions: [local, remote], agentNames: { [local.id]: 'Local name', [remote.id]: 'Remote name' } })
  const activity = recoveryObservations()
  vi.spyOn(api.hosts, 'recoveryActivity').mockResolvedValue({ activity, since: activity.coveredFrom })
  await mount()
  expect(pane().textContent).toContain('Local name')
  expect(pane().textContent).not.toContain('Remote name')
  await act(async () => { useAppStore.setState({ sessions: [local, remote, { ...local, id: 'another-display' }] }) })
  expect(pane().textContent).toContain('conversation-runtime')
  expect(pane().textContent).not.toContain('Local name')
})
