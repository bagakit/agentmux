// @vitest-environment happy-dom
import { act } from 'react'
import { writeFile } from 'node:fs/promises'
import { fixtureIso as _hygiene_fixtureIso } from '../../../test/fixture-values.mjs'
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { SessionPane } from '../src/renderer/src/components/SessionPane'

vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
vi.mock('../src/renderer/src/components/SessionResultReview', () => ({ SessionResultReview: () => null }))

const agentSessionId = 'agent-1'
const nativeSessionId = 'original-loaded-prose'
const repeated = 'The finished report preserves the original item IDs and includes the verification totals from the dry run. The import touched four catalog entries and left the two archived entries unchanged. I saved the comparison table with the handoff so the next reviewer can reproduce the result before approving the migration.'
const prompt = 'Review the catalog import against the source records, then preserve the existing IDs in the migration plan. Please report any field that would change unexpectedly and include a brief handoff with the exact validation command so someone else can rerun it.'
const captureReply = 'The second review confirmed that the archived records still open with their original labels. I reran the comparison against a fresh copy of the catalog and got the same four expected changes. The saved handoff includes the command, the short output and the rollback checkpoint.'
const systemThought = 'PRIVATE PROCESS REASONING '.repeat(45)
const toolOutput = 'PRIVATE TOOL PAYLOAD '.repeat(40)
const hidden = 'HIDDEN MESSAGE BODY '.repeat(24)
const audit = 'Both archived labels match the source catalog. All four changed records kept their identifiers, and the import produced no duplicate rows. We restored the backup in a separate folder and verified that the original reports still open. The handoff includes the comparison table, the restore command and a list of the four edited records.'
const draft = 'Unsaved and separate from the record view.'
const origin = { workspaceId: 'workspace', tabGroupId: 'group', tabId: 'tab', regionId: 'region' }
const dom = composerDOM()
const closes: Array<() => unknown | Promise<unknown>> = []
let fixture: Awaited<ReturnType<typeof nativeHistoryFixture>> | undefined

function row(id: string): HTMLElement {
  return dom.container.querySelector<HTMLElement>(`[data-native-record-id="${id}"] .log-turn[data-conversation-item-ref]`)!
}

function card() {
  return dom.container.querySelector<HTMLDivElement>('.composer__context-card')!
}

function dispatchToggle(element: HTMLElement, newState: 'open' | 'closed') {
  const event = new Event('toggle')
  Object.defineProperty(event, 'newState', { value: newState })
  element.dispatchEvent(event)
}

async function toggleCard(newState: 'open' | 'closed') {
  const element = card()
  Object.defineProperty(element, 'hidePopover', { configurable: true, value: () => dispatchToggle(element, 'closed') })
  await act(async () => dispatchToggle(element, newState))
}

async function mount() {
  await dom.render(<SessionPane sessionId={agentSessionId} surfaceKind="agent" visible interactiveResize={false} linkOrigin={origin} />)
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(row('reply-two')).toBeTruthy()
    expect(row('reply-two').textContent).toContain(process.env.AGENTMUX_LOADED_PROSE_CAPTURE_INPUTS ? 'The second review confirmed' : repeated)
  })
}

function inspectedProse(walker: MockInstance<Document['createTreeWalker']>) {
  return walker.mock.calls.filter(([node]) => node instanceof HTMLElement && node.classList.contains('log-turn__text')).length
}

