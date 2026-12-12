// @vitest-environment happy-dom
import { fixtureEpoch as _newTailFixtureEpoch } from "../../../test/fixture-values.mjs"
import { act, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createClientUiRoot } from './helpers/client-ui-render'
import { ActivityView } from '../src/renderer/src/components/ActivityView'
import { SourceFilePreview } from '../src/renderer/src/components/file-preview/SourceFilePreview'
import { ReadingFind } from '@agentmux/client-ui/components/ReadingFind'
import { renderHumanQuestionReply } from '@agentmux/core/agent-message-render'
import { readingMatches } from '@agentmux/client-ui/reading-find'
import { api } from '../src/renderer/src/lib/api'
import { activityReadingProps } from './helpers/activity-reading-props'
import { conversationPagePortFixture } from './helpers/conversation-page-port-fixture'
import type { AgentTimelineItem } from '../src/shared/contracts'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let host: HTMLDivElement, root: Root
let fixture: Awaited<ReturnType<typeof conversationPagePortFixture>>
let nextItems: readonly AgentTimelineItem[] | null = null
const reference = { hostId: 'reader-host', agentSessionId: 'reading-session' }
const source = { providerId: 'codex', nativeSessionId: 'reading-native' }
const highlights = new Map<string, Highlight>()
class TestHighlight extends Set<Range> { priority = 0; constructor(...ranges: Range[]) { super(ranges) } }
const tick = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }
beforeEach(async () => {
  nextItems = null
  fixture = await conversationPagePortFixture(reference, source, async () => ({ agentSessionId: reference.agentSessionId, sourceHostId: reference.hostId, source, items: [], nextCursor: null }))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} unobserve() {} })
  vi.stubGlobal('CSS', { ...window.CSS, highlights, supports: () => false, escape: (text: string) => text })
  vi.stubGlobal('Highlight', TestHighlight)
  host = document.createElement('div'); document.body.append(host); root = createClientUiRoot(host)
})
afterEach(async () => { window.getSelection()?.removeAllRanges(); await act(async () => root.unmount()); host.remove(); await fixture.close(); highlights.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const render = async (value: ReactNode) => {
  const cut = nextItems ? await fixture.publishCaptured(nextItems) : null
  await act(async () => root.render(value)); await tick()
  if (cut) {
    await vi.waitFor(async () => { await tick(); expect(fixture.acceptedCaptured(cut)).toBe(true) }, { timeout: 3000, interval: 10 })
    // These tests read explicitly opened collected replies, rather than searching a closed observation.
    await act(async () => { for (const disclosure of host.querySelectorAll<HTMLButtonElement>('[data-captured-reply-observation] button[aria-expanded="false"]')) disclosure.click() })
    await tick()
  }
}
const button = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
const click = async (element: HTMLElement) => { expect(element).not.toBeNull(); await act(async () => { element.focus(); element.click() }); await tick() }
async function query(text: string, field = host.querySelector<HTMLInputElement>('input[type="search"]')!) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }); await tick()
}
const count = () => host.querySelector('output')?.textContent
function item(id: string, content: string): AgentTimelineItem {
  return { id, agentSessionId: 'reading-session', kind: 'assistant_message', title: 'Answer', content, source: 'native-hook', status: 'complete', createdAt: _newTailFixtureEpoch(0, 0, id === 'earlier' ? 0 : id === 'later' ? 2 : 1), updatedAt: _newTailFixtureEpoch(0, 0, 3) }
}
const activity = (items = [item('answer', 'alpha **beta** and alpha beta')]) => {
  nextItems = items
  return <ActivityView {...activityReadingProps({ control: reference })} />
}
const file = (path = fixturePath('reading.md'), content = 'alpha **beta**\n\n[alpha beta](https://example.test/read)', visible = true, open = vi.fn()) =>
  <SourceFilePreview kind="markdown" regionId="original-file-region" workspaceId="original-workspace" workspaceRoot={fixturePath('workspace')} path={path} content={content} visible={visible} openReference={vi.fn()} openHttpLink={open} />
