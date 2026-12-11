// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { expandSemanticReferences } from '@agentmux/client-ui/composer-semantic-reference'
import { createCodexProvider } from '../../../packages/core/src/providers/codex'
import { defineAgentProvider } from '../../../packages/core/src/agent-provider'
import { NewTabSurface } from '../src/renderer/src/components/NewTabSurface'
import { useAppStore } from '../src/renderer/src/store'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const skill = { name: 'review', description: 'Review changes', path: fixturePath('skills/review/SKILL.md'), source: 'project' as const, version: '2.4.1' }
const menu = () => document.querySelector<HTMLElement>('.search-choice[role="dialog"]')!
const choice = () => menu().querySelector<HTMLButtonElement>('button[data-choice]')
async function mount() {
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-tool--mode')
}
async function mountLauncher() {
  vi.spyOn(useAppStore.getState(), 'prewarmTerminal').mockResolvedValue(undefined)
  vi.spyOn(useAppStore.getState(), 'releaseWarmTerminal').mockResolvedValue(undefined)
  vi.spyOn(useAppStore.getState(), 'detectExecutors').mockResolvedValue(undefined)
  useAppStore.setState({
    tabs: { launcher: createWorkbenchTab('launcher', { regionId: 'region', kind: 'launcher', workspaceId: 'workspace' }) },
    activeWorkspaceId: 'workspace', agentComposerDrafts: { region: 'Launcher draft' },
    providerCatalog: [createCodexProvider(defineAgentProvider).catalog]
  })
  await dom.render(<NewTabSurface tabGroupId="group" tabId="launcher" regionId="region" />)
  const executor = [...dom.container.querySelectorAll<HTMLButtonElement>('.agent-pick')].find(button => button.textContent?.includes('Codex'))!
  await act(async () => executor.click())
}
async function open() {
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[aria-label="Choose a skill"]')!.click())
  await vi.waitFor(() => expect(menu()).not.toBeNull())
}
async function close() {
  await act(async () => menu().querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  await vi.waitFor(() => expect(menu()).toBeNull())
}

it.each(['Session', 'Launcher'] as const)('keeps the original selectable skill during a pending or failed same-source refresh in %s', async consumer => {
  let reject!: (error: Error) => void
  const discover = vi.spyOn(api.ui, consumer === 'Session' ? 'listAgentSkills' : 'listWorkspaceSkills').mockResolvedValueOnce([skill])
    .mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
    .mockRejectedValueOnce(new Error('Skill refresh still unavailable'))
    .mockResolvedValueOnce([])
  const send = vi.spyOn(api.sessions, 'write')
  if (consumer === 'Session') await mount()
  else await mountLauncher()
  const draftKey = consumer === 'Session' ? 'agent-1' : 'region'
  const draft = dom.draft(draftKey)
  await open()
  expect(choice()?.querySelector('small')?.textContent).toBe('Review changes · Project · Version 2.4.1 · ' + skill.path)
  await close()
  await open()
  expect(choice(), 'previously read skill while the same source refreshes').not.toBeNull()
  expect(menu().textContent).toContain('Refreshing skills…')
  expect(choice()?.textContent).toContain(skill.name)
  await act(async () => reject(new Error('Directory unavailable')))
  expect(menu().textContent).toContain('Showing previously read skills. Directory unavailable')
  expect(document.querySelector('.composer-feedback .message-delivery-failure')).toBeNull()
  expect(dom.draft(draftKey)).toBe(draft)
  expect(choice()?.disabled).toBe(false)
  await act(async () => choice()!.click())
  expect(expandSemanticReferences(dom.draft(draftKey)!)).toContain('@' + skill.path)
  expect(send).not.toHaveBeenCalled()
  await open()
  expect(menu().textContent).toContain('Skill refresh still unavailable')
  const retry = menu().querySelector<HTMLButtonElement>('button[aria-label="Retry skill refresh"]')!
  await act(async () => retry.click())
  expect(menu().textContent).not.toContain('Skill refresh still unavailable')
  expect(menu().textContent).toContain('No skills found')
  expect(choice()).toBeNull()
  const originalTarget = consumer === 'Session' ? ['local', 'agent-1'] : ['workspace', expect.objectContaining({ hostId: 'local', providerId: 'codex', executorId: 'codex' })]
  expect(discover.mock.calls).toEqual([originalTarget, originalTarget, originalTarget, originalTarget])
})

it('preserves separate Capture feedback while the known skill directory retries', async () => {
  vi.spyOn(api.ui, 'listAgentSkills').mockResolvedValueOnce([skill])
    .mockRejectedValueOnce(new Error('Directory unavailable')).mockResolvedValueOnce([skill])
  vi.spyOn(api.ui, 'captureScreenshot').mockRejectedValueOnce(new Error('Capture unavailable'))
  await mount()
  await open()
  await close()
  await dom.click('[aria-label="Capture a screen region"]')
  const feedback = () => document.querySelector('.composer-mailbox .composer-notice, .composer-feedback')
  expect(feedback()?.textContent).toContain('Capture unavailable')
  await open()
  expect(menu().textContent).toContain('Directory unavailable')
  expect(feedback()?.textContent).toContain('Capture unavailable')
  await act(async () => menu().querySelector<HTMLButtonElement>('button[aria-label="Retry skill refresh"]')!.click())
  expect(choice()?.textContent).toContain(skill.name)
  expect(feedback()?.textContent).toContain('Capture unavailable')
})

it('shows a first discovery failure and retries through the original Session on next open', async () => {
  vi.spyOn(api.ui, 'listAgentSkills').mockRejectedValueOnce(new Error('discovery boom'))
    .mockResolvedValueOnce([{ name: skill.name, path: skill.path, description: '', source: 'user' }])
  await mount()
  await open()
  expect(menu().textContent).toContain('discovery boom')
  expect(choice()).toBeNull()
  await close()
  await open()
  expect(choice()?.querySelector('small')?.textContent).toBe('User · ' + skill.path)
  expect(menu().textContent).not.toContain('discovery boom')
})
