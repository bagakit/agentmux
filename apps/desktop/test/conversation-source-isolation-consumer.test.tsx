import { fixtureEpoch as _followupFixtureEpoch } from "../../../test/fixture-values.mjs"
// @vitest-environment happy-dom
import { act } from 'react'
import { appendFile, writeFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { createClientUiRoot } from './helpers/client-ui-render'
import { activityReadingProps } from './helpers/activity-reading-props'
import { ActivityView } from '../src/renderer/src/components/ActivityView'
import { api } from '../src/renderer/src/lib/api'
import { inspectConversationConsumers } from '../src/renderer/src/lib/conversation-consumer-observation'
const closes: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
it.each(['watch', 'read'])('actual Activity keeps captured speech and the original native window after a %s detects replacement', async phase => {
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'retained-native', sessionId: 'native-main', message: { role: 'user', content: 'Original retained native speech' } }]))
  closes.push(f.close)
  const port = await desktopConversationReadBridge(f, closes)
  const changes = vi.mocked(api.conversation.readConversationChanges)
  const replace = () => writeFile(f.path, jsonl([{ type: 'user', uuid: 'replacement', sessionId: 'native-main', message: { role: 'user', content: 'Unaccepted replacement bytes' } }]))
  const sample = () => inspectConversationConsumers({ hostId: 'local', agentSessionId: f.session.agentSessionId }).consumers[0]
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  const host = document.createElement('div'); document.body.append(host); const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  const wait = (check: () => void) => vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) }); check() }, { timeout: 7000 })
  await act(async () => root.render(<ActivityView {...activityReadingProps({ control: { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }, workspaceRoot: f.root })} />))
  await wait(() => {
    expect(host.textContent).toContain('Original retained native speech')
    // Let the first read/watch handoff finish before faulting either channel.
    const initial = sample()
    expect(changes.mock.calls.length).toBeGreaterThan(0)
    expect(initial).toMatchObject({ inFlight: false, dirty: false, watch: { bound: true, binding: false } })
    expect(initial?.accepted?.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual(expect.arrayContaining(['captured', 'native']))
  })
  const failedRead = () => sample()?.accepted?.coverage.some(source => source.source.kind === 'native' && source.current === 'unavailable' &&
    source.gaps.some(gap => gap.code === 'AGENT_SESSION_HISTORY_SOURCE_CHANGED'))
  if (phase === 'watch') {
    await replace()
    await wait(() => expect(sample()?.observationError?.code).toBe('AGENT_SESSION_HISTORY_SOURCE_CHANGED'))
  } else {
    // Switch the physical file between the native invalidation and its exact read.
    let replaced = false
    changes.mockImplementation(async (input, options) => {
      if (!replaced && input.source?.kind === 'native') { replaced = true; await replace() }
      return port.readConversationChanges(input, options)
    })
    await appendFile(f.path, jsonl([{ type: 'user', uuid: 'wake', sessionId: 'native-main', message: { role: 'user', content: 'Wake this native reader' } }]))
    await wait(() => expect(failedRead()).toBe(true))
  }
  await Reflect.get(f.client, 'persistAndPublishTimeline').call(f.client, { type: 'append', agentSessionId: f.session.agentSessionId,
    item: { id: 'captured-progress', agentSessionId: f.session.agentSessionId, kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Independent captured speech', content: 'Readable independent captured speech', createdAt: _followupFixtureEpoch(0, 0, 1), updatedAt: _followupFixtureEpoch(0, 0, 1) } })
  await wait(() => { expect(host.textContent).toContain('Readable independent captured speech'); expect(host.textContent).toContain('Original retained native speech') })
  expect(failedRead()).toBe(phase === 'read')
  const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  if (phase === 'read') {
    const original = sample()?.accepted?.checkpoint.frontier.cuts.find(cut => cut.kind === 'native')
    const before = changes.mock.calls.length
    expect(button('Retry reading')?.disabled).toBe(false)
    await act(async () => button('Retry reading')!.click())
    await wait(() => {
      const retry = changes.mock.calls.slice(before).find(([input]) => input.source?.kind === 'native')
      expect(retry, 'Retry must issue the original native read').toBeDefined()
      expect(retry![0].checkpoint.frontier.cuts).toContainEqual(original)
      expect(sample()?.inFlight).toBe(false)
      expect(failedRead()).toBe(true)
    })
    await act(async () => button('View service notice: Conversation reading interrupted')!.click())
  } else expect(sample()?.observationError?.code).toBe('AGENT_SESSION_HISTORY_SOURCE_CHANGED')
  const open = phase === 'watch' ? button('Open current source') : [...host.querySelectorAll('button')].find(node => node.textContent === '读取当前记录')
  expect(open?.disabled).toBe(false)
  expect(host.textContent).not.toContain('Unaccepted replacement bytes')
  await act(async () => open!.click())
  await wait(() => {
    expect(host.textContent).toContain('Unaccepted replacement bytes')
    expect(host.textContent).toContain('Readable independent captured speech')
    expect(host.textContent).not.toContain('Original retained native speech')
  })
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})