const current = () => [...highlights.entries()].find(([name]) => name.endsWith('-current'))?.[1].values().next().value as Range | undefined

it('keeps a stable find icon in the original ruler and preserves the pointer selection and opener across disclosure', async () => {
  await render(activity())
  const trigger = host.querySelector<HTMLButtonElement>('.activity-ruler__actions button.reading-find__trigger')!
  expect(trigger).not.toBeNull(); expect(trigger.textContent).not.toContain('Find')
  expect(host.querySelector('[role="search"]')).toBeNull()
  const paragraph = host.querySelector<HTMLElement>('.log-turn__body p')!
  paragraph.tabIndex = -1; paragraph.focus()
  const range = document.createRange(); range.selectNodeContents(paragraph.firstChild!)
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range)
  const pointer = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  await act(async () => { trigger.dispatchEvent(pointer); trigger.click() }); await tick()
  expect(pointer.defaultPrevented).toBe(true)
  expect(host.querySelector('.reading-find__trigger')).toBe(trigger)
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  expect(document.activeElement).toBe(host.querySelector('input[type="search"]'))
  expect(window.getSelection()!.getRangeAt(0)).toBe(range)
  await click(button('Close find'))
  expect(host.querySelector('.reading-find__trigger')).toBe(trigger)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(host.querySelector('[role="search"]')).toBeNull()
  expect(document.activeElement).toBe(paragraph)
  expect(host.querySelector('.log-turn__body p')).toBe(paragraph)
})

it('finds across inline Markdown in the original Activity body, preserving text nodes, Range and the selected hit on unrelated insertions', async () => {
  await render(activity())
  const paragraph = host.querySelector('.log-turn__body p')!, text = paragraph.firstChild!
  const range = document.createRange(); range.setStart(text, 0); range.setEnd(text, 5)
  window.getSelection()!.addRange(range)
  await click(button('Find in loaded conversation')); await query('alpha beta')
  expect(count()).toBe('1 / 2'); expect(current()?.toString()).toBe('alpha beta')
  await click(button('Next match')); expect(count()).toBe('2 / 2')
  const retained = current()!
  const viewport = host.querySelector<HTMLElement>('.activity-feed')!; viewport.scrollTop = 27
  await render(activity([item('earlier', 'alpha beta'), item('answer', 'alpha **beta** and alpha beta')]))
  expect(count()).toBe('2 / 3'); expect(current()?.startContainer).toBe(retained.startContainer)
  expect(host.querySelector('[data-message-id="answer"] .log-turn__body p')).toBe(paragraph)
  expect(window.getSelection()!.getRangeAt(0)).toBe(range); expect(range.toString()).toBe('alpha')
  expect(viewport.scrollTop).toBe(27)
})

it('updates a placed trigger and navigates matches without rendering unchanged reading content', async () => {
  const readingContent = vi.fn((trigger: ReactNode) => <>{trigger}<article className="text">some two some</article></>)
  await render(<ReadingFind source="stable" label="loaded text" bodySelector=".text" scrollSelector=".text">{readingContent}</ReadingFind>)
  const trigger = button('Find in loaded text')
  await click(trigger); expect(trigger.getAttribute('aria-expanded')).toBe('true')
  await query('some'); expect(count()).toBe('1 / 2')
  await click(button('Next match')); expect(count()).toBe('2 / 2')
  await click(button('Close find')); expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(readingContent).toHaveBeenCalledTimes(1)
})

it('reveals the original match below the sticky reading ruler', async () => {
  await render(activity([item('one', 'one unique match')]))
  const viewport = host.querySelector<HTMLElement>('.activity-feed')!
  const ruler = host.querySelector<HTMLElement>('.activity-ruler')!
  expect(ruler).toBeTruthy()
  viewport.style.scrollPaddingTop = '81px'
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 34, 332, 300))
  await click(button('Find in loaded conversation'))
  await query('unique')
  const range = current()!
  expect(range.toString()).toBe('unique')
  viewport.scrollTop = 200
  vi.spyOn(range, 'getBoundingClientRect').mockImplementation(() => new DOMRect(20, 242 - viewport.scrollTop, 52, 14))
  await click(button('Next match'))
  expect(viewport.scrollTop).toBe(119)
  expect(range.getBoundingClientRect().top).toBe(34 + 81 + 8)
  await click(button('Next match'))
  expect(viewport.scrollTop).toBe(119)
})

