// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { fixture, NOW } from './fixtures/focus-history-public'
import { composerSession } from './helpers/composer-dom-fixture'
import { LauncherResumePicker } from '../src/renderer/src/components/LauncherResumePicker'
import { SessionPane } from '../src/renderer/src/components/SessionPane'
import { useAppStore } from '../src/renderer/src/store'

vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
vi.mock('../src/renderer/src/components/ActivityView', () => ({ ActivityView: () => null }))

const URL = 'https://original-review.example.test/'
const DRAFT = 'Keep editing the original draft'

async function coldHistory() {
  const h = await fixture([], 2, { native: false, retire: false, sourceHostId: 'local' })
  const { hostId } = h.reference
  const workspace = { id: 'original-review-workspace', name: 'Original workspace', hostId, path: h.directory, kind: 'folder' as const }
  const sessions = await Promise.all(Array.from({ length: 2 }, async (_, index) => {
    const id = `archived-${index}`, run = { runId: `not-controlled-${id}` }
    const session = { ...composerSession(id, 'claude'), label: `Original result ${index}`, hostId, workspacePath: h.directory,
      status: { state: 'done' as const, source: 'native-hook' as const, observedAt: NOW - index },
      processState: 'exited' as const, updatedAt: NOW - index, control: { kind: 'agent' as const, hostId, agentSessionId: id, run } }
    await h.store.applyTimelineMutation({ type: 'append', agentSessionId: id, item: {
      id: 'saved-result', agentSessionId: id, kind: 'assistant_message', status: 'complete', source: 'native-hook',
      title: 'Saved result', content: index === 0 ? `Original completed result ${URL}` : 'Another retained result',
      createdAt: NOW - index, updatedAt: NOW - index
    } })
    return session
  }))
  useAppStore.setState(state => ({ sessions, timelines: {}, agentComposerDrafts: { [sessions[0]!.id]: DRAFT },
    config: { ...state.config!, hosts: [{ id: hostId, kind: 'ssh', hostname: 'unused.invalid', label: 'Original Host' }], workspaces: [workspace] } }))
  return { ...h, workspace, original: sessions[0]!, other: sessions[1]! }
}

it('opened result Review reads its saved targets from the original source and retries only that history', async () => {
  const h = await coldHistory()
  const error = new Error('The original review history is temporarily unavailable')
  h.calls.timeline.mockRejectedValueOnce(error)
  await act(async () => h.root.render(<SessionPane sessionId={h.original.id} surfaceKind="agent" interactiveResize={false}
    visible readOnly linkOrigin={{ workspaceId: h.workspace.id, tabGroupId: 'original-review-group' }} />))
  expect(h.calls.timeline).not.toHaveBeenCalled()
  await h.click('Turn ended · Review Agent result')
  await h.wait(() => expect(h.element.querySelector('.session-result-review__details')?.textContent).toContain(error.message))
  expect(h.element.querySelector('.session-result-review__details')?.textContent).toContain('Continue in Session')
  await h.button('Retry history')
  await h.wait(() => expect(h.element.querySelector(`.session-result-review__details [title="${URL}"]`)).not.toBeNull())
  expect(h.calls.timeline.mock.calls.map(([control]) => control.agentSessionId)).toEqual([h.original.id, h.original.id])
  expect(useAppStore.getState().timelines[h.other.id]).toBeUndefined()
  expect(useAppStore.getState().agentComposerDrafts[h.original.id]).toBe(DRAFT)
})

it('Launcher Resume reads a selected captured-only result without preloading another saved Session', async () => {
  const h = await coldHistory()
  await act(async () => h.root.render(<LauncherResumePicker workspace={h.workspace} />))
  expect(h.calls.timeline).not.toHaveBeenCalled()
  await h.button('Resume')
  const details = () => document.querySelector('[aria-label="Selected Session details"]')
  await h.wait(() => expect(details()?.textContent).toContain(`Original completed result ${URL}`))
  expect(details()?.textContent).toContain('Captured conversation')
  expect([...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Resume Session')?.disabled).toBe(false)
  expect(h.calls.timeline.mock.calls.map(([control]) => control.agentSessionId)).toEqual([h.original.id])
  expect(useAppStore.getState().timelines[h.other.id]).toBeUndefined()

  const another = document.querySelector<HTMLButtonElement>(`[role="option"][data-resume-key="${h.other.id}"]`)
  expect(another).not.toBeNull()
  await act(async () => another!.click())
  await h.wait(() => expect(details()?.textContent).toContain('Another retained result'))
  expect(h.calls.timeline.mock.calls.map(([control]) => control.agentSessionId)).toEqual([h.original.id, h.other.id])
})
