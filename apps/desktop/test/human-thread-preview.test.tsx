// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { HumanSource } from '@agentmux/core'
import { api } from '../src/renderer/src/lib/api'
import { MessageTimeline } from '../src/renderer/src/components/human-context/MessageTimeline'
import type { Message } from '../src/renderer/src/components/human-context/inboxPages'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
function row(id:string, sequence:number, fields:Partial<Message> = {}): Message {
  return { id, sequence, at: sequence * 1000, senderId: 'ou_user', senderName:'Taylor', kind:'text',
    text:'Message ' + id, truncated:false, ...fields }
}
async function open(adapterId:string, events:Message[]) {
  const source = { adapterId, accountId:'original', channelId:'oc_chat' }
  const item: HumanSource = { source, revision:'v1', enabled:true, retention:'full', coverage:'partial',
    issue:null, collectedAt:null, more:false, range:null, canCollectTopic:true }
  const calls = vi.spyOn(api.userContext, 'call').mockResolvedValue({ source, events, next:null })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  return calls
}

const main = () => [...dom.container.querySelectorAll('.hi-log [role=article] .log-turn__text')].map(el => el.textContent)
const replies = '.hi-log .conversation-thread-preview__reply'
const side = () => dom.container.querySelector<HTMLElement>('.hi-thread')!

it.each(['feishu-cli','feishu'])('keeps archived %s ordinary replies in chat and opens their saved parent without topic import', async adapter => {
  const head = row('om_head',1)
  const reply = row('om_reply',2,{parentId:head.id,threadId:head.id})
  const nested = row('om_nested',3,{parentId:reply.id,threadId:head.id})
  const calls = await open(adapter,[nested,reply,head])
  expect(main()).toEqual([head.text,reply.text,nested.text])
  expect(dom.container.querySelector(replies)).toBeNull()
  const trigger = '[data-message-id="om_nested"] .hi-quote'
  expect(dom.container.querySelector(trigger)?.textContent).toContain(reply.text)
  await dom.click(trigger)
  expect(side().querySelector('[data-selected=true]')?.getAttribute('data-message-id')).toBe(reply.id)
  expect(side().textContent).not.toContain('Import replies')
  expect(side().textContent).toContain(nested.text)
  await dom.click('[aria-label="Back to messages"]')
  expect(document.activeElement).toBe(dom.container.querySelector(trigger))
  expect(calls).toHaveBeenCalledOnce()
})

it('shows only recent topic replies, opens the chosen one and keeps the original copy and focus', async () => {
  const threadId = 'omt_topic'
  const head = row('om_head',1,{threadId})
  const children = Array.from({length:7},(_,i) => row('om_'+i,i+2,{parentId:head.id,threadId}))
  children[5] = {...children[5]!,kind:'card',text:'{"private":"hidden"}',parts:[{kind:'text',text:'Card title'}]}
  children[6] = {...children[6]!,deleted:true,text:''}
  const calls = await open('feishu-cli',[...children.reverse(),head])
  expect(main()).toEqual([head.text])
  const list = [...dom.container.querySelectorAll<HTMLButtonElement>(replies)]
  expect(list).toHaveLength(5)
  expect(list.map(button => button.textContent)).toEqual(['Message om_2','Message om_3','Message om_4','Card title','Deleted message']
    .map(text => expect.stringContaining(text)))
  expect(list.every(button => button.type === 'button' && !button.querySelector('a,button,video'))).toBe(true)
  expect(list[3]?.textContent).not.toContain('private')
  const copy = vi.spyOn(api.ui,'writeClipboardText').mockResolvedValue(undefined)
  await dom.click('.hi-log [aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith(head.text)
  await dom.click(replies)
  expect(side().querySelector('[data-selected=true]')?.getAttribute('data-message-id')).toBe('om_2')
  expect(side().textContent).toContain('Import replies')
  await dom.press('Escape',{},side())
  expect(document.activeElement).toBe(list[0])
  expect(calls).toHaveBeenCalledOnce()
})

it('keeps unclassified archived handles readable and still opens their indexed view', async () => {
  const threadId = 'opaque'
  const head = row('om_head',1,{threadId})
  const reply = row('om_child',2,{parentId:head.id,threadId})
  const calls = await open('feishu',[reply,head])
  expect(main()).toEqual([head.text,reply.text])
  await dom.click('.hi-open-thread')
  expect(side().textContent).toContain('Import replies')
  expect(calls).toHaveBeenCalledOnce()
})

it('finds replies outside a topic preview and reveals the exact original in chat', async () => {
  const threadId = 'omt_existing'
  const head = row('om_head',1,{threadId})
  const children = Array.from({length:8},(_,i) => row('om_'+i,i+2,{parentId:head.id,threadId}))
  const calls = await open('feishu',[...children.reverse(),head])
  expect(dom.container.querySelector('.conversation-thread-preview')?.textContent).not.toContain('Message om_0')
  const search = dom.container.querySelector<HTMLInputElement>('[aria-label="Search loaded messages"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(search,'Message om_0')
    search.dispatchEvent(new Event('input',{bubbles:true}))
  })
  expect(main()).toEqual(['Message om_0'])
  expect(dom.container.querySelector(replies)).toBeNull()
  await dom.click('.hi-log [aria-label="Show in chat"]')
  expect(main()).toContain('Message om_0')
  expect(dom.container.querySelector('.hi-log [data-selected=true]')?.getAttribute('data-message-id')).toBe('om_0')
  await dom.click('.hi-log [data-message-id="om_0"] .hi-quote')
  expect(side().querySelector('[data-selected=true]')?.getAttribute('data-message-id')).toBe('om_0')
  expect(calls).toHaveBeenCalledOnce()
})