it('reaches the original Markdown file preview, keeps exact links and returns to the actual shortcut opener', async () => {
  const open = vi.fn()
  await render(file(undefined, undefined, true, open))
  const link = host.querySelector<HTMLButtonElement>('.md-link')!; link.focus()
  await act(async () => link.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true })))
  await query('alpha beta'); expect(count()).toBe('1 / 2')
  expect(current()?.toString()).toBe('alpha beta')
  link.focus()
  await act(async () => link.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })))
  expect(document.activeElement).toBe(host.querySelector('input'))
  const ownShortcut = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true })
  await act(async () => host.querySelector('input')!.dispatchEvent(ownShortcut))
  expect(ownShortcut.defaultPrevented).toBe(true)
  await act(async () => host.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(host.querySelector('input')).toBeNull(); expect(document.activeElement).toBe(link)
  await click(link); expect(open).toHaveBeenCalledTimes(1)
  expect(highlights.size).toBe(0)
})

it('keeps literal matches within loaded readable blocks and excludes hidden, collapsed, control, input and other-workface text', async () => {
  await render(<><ReadingFind source="scope" label="loaded body" bodySelector=".body" scrollSelector=".body"><div className="body">
    <p>a.b <strong>a.</strong>b axb</p><p>tail</p><p>head</p><p>line<br />break</p>
    <button>a.b</button><input defaultValue="a.b" /><p hidden>a.b</p><div style={{ display: 'none' }}>a.b</div>
    <details><summary>a.b</summary><p>a.b</p></details>
  </div></ReadingFind><div>a.b</div></>)
  await click(button('Find in loaded body')); await query('a.b'); expect(count()).toBe('1 / 2')
  await query('tailhead'); expect(count()).toBe('0 / 0')
  await query('linebreak'); expect(count()).toBe('0 / 0')
  await query('a.b'); await act(async () => host.querySelector('details')!.setAttribute('open', '')); await tick()
  expect(count()).toBe('1 / 3')
  expect(readingMatches(host, '[', '.body')).toHaveLength(0)
})

it('cleans highlights and rejects retained handlers across same-text file A-B-A, hidden and unmounted episodes', async () => {
  const a = fixturePath('a.md'), b = fixturePath('b.md')
  await render(file(a)); await click(button('Find in loaded Markdown preview')); await query('alpha')
  const old = button('Close find')
  const key = Object.keys(old).find(key => key.startsWith('__reactProps$'))!
  const handler = (old as unknown as Record<string, { onClick(): void }>)[key]!.onClick
  await render(file(b)); expect(host.querySelector('input[type="search"]')).toBeNull(); expect(highlights.size).toBe(0)
  await render(file(a)); await click(button('Find in loaded Markdown preview')); await query('beta')
  await act(async () => handler()); expect(count()).toBe('1 / 2')
  await render(file(a, undefined, false)); expect(highlights.size).toBe(0)
  await render(file(a)); expect(host.querySelector('input[type="search"]')).toBeNull()
})

