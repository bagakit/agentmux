import { act, useLayoutEffect } from 'react'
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

it('stacks only the person’s own bubble, and only when the client asks; the default keeps the header row', async () => {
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
  for (const props of [{ speaker: { role: 'agent', id: 'agent' } }, { speaker: { role: 'external', id: 'external' } }, { speaker: { role: 'human', id: 'human' }, compact: true }] satisfies Partial<ConversationMessageProps>[]) {
    await stacked(props)
    expect(host.querySelector('.log-turn')?.getAttribute('data-message-layout'), JSON.stringify(props)).toBeNull()
  }
})

it('groups a recorded person into one profile target and keeps an unattributed input read-only', async () => {
  const speaker = { role: 'human' as const, id: 'human', humanName: '林岚' }
  await render({ speaker })
  const trigger = host.querySelector<HTMLButtonElement>('button.conversation-person')!
  expect(trigger?.getAttribute('aria-label')).toBe('查看林岚的资料')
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
  expect(host.querySelector('.conversation-person .log-turn__who')?.textContent).toBe('You')
})

it('opens an original Agent identity from its name and keeps its address copy independent', async () => {
  await render({ conversationSessionId: 'peer', speaker: { role: 'agent', id: 'peer' }, name: '项目助手' })
  await click('button.conversation-person')
  expect(host.querySelector('.conversation-person-profile__name strong')?.textContent).toBe('项目助手')
  expect(host.querySelector('.conversation-person-profile__address')?.textContent).toBe('peer')
  expect(host.querySelector('button.conversation-person [aria-label="Copy Agent ID"]')).toBeNull()
  expect(host.querySelector('.log-turn__sender-id code')?.textContent).toBe('peer')
})
