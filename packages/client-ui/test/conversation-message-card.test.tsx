import { act, useLayoutEffect } from 'react'
import { formatConversationQuote } from '@agentmux/core/conversation-quote'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConversationMessage, type ConversationMessageProps } from '../src/components/ConversationMessage.js'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform.js'

let root: Root, host: HTMLDivElement
const copy = vi.fn(async () => true)
const platform: ClientUiPlatform = { copyText: copy, overlayContainer: () => document.body, bindComposerFocus: () => () => {},
  renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); copy.mockClear(); host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove(); getSelection()?.removeAllRanges(); vi.unstubAllGlobals() })
async function render(props: Partial<ConversationMessageProps> = {}) {
  await act(async () => root.render(<ClientUiProvider platform={platform}><ConversationMessage messageId="message" content="Original body" {...props} /></ClientUiProvider>))
}
async function click(selector: string) { const button = host.querySelector<HTMLButtonElement>(selector); expect(button).not.toBeNull(); await act(async () => button!.click()) }
const collaboration = { kind: 'message', source: { providerId: 'codex', nativeSessionId: 'thread' }, sender: 'review/worker', recipient: 'review' } as const

it('keeps compact as a density choice for ordinary, system and collaboration cards with one Copy owner', async () => {
  for (const variant of [
    { speaker: { role: 'human', id: 'human' } },
    { speaker: { role: 'system', id: 'system' } },
    { nativeCollaboration: collaboration, recordedIdentity: true }
  ] satisfies Partial<ConversationMessageProps>[]) {
    await render({ ...variant, compact: true })
    expect(host.querySelector('.log-turn')?.getAttribute('data-compact')).toBe('true')
    expect(host.querySelectorAll('[title="Copy message"]')).toHaveLength(1)
    await click('[title="Copy message"]'); expect(copy).toHaveBeenLastCalledWith('Original body', expect.any(Function))
  }
})

it('resets system disclosure on the first frame of another source and keeps A-B-A isolated', async () => {
  const visible: boolean[] = []
  function Observed({ source }: { source: string }) {
    useLayoutEffect(() => { visible.push(host.querySelector('.log-turn__body') !== null) }, [source])
    return <ConversationMessage messageId="same-record" conversationSessionId={source} speaker={{ role: 'system', id: 'system' }} content={'Original context\n\nFull original.'} />
  }
  const show = async (source: string) => act(async () => root.render(<ClientUiProvider platform={platform}><Observed source={source} /></ClientUiProvider>))
  await show('source-a'); await click('.log-turn__system-toggle'); expect(host.querySelector('.log-turn__body')).not.toBeNull()
  await show('source-b'); await show('source-a')
  expect(visible).toEqual([false, false, false]); expect(host.querySelector('.log-turn__body')).toBeNull()
})

it('retains an opened collaboration body through folding and metadata changes, then drops it on a new source', async () => {
  const props = { nativeCollaboration: collaboration, recordedIdentity: true, conversationSessionId: 'source-a', content: '**Original** report' }
  await render(props); await click('.log-turn__collaboration-toggle')
  const body = host.querySelector('.log-turn__body')!, text = body.querySelector('strong')!, range = document.createRange(); range.selectNodeContents(text); getSelection()!.addRange(range)
  await render({ ...props, status: 'complete', compact: true }); expect(host.querySelector('.log-turn__body')).toBe(body); expect(getSelection()!.toString()).toBe('Original')
  await click('.log-turn__collaboration-toggle'); expect(body.closest('[hidden]')).not.toBeNull()
  await click('.log-turn__collaboration-toggle'); expect(host.querySelector('.log-turn__body')).toBe(body)
  await render({ ...props, conversationSessionId: 'source-b' }); expect(host.querySelector('.log-turn__body')).toBeNull()
  await render(props); expect(host.querySelector('.log-turn__body')).toBeNull()
  await render({ ...props, located: true }); expect(host.querySelector('.log-turn__body')).not.toBeNull()
  await click('.log-turn__collaboration-toggle'); expect(host.querySelector('.log-turn__collaboration-content')?.hasAttribute('hidden')).toBe(true)
})