it('does not intercept editable Ctrl+F or IME Escape/Enter and keeps separate simultaneous workface highlights', async () => {
  await render(<>{activity()}<div style={{ height: 400 }}>{file()}</div></>)
  await click(button('Find in loaded conversation')); await query('alpha')
  const original = current()!
  expect(original.toString()).toBe('alpha')
  expect(count()).toBe('1 / 2')
  await click(button('Find in loaded Markdown preview'))
  const fields = host.querySelectorAll<HTMLInputElement>('input[type="search"]'), field = fields[1]!
  await act(async () => field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })))
  const escape = new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })
  await act(async () => field.dispatchEvent(escape)); expect(escape.defaultPrevented).toBe(false)
  await act(async () => field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })))
  await query('beta', field)
  const selected = () => Array.from(highlights.get('reading-find-current') ?? [])
  const matches = () => Array.from(highlights.get('reading-find') ?? [])
  expect(highlights.get('reading-find-current')!.priority).toBeGreaterThan(highlights.get('reading-find')!.priority)
  expect(selected().map(range => range.toString())).toEqual(['alpha', 'beta'])
  expect(matches().map(range => range.toString())).toEqual(['alpha', 'alpha', 'beta', 'beta'])
  const firstFileHit = selected()[1]!
  await click(host.querySelectorAll<HTMLButtonElement>('[aria-label="Next match"]')[1]!)
  expect(selected()).toHaveLength(2)
  expect(selected()[0]).toBe(original)
  expect(selected()[1]).not.toBe(firstFileHit)
  expect(matches()).toContain(firstFileHit)
  await click(host.querySelectorAll<HTMLButtonElement>('[aria-label="Close find"]')[1]!)
  expect(selected()).toEqual([original])
  expect(matches().map(range => range.toString())).toEqual(['alpha', 'alpha'])
  const editable = document.createElement('textarea'); host.querySelector('.reading-find__content')!.append(editable); editable.focus()
  const find = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true })
  await act(async () => editable.dispatchEvent(find)); expect(find.defaultPrevented).toBe(false)
})

it('opening find is an explicit reading intent that stops the original Activity follow owner before any match navigation', async () => {
  let height = 1200
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('activity-feed') ? height : 0 })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('activity-feed') ? 300 : 0 })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-conversation-reading-tail')) return new DOMRect(0, height - this.closest<HTMLElement>('.activity-feed')!.scrollTop, 0, 0)
    return new DOMRect(0, 0, 640, this.classList.contains('activity-feed') ? 300 : 0)
  })
  await render(activity())
  const viewport = host.querySelector<HTMLElement>('.activity-feed')!
  expect(viewport.scrollTop).toBe(900)
  await click(button('Find in loaded conversation'))
  height = 1800
  await render(activity([item('answer', 'alpha **beta** and alpha beta'), item('later', 'A newly loaded reply')]))
  expect(viewport.scrollTop).toBe(900)
  expect(host.querySelector('input[type="search"]')).not.toBeNull()
})

it('removes old match counts and highlights when the last original Activity body leaves the loaded window', async () => {
  const { fixture: mobileFixture, session } = await import('../../mobile/test/conversation-fixture')
  const { installConversationReading } = await import('../../mobile/test/conversation-reading-fixture')
  const f = mobileFixture()
  f.sessions.set('session-original', { ...session(), hostId: 'local' })
  const nativePage = { agentSessionId: 'session-original', sourceHostId: 'local', source, nextCursor: null,
    items: [{ id: 'answer', kind: 'assistant-message' as const, contentParts: [{ kind: 'text' as const, text: 'alpha **beta** and alpha beta' }] }] }
  f.setPage(nativePage); installConversationReading(f)
  let notify: Parameters<typeof f.client.observeConversation>[1] | undefined
  const observe = f.client.observeConversation.bind(f.client)
  vi.spyOn(f.client, 'observeConversation').mockImplementation(async (...args) => { notify = args[1]; return observe(...args) })
  vi.mocked(api.conversation.readAgentConversation).mockImplementation(f.client.readAgentConversation)
  vi.mocked(api.conversation.readConversationChanges).mockImplementation(f.client.readConversationChanges)
  vi.mocked(api.conversation.observeConversation).mockImplementation(f.client.observeConversation)
  vi.mocked(api.conversation.releaseConversationView).mockImplementation(f.client.releaseConversationView)
  await render(<ActivityView {...activityReadingProps({ control: { hostId: 'local', agentSessionId: 'session-original' } })} />)
  await vi.waitFor(async () => { await tick(); expect(host.querySelector('.log-turn__body p')).not.toBeNull(); expect(notify).toBeTypeOf('function') })
  await click(button('Find in loaded conversation')); await query('alpha beta'); expect(count()).toBe('1 / 2')
  f.setPage({ ...nativePage, items: [] })
  await act(async () => notify!({ hostId: 'local', agentSessionId: 'session-original', sourceHostId: 'local', source: { kind: 'native', ...source }, kind: 'invalidated' }))
  await vi.waitFor(async () => { await tick(); expect(count()).toBe('0 / 0') })
  expect(current()).toBeUndefined(); expect(button('Next match').disabled).toBe(true)
})