function operationCounts() {
  return {
    reads: vi.mocked(api.conversation.readAgentConversation).mock.calls.length,
    changes: vi.mocked(api.conversation.readConversationChanges).mock.calls.length,
    observations: vi.mocked(api.conversation.observeConversation).mock.calls.length
  }
}
const disclosure = '.context-loaded-prose__toggle'
const results = () => Array.from(card().querySelectorAll<HTMLButtonElement>('.context-loaded-prose__row'))

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, 540, this.classList.contains('activity-feed') ? 450 : 20)
  })
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {})
  const entry = (uuid: string, type: 'user' | 'assistant', content: unknown) =>
    ({ sessionId: nativeSessionId, uuid, type, message: { role: type, content },
      timestamp: _hygiene_fixtureIso((20_780 * 86_400 + 38_000 + ['rich-record', 'input', 'reply-one', 'reply-two', 'hidden-record', 'short-answer'].indexOf(uuid) * 140) * 1_000) })
  const text = (value: string) => ({ type: 'text', text: value })
  const rich = 'Implementation appendix with representative validation code.\n\n' +
    '```ts\n' + Array.from({ length: 420 }, (_, index) => `const item${index} = values.filter(value => Boolean(value));`).join('\n') +
    '\n```\n\n' + Array.from({ length: 400 }, (_, index) => `Follow **constraint ${index}** and verify _the result_.`).join(' ')
  const captureInputs = process.env.AGENTMUX_LOADED_PROSE_CAPTURE_INPUTS
  fixture = await nativeHistoryFixture('claude', jsonl([
    ...(process.env.AGENTMUX_LOADED_PROSE_CAPTURE_INPUTS ? [entry('rich-record', 'assistant', [text(rich)])] : []),
    entry('input', 'user', prompt),
    entry('reply-one', 'assistant', [text(repeated), { type: 'thinking', thinking: systemThought }, { type: 'tool_use', id: 'tool', name: 'Read', input: { payload: toolOutput } }]),
    entry('reply-two', 'assistant', [text(captureInputs
      ? captureReply
      : repeated)]),
    entry('hidden-record', 'assistant', [text(hidden)]),
    entry('short-answer', 'assistant', [text(`**Ready for review.**\n\n<details>\n<summary>Check archived labels</summary>\n\n${audit}\n\n</details>`)])
  ]), { agentSessionId, nativeSessionId })
  closes.push(fixture.close)
  const bridge = await desktopConversationReadBridge(fixture, closes)
  if (captureInputs) {
    vi.mocked(api.conversation.readAgentConversation).mockImplementation(async (...args) => {
      const response = await bridge.readAgentConversation(...args)
      if (!args[0].view && !args[0].record && !args[0].cursor) await writeFile(captureInputs, JSON.stringify(response) + '\n')
      return response
    })
  }
  const session = composerSession(agentSessionId, 'claude')
  useAppStore.setState({ sessions: [{ ...session, workspacePath: fixture.root, nativeHandle: fixture.session.nativeHandle,
    control: { ...session.control, run: fixture.session.run },
    turnUsage: { inputTokens: 50, outputTokens: 16, totalTokens: 66, observedAt: 100, context: { usedTokens: 150, capacityTokens: 600 } } }],
    viewModes: { [agentSessionId]: 'activity' }, agentComposerDrafts: { [agentSessionId]: draft },
    pendingAgentLaunches: {}, recoveryCandidates: [], runtimeOwnershipWarnings: [], timelines: {} })
})