it('places collaboration context once in Info when compact details and continuation overlap', async () => {
  await render({ nativeCollaboration: collaboration, compact: true, detailsOnlyMetadata: true, continuation: true, recordedIdentity: true,
    inputSource: { kind: 'native', providerId: 'codex', nativeSessionId: 'thread', recordId: 'message' } })
  await click('[aria-label="Message details"]')
  expect(host.querySelectorAll('.log-turn__input-source')).toHaveLength(1)
  expect(host.querySelector('.conversation-input-details__body .log-turn__input-source')).not.toBeNull()
  expect(host.querySelector('.log-turn__body')).toBeNull()
})

it('stacks ordinary human and channel bubbles on request, keeping compact and agent headings', async () => {
  for (const role of ['human', 'agent', 'external'] as const) {
    await render({ speaker: { role, id: role } })
    expect(host.querySelector('.log-turn')?.getAttribute('data-message-layout'), role).toBeNull()
  }
  const stacked = async (props: Partial<ConversationMessageProps>) => act(async () => root.render(<ClientUiProvider platform={{ ...platform, messageLayout: 'stacked' }}>
    <ConversationMessage messageId="message" content="Original body" {...props} /></ClientUiProvider>))
  await stacked({ speaker: { role: 'human', id: 'human' } })
  const turn = host.querySelector('.log-turn')!
  expect(turn.getAttribute('data-message-layout')).toBe('stacked')
  // Copy is still one reachable control; the sender stays in the accessible tree.
  expect(turn.querySelectorAll('[title="Copy message"]')).toHaveLength(1)
  expect(turn.querySelector('.log-turn__who')?.textContent).toBe('You')
  expect(turn.hasAttribute('data-self-label')).toBe(true)
  await stacked({ speaker: { role: 'external', id: 'external' } })
  const channel = host.querySelector('.log-turn')!
  expect(channel.getAttribute('data-message-layout')).toBe('stacked')
  expect(channel.getAttribute('data-speaker-role')).toBe('external')
  expect(channel.querySelectorAll('[title="Copy message"]')).toHaveLength(1)
  for (const props of [{ speaker: { role: 'agent', id: 'agent' } }, { speaker: { role: 'external', id: 'external' }, compact: true }, { speaker: { role: 'human', id: 'human' }, compact: true }] satisfies Partial<ConversationMessageProps>[]) {
    await stacked(props)
    expect(host.querySelector('.log-turn')?.getAttribute('data-message-layout'), JSON.stringify(props)).toBeNull()
  }
})

it('groups a recorded person into one profile target and keeps an unattributed input read-only', async () => {
  const speaker = { role: 'human' as const, id: 'human', humanName: '林岚' }
  await render({ speaker })
  const trigger = host.querySelector<HTMLButtonElement>('button.conversation-person')!
  expect(trigger?.getAttribute('aria-label')).toBe('查看林岚的资料')
  expect(trigger.closest('[data-self-label]')).toBeNull()
  expect(trigger.querySelector('.conversation-person__face')).not.toBeNull()
  expect(trigger.querySelector('.log-turn__who')?.textContent).toBe('林岚')
  expect(host.querySelectorAll('.log-turn__node')).toHaveLength(0)
  const body = host.querySelector('.log-turn__body')
  await click('button.conversation-person')
  expect(host.querySelector('[role="dialog"][aria-label="发言人"]')).not.toBeNull()
  await click('.conversation-person-profile button')
  expect(copy).toHaveBeenLastCalledWith('林岚', expect.any(Function))
  expect(host.querySelector('.log-turn__body')).toBe(body)
  await render({ speaker: { role: 'unknown', id: 'unknown' } })
  expect(host.querySelector('[aria-label="发言人"]')).toBeNull()
  expect(host.querySelector('button.conversation-person')).toBeNull()
  expect(host.querySelector('[data-self-label] .conversation-person .log-turn__who')?.textContent).toBe('You')
})

it('opens an original Agent identity from its name and keeps its address copy independent', async () => {
  await render({ conversationSessionId: 'peer', speaker: { role: 'agent', id: 'peer' }, name: '项目助手' })
  await click('button.conversation-person')
  expect(host.querySelector('.conversation-person-profile__name strong')?.textContent).toBe('项目助手')
  expect(host.querySelector('.conversation-person-profile__address')?.textContent).toBe('peer')
  expect(host.querySelector('button.conversation-person [aria-label="Copy Agent ID"]')).toBeNull()
  expect(host.querySelector('.log-turn__sender-id code')?.textContent).toBe('peer')
  const addressCopy = [...host.querySelectorAll<HTMLButtonElement>('.conversation-person-profile button')]
    .find(button => button.textContent === '复制会话 ID')!
  await act(async () => addressCopy.click())
  expect(copy).toHaveBeenLastCalledWith('peer', expect.any(Function))
  expect(addressCopy.textContent).toBe('已复制会话 ID')
})

