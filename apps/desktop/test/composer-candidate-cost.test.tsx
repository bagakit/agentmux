// @vitest-environment happy-dom
import type { Editor } from '@tiptap/core'
import { act } from 'react'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { defineAgentProvider } from '../../../packages/core/src/agent-provider'
import { createCodexProvider } from '../../../packages/core/src/providers/codex'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { NewTabSurface } from '../src/renderer/src/components/NewTabSurface'
import { api } from '../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))

const dom = composerDOM()
afterAll(() => vi.unstubAllGlobals())
const options = () => document.querySelector('.composer__suggestions')?.textContent ?? ''
async function typeDraft(text: string) {
  const editor = (dom.editor() as HTMLElement & { editor: Editor }).editor
  await act(async () => {
    editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
    editor.commands.setTextSelection(text.length + 1)
  })
}

beforeEach(() => {
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue([])
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
})

it.each(['Session', 'Launcher'] as const)('typing in %s does not reread unchanged prompts or skill records without provider commands', async consumer => {
  const reads = { bodies: 0, descriptions: 0 }
  const shortcuts = Array.from({ length: 64 }, (_, i) => ({
    id: `prompt-${i}`, keyword: `brief${i}`, label: `Write brief ${i}`, get body() { reads.bodies++; return `Original prompt ${i}` }
  }))
  const skills = Array.from({ length: 64 }, (_, i) => ({
    name: `review${i}`, source: 'project' as const, path: fixturePath(`skills/review${i}/SKILL.md`),
    get description() { reads.descriptions++; return `Review changes ${i}` }
  }))
  const discover = vi.spyOn(api.ui, consumer === 'Session' ? 'listAgentSkills' : 'listWorkspaceSkills').mockResolvedValue(skills)
  useAppStore.setState({ config: { ...composerConfig, composerShortcuts: shortcuts }, providerCatalogsByHost: {} })
  if (consumer === 'Session') await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  else {
    vi.spyOn(useAppStore.getState(), 'prewarmTerminal').mockResolvedValue(undefined)
    vi.spyOn(useAppStore.getState(), 'releaseWarmTerminal').mockResolvedValue(undefined)
    vi.spyOn(useAppStore.getState(), 'detectExecutors').mockResolvedValue(undefined)
    useAppStore.setState({ tabs: { launcher: createWorkbenchTab('launcher', { regionId: 'region', kind: 'launcher', workspaceId: 'workspace' }) },
      activeWorkspaceId: 'workspace', agentComposerDrafts: { region: 'Launcher draft' } })
    await dom.render(<NewTabSurface tabGroupId="group" tabId="launcher" regionId="region" />)
    await dom.click('.agent-pick')
  }
  await typeDraft('/brief')
  await vi.waitFor(() => expect(options()).toContain('Write brief 0'))
  expect(discover).not.toHaveBeenCalled()
  await typeDraft('$rev')
  await vi.waitFor(() => expect(options()).toContain('Review changes 0'))
  expect(reads.bodies).toBeGreaterThanOrEqual(shortcuts.length)
  expect(reads.descriptions).toBeGreaterThanOrEqual(skills.length)
  reads.bodies = reads.descriptions = 0
  for (const text of ['$revi', '$revie', '$review', '$review5']) await typeDraft(text)
  expect(options()).toContain('Review changes 5')
  expect(options()).not.toContain('Review changes 0')
  expect(dom.draft(consumer === 'Session' ? 'agent-1' : 'region')).toBe('$review5')
  expect(discover).toHaveBeenCalledOnce()
  expect(reads).toEqual({ bodies: 0, descriptions: 0 })
})

it('tracks replacements and removal in the command tool and drops old skill choices on Session change', async () => {
  const provider = createCodexProvider(defineAgentProvider).catalog
  const catalog = (name: string) => [{ ...provider, composer: { skillRoots: [], commands: [{ text: '/' + name, description: name }] } }]
  const prompt = { id: 'brief', keyword: 'brief', label: 'First shortcut', body: 'Original prompt', providerId: provider.id }
  const original = { name: 'review', description: 'Original skill', source: 'project' as const, path: fixturePath('skills/review/SKILL.md') }
  let resolve!: (skills: typeof original[]) => void
  const skills = vi.spyOn(api.ui, 'listAgentSkills').mockResolvedValueOnce([original])
    .mockImplementationOnce(() => new Promise(done => { resolve = done })).mockResolvedValue([])
  useAppStore.setState({ sessions: [composerSession(), composerSession('agent-2')],
    providerCatalogsByHost: { local: catalog('before') }, config: { ...composerConfig, composerShortcuts: [prompt] } })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-tool--mode')
  const trigger = '[aria-label="Choose a command"]'
  await dom.click(trigger)
  const menu = () => document.querySelector('.search-choice[role="dialog"]')?.textContent ?? ''
  expect(menu()).toContain('/before')
  expect(menu()).toContain('First shortcut')
  await act(async () => useAppStore.setState({ providerCatalogsByHost: { local: catalog('after') } }))
  expect(menu()).toContain('/after')
  expect(menu()).not.toContain('/before')
  await act(async () => useAppStore.setState({ config: { ...composerConfig, composerShortcuts: [{ ...prompt, label: 'Updated shortcut' }] } }))
  expect(menu()).toContain('Updated shortcut')
  expect(menu()).not.toContain('First shortcut')
  await act(async () => useAppStore.setState({ providerCatalogsByHost: {}, config: composerConfig }))
  expect(dom.container.querySelector(trigger)).toBeNull()
  await typeDraft('$rev')
  await vi.waitFor(() => expect(options()).toContain('Original skill'))
  await dom.render(<AgentSessionComposer sessionId="agent-2" />)
  await typeDraft('$rev')
  expect(skills.mock.calls).toEqual([['local', 'agent-1'], ['local', 'agent-2']])
  expect(options()).not.toContain('Original skill')
  await act(async () => resolve([{ ...original, description: 'Current skill' }]))
  expect(options()).toContain('Current skill')
  await typeDraft('plain')
  await typeDraft('$rev')
  expect(skills).toHaveBeenLastCalledWith('local', 'agent-2')
  expect(skills).toHaveBeenCalledTimes(3)
  expect(options()).not.toContain('Current skill')
  expect(dom.draft()).toBe('$rev')
})