afterEach(async () => {
  try {
    await dom.render(null)
    if (fixture) {
      expect(fixture.controls.map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
      expect((await fixture.bytes()).native).toEqual(fixture.before.native)
    }
  } finally {
    for (const close of closes.splice(0).reverse()) await close()
    fixture = undefined
    vi.unstubAllGlobals()
  }
})

it('opens the original Context detail without examining prose and ranks only rendered long messages after explicit disclosure', async () => {
  await mount()
  const hiddenRow = row('hidden-record')
  expect(hiddenRow).toBeTruthy()
  hiddenRow.hidden = true
  const embedded = document.createElement('details')
  embedded.className = 'conversation-protocol-disclosure'
  embedded.open = true
  embedded.textContent = 'PROTOCOL DISCLOSURE '.repeat(60)
  row('reply-one').querySelector('.log-turn__text')!.append(embedded)
  const inspect = vi.spyOn(document, 'createTreeWalker')
  const baseline = operationCounts()
  expect(baseline.reads).toBeGreaterThan(0)
  await toggleCard('open')
  expect(card().textContent).toContain('25% used')
  expect(inspectedProse(inspect)).toBe(0)
  expect(results()).toHaveLength(0)
  expect(card().querySelector(disclosure)).not.toBeNull()
  await dom.click(disclosure)
  const countOf = (button: HTMLElement) => Number(button.querySelector('.context-loaded-prose__meta > :last-child')?.textContent?.match(/(\d+) chars/)?.[1])
  const counts = results().map(countOf)
  expect(counts[0]).toBe(repeated.length)
  expect(counts[2]).toBe(prompt.length)
  expect(counts[1]).toBe(process.env.AGENTMUX_LOADED_PROSE_CAPTURE_INPUTS
    ? captureReply.length
    : repeated.length)
  expect(card().textContent).toContain('Model contents unknown.')
  for (const content of ['PRIVATE PROCESS', 'PRIVATE TOOL', 'HIDDEN MESSAGE', 'PROTOCOL DISCLOSURE', draft]) expect(card().textContent).not.toContain(content)
  expect(operationCounts()).toEqual(baseline)
})

it('counts the same disclosed Markdown paragraph in loaded Find and Context, without the summary control', async () => {
  await mount()
  row('hidden-record').hidden = true
  const answer = row('short-answer')
  const details = answer.querySelector<HTMLDetailsElement>('details.md-details')!
  expect(details.open).toBe(false)
  const baseline = operationCounts()
  await dom.click('.reading-find__trigger')
  const field = dom.container.querySelector<HTMLInputElement>('.reading-find__field input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'archived labels')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const count = () => dom.container.querySelector('.reading-find__count')?.textContent
  expect(count()).toBe('0 / 0')
  await act(async () => { details.open = true })
  await vi.waitFor(() => expect(count()).toBe('1 / 1'))
  await toggleCard('open')
  await dom.click(disclosure)
  const readable = 'Ready for review. ' + audit
  expect(results()[0]?.textContent).toContain(readable.slice(0, 80))
  expect(results()[0]?.textContent).toContain(`${readable.length} chars`)
  await act(async () => results()[0]!.click())
  expect(document.activeElement).toBe(answer)
  await act(async () => { details.open = false })
  await vi.waitFor(() => expect(count()).toBe('0 / 0'))
  await toggleCard('open')
  await dom.click(disclosure)
  expect(results()).toHaveLength(3)
  expect(card().textContent).not.toContain('archived labels')
  expect(dom.draft()).toBe(draft)
  expect(operationCounts()).toEqual(baseline)
})

it('navigates and focuses the second of two identical bodies using the original record identity', async () => {
  await mount()
  row('hidden-record').hidden = true
  const baseline = operationCounts()
  await toggleCard('open')
  await dom.click(disclosure)
  expect(results()).toHaveLength(3)
  const [first, second] = results()
  expect(first!.querySelector('.context-loaded-prose__preview')!.textContent).toBe(second!.querySelector('.context-loaded-prose__preview')!.textContent)
  expect(first!.querySelector('.context-loaded-prose__meta')!.textContent).not.toBe(second!.querySelector('.context-loaded-prose__meta')!.textContent)
  await act(async () => results()[1]!.click())
  expect(document.activeElement).toBe(row('reply-two'))
  expect(dom.container.querySelector('.composer__context')!.getAttribute('aria-expanded')).toBe('false')
  expect(operationCounts()).toEqual(baseline)
  expect(dom.draft()).toBe(draft)
})

it('keeps the disclosure open when the exact row leaves the loaded view instead of jumping to identical prose', async () => {
  await mount()
  row('hidden-record').hidden = true
  await toggleCard('open')
  await dom.click(disclosure)
  expect(results()).toHaveLength(3)
  const baseline = operationCounts()
  row('reply-two').hidden = true
  await act(async () => results()[1]!.click())
  expect(card().querySelector('[role="status"]')?.textContent).toContain('exact message is no longer shown')
  expect(document.activeElement).not.toBe(row('reply-one'))
  expect(operationCounts()).toEqual(baseline)
})

it('performs the same bounded local effort with many unrelated rendered records and ignores them', async () => {
  await mount()
  await toggleCard('open')
  const walker = vi.spyOn(document, 'createTreeWalker')
  const baseline = operationCounts()
  await dom.click(disclosure)
  const measured = inspectedProse(walker), before = results().map(button => button.textContent)
  expect(measured).toBeGreaterThan(0)
  expect(before).toHaveLength(3)
  await dom.click(disclosure)
  const unrelated = document.createElement('section')
  unrelated.innerHTML = '<div class="log-turn" data-conversation-item-ref="unrelated"><div class="log-turn__body"><div class="log-turn__text">A much longer candidate elsewhere</div></div></div>'.repeat(1200)
  dom.container.append(unrelated)
  walker.mockClear()
  await dom.click(disclosure)
  expect(inspectedProse(walker)).toBe(measured)
  expect(results().map(button => button.textContent)).toEqual(before)
  expect(operationCounts()).toEqual(baseline)
})

it('drops the open excerpt snapshot when the original Run changes', async () => {
  await mount()
  await toggleCard('open')
  await dom.click(disclosure)
  expect(results()).toHaveLength(3)
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session =>
    session.kind === 'agent' && session.id === agentSessionId ? { ...session, control: { ...session.control, run: { runId: 'another-observed-run' } } } : session
  ) })))
  expect(results()).toHaveLength(0)
  expect(dom.container.querySelector('.composer__context')!.getAttribute('aria-expanded')).toBe('false')
  expect(dom.draft()).toBe(draft)
})
