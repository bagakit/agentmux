// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { FocusScanActions } from '../src/renderer/src/components/FocusScanActions'
import { api } from '../src/renderer/src/lib/api'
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
