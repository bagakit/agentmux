import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { GeneralSettingsPane } from '../src/renderer/src/components/settings/GeneralSettingsPane'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
beforeEach(() => vi.restoreAllMocks())
const button = () => dom.container.querySelector<HTMLButtonElement>('.settings-diagnostics button')!

it('renders requested, absent and original check failure without claiming health or visible Finder', async () => {
  const reveal = vi.spyOn(api.ui, 'revealCrashLog')
  await dom.render(<GeneralSettingsPane copyPathsAsAbsolute={false} onSave={async () => {}} />)
  expect(dom.container.textContent).toContain('never uploaded')
  expect(dom.container.textContent).toContain('private key contents are never stored')
  expect(dom.container.textContent).not.toContain('Remote AgentMux Runs are not supported yet')
  expect(dom.container.querySelector('.settings-crash-log-status')).toBeNull()
  reveal.mockResolvedValueOnce({ path: _hygiene_fixturePath("private/owned/log"), outcome: 'requested' })
  await act(async () => button().click())
  expect(dom.container.querySelector('.settings-crash-log-status')?.textContent).toBe('Requested in your file manager./private/owned/log')
  reveal.mockResolvedValueOnce({ path: _hygiene_fixturePath("private/owned/absent"), outcome: 'absent' })
  await act(async () => button().click())
  expect(dom.container.querySelector('.settings-crash-log-status')?.textContent).toContain('No crash log file exists at this path.')
  expect(dom.container.textContent).not.toContain('No crashes recorded')
  reveal.mockResolvedValueOnce({ path: _hygiene_fixturePath("private/owned/restricted"), outcome: 'check-failed', cause: { code: 'EACCES', message: 'Original inaccessible evidence' } })
  await act(async () => button().click())
  expect(dom.container.querySelector('.settings-crash-log-status')?.textContent).toContain('EACCES · Original inaccessible evidence')
  expect(dom.container.querySelector('.settings-crash-log-status code')?.textContent).toBe(_hygiene_fixturePath("private/owned/restricted"))
  expect(dom.container.textContent).toContain('never uploaded')
  expect(dom.container.textContent).not.toContain('Opened')
  expect(reveal).toHaveBeenCalledTimes(3)
})

it('keeps the explicit action pending and gives an original IPC failure without inventing a path', async () => {
  let reject!: (error: Error) => void
  vi.spyOn(api.ui, 'revealCrashLog').mockReturnValue(new Promise((_, fail) => { reject = fail }))
  await dom.render(<GeneralSettingsPane copyPathsAsAbsolute={false} onSave={async () => {}} />)
  await act(async () => button().click())
  expect(button().disabled).toBe(true)
  expect(button().textContent).toBe('Requesting…')
  await act(async () => reject(Object.assign(new Error('Original IPC unavailable'), { code: 'CONTROL_UNAVAILABLE' })))
  expect(button().disabled).toBe(false)
  expect(dom.container.querySelector('.settings-crash-log-status')?.textContent).toContain('CONTROL_UNAVAILABLE · Original IPC unavailable')
  expect(dom.container.querySelector('.settings-crash-log-status code')).toBeNull()
})

it('keeps independent version sources visible and ignores a superseded refresh', async () => {
  const stamp = { appVersion: '1.2.3', package: null, renderer: null }
  let release!: () => void
  vi.spyOn(api.ui, 'readLoadedIdentity').mockResolvedValueOnce(stamp)
    .mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({ ...stamp, appVersion: 'stale' }) }))
    .mockResolvedValueOnce({ ...stamp, appVersion: '2.0.0' })
  vi.spyOn(api.spatial, 'owner').mockRejectedValue(new Error('Offline'))
  vi.spyOn(api.ui, 'readRuntimeVersion').mockResolvedValue({ image: 'unknown', bundled: null, startup: 'unknown' })
  await dom.render(<GeneralSettingsPane active copyPathsAsAbsolute={false} onSave={vi.fn()} />)
  expect(dom.container.textContent).toContain('~/project')
  await dom.click('[name="copyPathsAsAbsolute"]')
  expect(dom.container.textContent).toContain('/Users/example/project')
  await dom.click('[aria-label="Refresh versions"]')
  expect(dom.container.textContent).toContain('1.2.3')
  expect(dom.container.textContent).toContain('Last observed')
  await dom.click('[aria-label="Refresh versions"]')
  await act(async () => release())
  expect(dom.container.textContent).toContain('2.0.0')
  expect(dom.container.textContent).not.toContain('stale')
})