it('retains textual counts and original scroll navigation when the host has no Custom Highlight API', async () => {
  vi.stubGlobal('CSS', { supports: () => false, escape: (text: string) => text })
  await render(file()); await click(button('Find in loaded Markdown preview')); await query('alpha beta')
  expect(count()).toBe('1 / 2'); await click(button('Next match')); expect(count()).toBe('2 / 2')
  expect(highlights.size).toBe(0)
})

it('continues in exact recorded history only on demand and retains the last confirmed cursor after stopping or failing', async () => {
  const term = ' no local match '
  const result = (id: string | null, nextCursor: string | null): Awaited<ReturnType<typeof api.search.query>> => ({
    mode: 'history', query: term, scope: reference, budgetBytes: 1024 * 1024, nextCursor,
    hits: id ? [{ kind: 'history', reference: { ...reference, sourceHostId: 'original-store', source: 'captured' }, page: {
      ...reference, source: 'captured', revision: 'original', availability: 'available', order: 'newest-first', budgetBytes: 8192,
      items: [{ kind: 'item', item: item(id, term) }], nextCursor: null } }] : [],
    coverage: { complete: !nextCursor, examined: 4, totalSources: 2, completedSources: nextCursor ? 1 : 2, remainingSources: nextCursor ? 1 : 0, unavailableCount: 0, unavailable: [] }
  })
  const delayed = Promise.withResolvers<Awaited<ReturnType<typeof api.search.query>>>()
  const unexpected = Promise.withResolvers<Awaited<ReturnType<typeof api.search.query>>>()
  const read = vi.spyOn(api.search, 'query').mockResolvedValueOnce(result('first', 'original-cursor'))
    .mockReturnValueOnce(delayed.promise).mockRejectedValueOnce(Error('History reader disconnected'))
    .mockResolvedValueOnce(result('second', null)).mockReturnValueOnce(unexpected.promise)
  await render(activity())
  const outer = host.querySelector('.reading-find__content')!
  await click(button('Find in loaded conversation'))
  for (const text of ['n', 'no', term]) await query(text)
  expect(read).not.toHaveBeenCalled()
  const section = () => host.querySelector<HTMLElement>('.conversation-history-find')!
  const action = (label: string) => [...section().querySelectorAll('button')].find(element => element.textContent === label)!
  await click(action('在本会话历史中继续搜'))
  expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0]![0]).toEqual({ mode: 'history', query: term, ...reference, limit: 30, scanLimit: 1600 })
  expect(section().textContent).toContain('4 条已查 · 1 条命中')
  await click(action('继续搜索'))
  expect(read.mock.calls[1]![0]).toEqual({ ...read.mock.calls[0]![0], cursor: 'original-cursor' })
  await click(action('停止'))
  expect(read.mock.calls[1]![1]!.signal!.aborted).toBe(true)
  await act(async () => delayed.resolve(result('late-after-stop', null))); await tick()
  expect(section().textContent).toContain('4 条已查 · 1 条命中')
  await click(action('继续搜索'))
  expect(section().textContent).toContain('History reader disconnected')
  expect(section().querySelector('button[title="first"]')).not.toBeNull()
  await click(action('重试此批'))
  expect(read.mock.calls[3]![0]).toEqual(read.mock.calls[1]![0])
  expect(section().textContent).toContain('已查完 · 8 条已查 · 2 条命中')
  expect([...section().querySelectorAll('.conversation-history-find__hit')].map(node => node.getAttribute('title'))).toEqual(['first', 'second'])
  expect(host.querySelector('.reading-find__content')).toBe(outer)
  await query('next term'); await click(action('在本会话历史中继续搜'))
  await query('still editing')
  expect(read.mock.calls[4]![1]!.signal!.aborted).toBe(true)
  await act(async () => unexpected.resolve(result('late-after-edit', null))); await tick()
  expect(section().querySelectorAll('li')).toHaveLength(0)
  expect(read).toHaveBeenCalledTimes(5)
})

