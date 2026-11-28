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

async function activity() {
  const originalBytes = jsonl([{ type: 'user', uuid: 'retained-native', sessionId: 'native-main', message: { role: 'user', content: 'Original retained native speech' } }])
  const f = await nativeHistoryFixture('claude', originalBytes)
  closes.push(f.close)
  const port = await desktopConversationReadBridge(f, closes)
  const changes = vi.mocked(api.conversation.readConversationChanges)
  const replace = () => writeFile(f.path, jsonl([{ type: 'user', uuid: 'replacement', sessionId: 'native-main', message: { role: 'user', content: 'Unaccepted replacement bytes' } }]))
  const sample = () => inspectConversationConsumers({ hostId: 'local', agentSessionId: f.session.agentSessionId }).consumers[0]
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  const host = document.createElement('div'); document.body.append(host); const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove(); window.getSelection()?.removeAllRanges() })
  const wait = (check: () => void) => vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) }); check() }, { timeout: 7000 })
  const render = (visible = true) => act(async () => root.render(<ActivityView {...activityReadingProps({ visible, control: { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }, workspaceRoot: f.root })} />))
  const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  const appendCaptured = () => Reflect.get(f.client, 'persistAndPublishTimeline').call(f.client, { type: 'append', agentSessionId: f.session.agentSessionId,
    item: { id: 'captured-progress', agentSessionId: f.session.agentSessionId, kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Independent captured speech', content: 'Readable independent captured speech', createdAt: _followupFixtureEpoch(0, 0, 1), updatedAt: _followupFixtureEpoch(0, 0, 1) } })
  const ready = () => wait(() => {
    expect(host.textContent).toContain('Original retained native speech')
    // Let the first read/watch handoff finish before faulting either channel.
    const initial = sample()
    expect(changes.mock.calls.length).toBeGreaterThan(0)
    expect(initial).toMatchObject({ inFlight: false, dirty: false, watch: { bound: true, binding: false } })
    expect(initial?.accepted?.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual(expect.arrayContaining(['captured', 'native']))
  })
  const switched = (originalWindow: string) => wait(() => {
    expect(sample()?.accepted?.id).not.toBe(originalWindow)
    expect(sample()?.observationError).toBeNull()
    expect(host.textContent).toContain('Unaccepted replacement bytes')
    expect(host.textContent).toContain('Readable independent captured speech')
    expect(host.textContent).not.toContain('Original retained native speech')
  })
  const untouched = () => expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
  const writerExited = () => {
    const { agentSessionId, run } = f.session
    f.client['publisher'].publish({ type: 'process-state', agentSessionId, run, state: 'exited', pid: 1,
      evidence: { source: 'run-process', run, observedAt: _followupFixtureEpoch(0, 0, 2) } })
  }
  const expectLive = async (id: string) => {
    await wait(() => expect(sample()).toMatchObject({ observationError: null, sourceError: null, inFlight: false, dirty: false,
      accepted: { id }, watch: { bound: true, binding: false } }))
    // An aggregate handle can stay bound after the native file watcher closed.
    await appendFile(f.path, jsonl([{ type: 'user', uuid: 'delayed', sessionId: 'native-main', message: { role: 'user', content: 'Native-only append after recovery' } }]))
    await wait(() => {
      expect(host.textContent).toContain('Native-only append after recovery')
      expect(sample()).toMatchObject({ observationError: null, sourceError: null, accepted: { id } })
    })
    untouched()
  }
  return { f, host, port, changes, sample, render, ready, wait, replace, originalBytes, appendCaptured, button, switched, untouched, writerExited, expectLive }
}

it.each(['watch', 'read'])('actual Activity keeps captured speech and the original native window after a %s detects replacement', async phase => {
  const { f, host, port, changes, sample, render, ready, wait, replace, appendCaptured, button, switched, untouched } = await activity()
  await render()
  await ready()
  const failedRead = () => sample()?.accepted?.coverage.some(source => source.source.kind === 'native' && source.current === 'unavailable' &&
    source.gaps.some(gap => gap.code === 'AGENT_SESSION_HISTORY_SOURCE_CHANGED'))
  const originalWindow = sample()!.accepted!.id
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
  await appendCaptured()
  await wait(() => { expect(host.textContent).toContain('Readable independent captured speech'); expect(host.textContent).toContain('Original retained native speech') })
  expect(failedRead()).toBe(phase === 'read')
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
  await switched(originalWindow)
  untouched()
})

it.each(['handoff', 'restore'])('actual Activity preserves a source failure across same-window %s until confirmed', async phase => {
  const { f, host, port, changes, sample, render, wait, replace, originalBytes, appendCaptured, button, switched, untouched } = await activity()
  const first = Promise.withResolvers<void>(), deliver = Promise.withResolvers<void>(), catchUp = Promise.withResolvers<void>()
  // Return a real but older successful read after the original watcher reports
  // replacement. Keep subsequent full catch-up separate from captured progress.
  changes.mockImplementationOnce(async (...args) => {
    const page = await port.readConversationChanges(...args)
    first.resolve(); await deliver.promise
    return page
  }).mockImplementation(async (input, options) => {
    if (input.source?.kind !== 'captured') await catchUp.promise
    return port.readConversationChanges(input, options)
  })
  closes.push(() => { deliver.resolve(); catchUp.resolve() })
  await render()
  await first.promise
  await wait(() => expect(sample()?.watch.bound).toBe(true))
  const originalWindow = sample()!.accepted!.id
  await replace()
  await wait(() => expect(sample()?.observationError?.code).toBe('AGENT_SESSION_HISTORY_SOURCE_CHANGED'))
  if (phase === 'restore') await writeFile(f.path, originalBytes)
  deliver.resolve()
  await wait(() => {
    expect(vi.mocked(api.conversation.observeConversation).mock.calls.filter(([input]) => input.view)).toHaveLength(2)
    expect(sample()?.watch).toMatchObject({ windowId: originalWindow, bound: true, binding: false, unavailable: 1 })
  })
  const body = [...host.querySelectorAll('.log-turn__text')].find(node => node.textContent === 'Original retained native speech')!
  const range = document.createRange(); range.selectNodeContents(body); window.getSelection()!.addRange(range)
  await appendCaptured()
  await wait(() => {
    expect(changes.mock.calls.some(([input]) => input.source?.kind === 'captured')).toBe(true)
    expect(sample()?.held || host.textContent?.includes('Readable independent captured speech')).toBe(true)
  })
  expect(window.getSelection()!.toString()).toBe('Original retained native speech')
  expect(host.contains(window.getSelection()!.anchorNode)).toBe(true)
  await act(async () => { window.getSelection()!.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })
  await wait(() => { expect(host.textContent).toContain('Readable independent captured speech'); expect(host.textContent).toContain('Original retained native speech') })
  expect(sample()?.accepted?.coverage.find(row => row.source.kind === 'native')?.current).toBe('partial')
  expect(sample()).toMatchObject({ sourceError: null, accepted: { id: originalWindow } })
  expect(sample()?.observationError?.code).toBe('AGENT_SESSION_HISTORY_SOURCE_CHANGED')
  const open = button('Open current source')
  expect(open?.disabled).toBe(false)
  expect(host.textContent).not.toContain('Unaccepted replacement bytes')
  if (phase === 'restore') {
    await appendFile(f.path, jsonl([{ type: 'user', uuid: 'restored', sessionId: 'native-main', message: { role: 'user', content: 'Original source progressed' } }]))
    await wait(() => expect(changes.mock.calls.some(([input]) => input.source?.kind === 'native')).toBe(true))
    expect(sample()?.observationError?.code).toBe('AGENT_SESSION_HISTORY_SOURCE_CHANGED')
    catchUp.resolve()
    await wait(() => {
      expect(host.textContent).toContain('Original source progressed')
      expect(host.textContent).toContain('Original retained native speech')
      expect(sample()).toMatchObject({ observationError: null, sourceError: null, accepted: { id: originalWindow } })
    })
  } else {
    await act(async () => open!.click())
    catchUp.resolve()
    await switched(originalWindow)
  }
  untouched()
})

it('writer exit wakes source recovery but an unchanged read also needs live native observation', async () => {
  const { f, port, changes, sample, render, ready, wait, replace, originalBytes, writerExited, expectLive } = await activity()
  await render()
  await ready()
  const original = sample()!.accepted!
  await replace()
  await wait(() => expect(sample()?.observationError?.code).toBe('AGENT_SESSION_HISTORY_SOURCE_CHANGED'))
  const release = Promise.withResolvers<void>()
  closes.push(release.resolve)
  let receipt: string | undefined
  changes.mockImplementationOnce(async (input, options) => {
    const page = await port.readConversationChanges(input, options)
    receipt = page.update
    await release.promise
    return page
  })
  await writeFile(f.path, originalBytes)
  writerExited()
  await wait(() => expect(receipt).toBe('unchanged'))
  expect(changes.mock.calls.at(-1)![0].source?.kind).toBe('native')
  expect(sample()?.observationError?.code).toBe('AGENT_SESSION_HISTORY_SOURCE_CHANGED')
  release.resolve()
  await wait(() => expect(sample()).toMatchObject({ observationError: null, sourceError: null, accepted: { id: original.id, revision: original.revision } }))
  await expectLive(original.id)
})

it('resuming the same window confirms the restored original and observes later appends', async () => {
  const { f, host, sample, render, ready, wait, replace, originalBytes, expectLive } = await activity()
  await render()
  await ready()
  const original = sample()!.accepted!
  await replace()
  await wait(() => expect(sample()?.observationError?.code).toBe('AGENT_SESSION_HISTORY_SOURCE_CHANGED'))
  await render(false)
  await writeFile(f.path, originalBytes + jsonl([{ type: 'user', uuid: 'hidden', sessionId: 'native-main', message: { role: 'user', content: 'Added while hidden' } }]))
  await render(true)
  await wait(() => expect(host.textContent).toContain('Added while hidden'))
  await expectLive(original.id)
})

it('a writer exit cannot repair an ended observer, and retry restores native-only updates', async () => {
  const { f, changes, sample, render, ready, wait, button, writerExited, expectLive } = await activity()
  const native = f.client['watchSessionHistory'].bind(f.client)
  const watch = vi.fn<typeof native>(native)
  f.client['watchSessionHistory'] = watch
  closes.push(() => { Reflect.deleteProperty(f.client, 'watchSessionHistory') })
  await render()
  await ready()
  const original = sample()!.accepted!
  const active = watch.mock.calls.findLastIndex(args => args[3])
  const handle = await watch.mock.results[active]!.value
  handle.dispose()
  await wait(() => expect(sample()?.observationError?.code).toBe('AGENT_SESSION_HISTORY_OBSERVATION_UNAVAILABLE'))
  const before = changes.mock.calls.length
  writerExited()
  await wait(() => {
    expect(changes.mock.calls.slice(before).some(([input]) => input.source?.kind === 'native')).toBe(true)
    expect(sample()).toMatchObject({ inFlight: false, dirty: false })
  })
  expect(sample()?.observationError?.code).toBe('AGENT_SESSION_HISTORY_OBSERVATION_UNAVAILABLE')
  await act(async () => button('Recheck live updates')!.click())
  await expectLive(original.id)
})
