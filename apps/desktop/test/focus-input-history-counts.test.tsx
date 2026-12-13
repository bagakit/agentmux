// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { FocusScanActions } from '../src/renderer/src/components/FocusScanActions'
import { api } from '../src/renderer/src/lib/api'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { useAppStore } from '../src/renderer/src/store'
import { focusScanAction } from './fixtures/focus-scan-actions'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()

it('counts the cards shown separately from all loaded inputs across pagination and filters', async () => {
  const history = vi.spyOn(api.search, 'query').mockResolvedValue({
    mode: 'history', query: '', scope: {}, hits: [], nextCursor: null, budgetBytes: 1024 * 1024,
    coverage: { complete: true, examined: 0, totalSources: 0, completedSources: 0, remainingSources: 0, unavailableCount: 0, unavailable: [] },
  })
  vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({ entries: [], nextCursor: null })
  useAppStore.setState({ agentComposerDrafts: Object.fromEntries(
    Array.from({ length: 40 }, (_, index) => ['draft-' + index, 'Independent draft ' + index]),
  ) })
  await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} />)
  await focusScanAction(dom.container, 'Input history')
  const dialog = document.querySelector<HTMLElement>('.focus-input-history')!
  const scope = () => dialog.querySelector('[role="status"]')?.textContent
  const cards = () => dialog.querySelectorAll('.focus-input-history__card').length

  expect(cards()).toBe(36)
  expect(scope()).toBe('36 shown · 40 loaded')
  const more = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'Show more loaded inputs')!
  await act(async () => more.click())
  expect(cards()).toBe(40)
  expect(scope()).toBe('40 shown · 40 loaded')

  await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="Confirmed"]')!.click())
  expect(cards()).toBe(0)
  expect(scope()).toBe('0 shown · 40 loaded')
  expect(history).toHaveBeenCalledOnce()
})

it('keeps the draft shortcut current across single-owner edits and complete replacements', async () => {
  const readOther = vi.fn(() => '')
  const original = { first: '', get other() { return readOther() } }
  useAppStore.setState({ agentComposerDrafts: original })
  await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} />)
  const shortcut = () => dom.container.querySelector('[aria-label="Drafts"]')
  expect(shortcut()).toBeNull()
  readOther.mockClear()
  const previous = useAppStore.getState()
  await act(async () => useAppStore.setState({ loading: !previous.loading }))
  expect(readOther).not.toHaveBeenCalled()
  const edit = (owner: string, text: string) => act(async () => useAppStore.getState().setAgentComposerDraft(owner, text))
  await edit('first', ' ')
  expect(shortcut()).not.toBeNull()
  expect(useAppStore.getState().agentComposerHistoryNavigation).toBe(previous.agentComposerHistoryNavigation)
  await edit('second', 'independent')
  await edit('first', '')
  expect(shortcut()).not.toBeNull()
  await act(async () => useAppStore.setState({ agentComposerDrafts: { restored: '' }, loading: previous.loading }))
  expect(shortcut()).toBeNull()
  expect(original.first).toBe('')
})

it('recovers a removed project draft in local history without routing it to an Agent or exposing the original address', async () => {
  vi.spyOn(api.search, 'query').mockResolvedValue({
    mode: 'history', query: '', scope: {}, hits: [], nextCursor: null, budgetBytes: 1024 * 1024,
    coverage: { complete: true, examined: 0, totalSources: 0, completedSources: 0, remainingSources: 0, unavailableCount: 0, unavailable: [] },
  })
  vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({ entries: [], nextCursor: null })
  useAppStore.setState({ agentComposerDrafts: {}, agentSteerQueues: {} })
  const original = useLauncherState.getState().drafts
  const key = 'focus-project:' + JSON.stringify(['host', 'gone', 'private-directory', 'zone', 'display', 'group'])
  const store = useLauncherState.getState()
  const prompt = 'Keep the notes after the checkout closes'
  store.setDraft(key, 'prompt', prompt)
  store.setDraft('focus-pending:["other"]', 'prompt', 'Pending project task')
  store.setDraft('some-tool', 'prompt', 'Private tool input')
  const saved = useLauncherState.getState().drafts
  try {
    await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} />)
    await dom.click('[aria-label="Drafts"]')
    const dialog = document.querySelector<HTMLElement>('.focus-input-history')!
    expect(dialog.querySelectorAll('.focus-input-history__card')).toHaveLength(2)
    expect(dialog.textContent).toContain(prompt)
    expect(dialog.textContent).toContain('Pending project task')
    expect(dialog.textContent).not.toContain('private-directory')
    expect(dialog.textContent).not.toContain('Private tool input')
    expect(dialog.querySelector('.focus-input-history__continue')).toBeNull()
    expect(useLauncherState.getState().drafts).toBe(saved)
  } finally {
    await act(async () => useLauncherState.setState({ drafts: original }))
  }
})