it('shows the submitted answers in exact history across sources without reading originals or interpreting pasted replies', async () => {
  const term = ' 保留 '
  const answers = [{ questionId: 'first', answer: '当前分支' }, { questionId: 'second', answer: '保留两天后， 保留 原配置' }]
  const wire = renderHumanQuestionReply('original-answer', answers)
  const captured = { ...item('same', wire), source: 'user' as const, kind: 'user_message' as const, questionReply: true as const }
  const page = { ...reference, revision: 'original', availability: 'available' as const, order: 'newest-first' as const, budgetBytes: 8192, nextCursor: null }
  const read = vi.spyOn(api.search, 'query').mockResolvedValue({
    mode: 'history', query: term, scope: reference, budgetBytes: 1024 * 1024, nextCursor: null,
    hits: [
      { kind: 'history', reference: { ...reference, sourceHostId: 'original-store', source: 'native' }, page: {
        ...page, source: 'native', nativeSource: source, items: [{ kind: 'item', item: { id: 'same', kind: 'user-message',
          contentParts: [{ kind: 'text', text: 'Native wrapper' }], questionAnswers: answers } }] } },
      { kind: 'history', reference: { ...reference, sourceHostId: 'original-store', source: 'captured' }, page: {
        ...page, source: 'captured', items: [{ kind: 'item', item: captured },
          { kind: 'item', item: { ...item('pasted', wire), kind: 'user_message' } }] } }
    ],
    coverage: { complete: true, examined: 3, totalSources: 2, completedSources: 2, remainingSources: 0, unavailableCount: 0, unavailable: [] }
  })
  const resource = vi.spyOn(api.sessions, 'historyResource')
  await render(activity())
  await click(button('Find in loaded conversation'))
  await query(term)
  await click(host.querySelector<HTMLButtonElement>('.conversation-history-find__start')!)
  const excerpts = [...host.querySelectorAll('.conversation-history-find__hit[title="same"] .conversation-history-find__excerpt')]
  expect(excerpts.map(node => node.textContent)).toEqual(['当前分支\n\n保留两天后， 保留 原配置', '当前分支\n\n保留两天后， 保留 原配置'])
  for (const excerpt of excerpts) expect([...excerpt.querySelectorAll('mark')].map(node => node.textContent)).toEqual([term])
  expect(host.querySelector('.conversation-history-find__hit[title="pasted"] .conversation-history-find__excerpt')?.textContent).toContain('</')
  expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0]![0].query).toBe(term)
  expect(resource).not.toHaveBeenCalled()
})

it('marks only the first visible passage of an accepted record, without opening Find or observing its neighbors', async () => {
  const surface = (node?: HTMLElement, text = ' a.b ') =>
    <ReadingFind source="history" label="history" bodySelector=".body" scrollSelector=".feed"
      passage={node && { node, query: text }}>
      <div className="feed">
        <div className="body"> a.b </div>
        <div className="body" id="accepted"><span hidden> a.b </span><p>axb a.<strong>b</strong> here</p>{' a.b '.repeat(3000)}</div>
      </div>
    </ReadingFind>
  await render(surface())
  const record = host.querySelector<HTMLElement>('#accepted')!
  const create = vi.spyOn(document, 'createRange')
  const visit = vi.spyOn(document, 'createTreeWalker')
  await render(surface(record))
  expect(current()?.toString()).toBe(' a.b ')
  expect(current()?.startContainer.parentElement).toBe(record.querySelector('p'))
  expect(create).toHaveBeenCalledTimes(1)
  expect(visit.mock.calls.map(([root]) => root)).toEqual([record])
  expect(host.querySelector('input[type="search"]')).toBeNull()
  await render(surface(record, 'absent'))
  expect(highlights.size).toBe(0)
  await render(surface(record))
  await render(surface())
  expect(highlights.size).toBe(0)
})