it('keeps a native root with a message-shaped thread handle and previews replies even without that root on the page', async () => {
  const head = row('om_head',1,{threadId:'om_head'})
  const child = row('om_child',2,{parentId:head.id,threadId:head.id})
  const remote = row('om_remote',3,{parentId:'om_before',threadId:'omt_before'})
  await open('feishu',[remote,child,head])
  expect(main()).toEqual([head.text])
  expect([...dom.container.querySelectorAll(replies)].map(button => button.textContent)).toEqual([
    expect.stringContaining(child.text),expect.stringContaining(remote.text)])
  await dom.click('[data-message-id="om_remote"] .hi-open-thread')
  expect(side().textContent).toContain('Thread root not identified')
})

it('renders at most five excerpts and reads no other reply bodies even for a long saved topic', async () => {
  const threadId = 'omt_news'
  const head = row('om_head',1,{threadId})
  let reads = 0
  const entries = Array.from({length:1000},(_,i) => ({
    ...row('om_'+i,i+2,{parentId:head.id,threadId}), get text() { reads++;return 'reply '+i }
  }))
  const calls = await open('feishu',[...entries.reverse(),head])
  expect(dom.container.querySelectorAll(replies)).toHaveLength(5)
  expect(dom.container.querySelector(replies)?.textContent).toContain('reply 995')
  expect(reads).toBeLessThanOrEqual(10)
  expect(calls).toHaveBeenCalledOnce()
})

it.each([true,false])('keeps ordinary replies separate when a topic quotes the same original (handle on root %s)', async tagged => {
  const threadId = 'omt_topic'
  const head = row('om_head',1,tagged ? {threadId} : {})
  const ordinary = row('om_quote',2,{parentId:head.id,threadId:head.id})
  const topic = row('om_topic',3,{parentId:head.id,threadId})
  await open('feishu-cli',[topic,ordinary,head])
  expect(main()).toEqual([head.text,ordinary.text])
  expect(dom.container.querySelector('[data-message-id="om_head"] .conversation-thread-preview')?.textContent).toContain(topic.text)
  await dom.click('[data-message-id="om_quote"] .hi-quote')
  expect(side().textContent).toContain(head.text)
  expect(side().textContent).toContain(ordinary.text)
  expect(side().textContent).not.toContain(topic.text)
  expect(side().textContent).not.toContain('Import replies')
  await dom.click('[aria-label="Back to messages"]')
  await dom.click(replies)
  expect(side().textContent).toContain(head.text)
  expect(side().textContent).toContain(topic.text)
  expect(side().textContent).not.toContain(ordinary.text)
  expect(side().textContent).toContain('Import replies')
})

it('never claims one of two different topic handles as the only parent group', async () => {
  const head = row('om_head',1)
  const first = row('om_one',2,{parentId:head.id,threadId:'omt_one'})
  const second = row('om_two',3,{parentId:head.id,threadId:'omt_two'})
  await open('feishu',[second,first,head])
  expect(dom.container.querySelector('[data-message-id="om_head"] .conversation-thread-preview')).toBeNull()
  await dom.click('[data-message-id="om_one"] .hi-open-thread')
  expect(side().textContent).toContain(first.text)
  expect(side().textContent).not.toContain(second.text)
  expect(side().textContent).toContain('Thread root not identified')
})