const quoteAuthor = { role: 'human', id: 'human' } as const
const annotation = {
  sourceSessionId: 'source-session', messageId: JSON.stringify(['route-host', JSON.stringify(['source-host', 'source-session', 'native', 'provider', 'native-session', 'source-message'])]),
  quote: '保留这个选区\n第二行包含 </amux:conversation-quote> 和 &。', note: '请核对这句。'
}
const historical = 'Source Agent Session: ' + JSON.stringify(annotation.sourceSessionId) + '\nRegarding message ' +
  JSON.stringify(annotation.messageId) + ':\n> ' + annotation.quote.replaceAll('\n', '\n> ') + '\n\n批注： ' + annotation.note

it.each(['wire', 'historical'])('reads the comment first and keeps the %s quote source and bytes in its own inspector', async format => {
  const content = format === 'wire' ? formatConversationQuote(annotation) : historical
  await render({ speaker: quoteAuthor, content })
  const body = host.querySelector('.log-turn__body')!
  expect(body.querySelector('p')?.textContent).toBe(annotation.note)
  expect(body.textContent).not.toContain(annotation.messageId)
  const excerpt = body.querySelector('blockquote')!
  expect(excerpt.textContent).toBe('保留这个选区…')
  expect(body.textContent).toBe(annotation.note + excerpt.textContent)
  await click('[aria-label="展开完整引文"]')
  expect(excerpt.textContent).toBe(annotation.quote)
  await click('[aria-label="收起引文"]')
  expect(excerpt.textContent).toBe('保留这个选区…')
  const source = host.querySelector<HTMLElement>('[aria-label="查看引用来源"]')!
  const bubble = body.closest<HTMLElement>('[data-message-id="message"]')!
  const measureBubble = vi.spyOn(bubble, 'getBoundingClientRect')
  await click('[aria-label="查看引用来源"]')
  expect(measureBubble).toHaveBeenCalled()
  measureBubble.mockRestore()
  const panel = host.querySelector('[role="dialog"][aria-label="引用来源"]')!
  expect([...panel.querySelectorAll('dd')].map(value => value.textContent)).toEqual([annotation.sourceSessionId, 'source-message', 'source-host', 'route-host'])
  expect(panel.querySelector('pre')?.textContent).toBe(content)
  await click('[aria-label="复制原文"]')
  expect(copy).toHaveBeenLastCalledWith(content, expect.any(Function))
  await click('[aria-label="关闭引用来源"]')
  expect(host.querySelector('[role="dialog"]')).toBeNull()
  expect(document.activeElement).toBe(source)
  await click('[title="Copy message"]')
  expect(copy).toHaveBeenLastCalledWith(content, expect.any(Function))
})

it('keeps short quoted text in full and withholds source controls for examples, mixed parts or partial input', async () => {
  const content = formatConversationQuote({ ...annotation, quote: '选中的短句' })
  await render({ speaker: quoteAuthor, content })
  expect(host.querySelector('.conversation-quote__excerpt')?.textContent).toBe('选中的短句')
  expect(host.querySelector('.conversation-quote__toggle')).toBeNull()
  for (const props of [
    { speaker: { role: 'agent', id: 'author' }, content: historical },
    { speaker: quoteAuthor, content: '举个例子\n' + historical },
    { speaker: quoteAuthor, content: historical.split('\n\n批注：')[0] },
    { speaker: quoteAuthor, content: [{ kind: 'text', text: historical }, { kind: 'text', text: '另一个段落' }] },
    { speaker: quoteAuthor, content: [{ kind: 'text', text: 'X' + historical, readingRange: { start: 1, end: historical.length + 1 } }] }
  ] satisfies Partial<ConversationMessageProps>[]) {
    await render(props)
    expect(host.querySelector('[aria-label="查看引用来源"]')).toBeNull()
    expect(host.querySelector('.conversation-quote')).toBeNull()
  }
})
