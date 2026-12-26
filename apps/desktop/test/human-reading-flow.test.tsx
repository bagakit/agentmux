// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { HumanSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import type { DesktopContextMethod } from '../src/shared/contracts'
import { createReadingMemory, MessageTimeline } from '../src/renderer/src/components/human-context/MessageTimeline'
import type { Message } from '../src/renderer/src/components/human-context/inboxPages'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const source = { adapterId:'chat', accountId:'owner', channelId:'design' }
const item: HumanSource = { source, enabled:true, revision:'A', retention:'full', coverage:'partial',
  issue:null, collectedAt:null, more:false, range:null, canReadRichHistory:'structured' }
const row = (n:number, other:Partial<Message> = {}):Message => ({
  id:'row'+n, senderId:'user', senderName:'Kai', sequence:n, at:n*1000, text:'Draft '+n, kind:'text', truncated:false, ...other
})
const card = (n:number) => row(n,{ kind:'card', text:'{}', parts:[
  { kind:'text', text:'One', disclosure:{ expanded:false, size:1 } },
  { kind:'text', text:'First value' },
  { kind:'text', text:'Two', disclosure:{ expanded:true, size:1 } },
  { kind:'text', text:'Second value' }
] })
const entry = (n:number) => '[data-message-id="row'+n+'"] '
const sections = (n:number) => Array.from(dom.container.querySelectorAll<HTMLDetailsElement>(entry(n)+'details.conversation-section'),el=>el.open)

function setup(events:Message[]) {
  const memory = createReadingMemory()
  const calls: string[] = []
  vi.spyOn(api.userContext, 'call').mockImplementation(async <M extends DesktopContextMethod,>(method:M, input:UserContextParamsMap[M]) => {
    calls.push(method)
    if (method === 'context.history') return {source: (input as UserContextParamsMap['context.history']).source, events, next:null} as UserContextResultMap[M]
    if (method === 'context.item') {
      const full: UserContextResultMap['context.item'] = { source, sequence:3,
        event:{ id:'row3', senderId:'user', kind:'text', at:3000, text:'The full saved text' } }
      return full as UserContextResultMap[M]
    }
    throw Error('Unexpected '+method)
  })
  return { calls, show: (key = 'chat', accountId=source.accountId) => dom.render(
    <MessageTimeline key={key} item={{ ...item,source:{...source,accountId} }} memory={memory} collected={false} />
  ) }
}

async function toggle(n:number, position:number) {
  await act(async () => {
    const element = dom.container.querySelectorAll<HTMLDetailsElement>(entry(n)+'details.conversation-section')[position]!
    element.querySelector('summary')!.click()
    await new Promise(resolve => setTimeout(resolve,10))
  })
}

it('keeps explicit opens and closes across row remounts, scoped to original source and saved version', async () => {
  const events = [card(2),card(1)]
  const {show} = setup(events)
  await show()
  expect(sections(1)).toEqual([false,true])
  await toggle(1,0)
  await toggle(1,1)
  expect(sections(1)).toEqual([true,false])
  expect(sections(2)).toEqual([false,true])
  await show('other','different')
  expect(sections(1)).toEqual([false,true])
  await show()
  expect(sections(1)).toEqual([true,false])
  events[1] = {...card(1), sequence:5}
  await show('edited')
  expect(sections(1)).toEqual([false,true])
})

it('keeps the reader’s choice for the whole message and the forwarded collection without caching their text', async () => {
  const forward = row(4,{ kind:'other', presentation:{kind:'forward', entries:[1,2,3,4].map(i=>({text:'Part '+i}))} })
  const {show,calls} = setup([forward,row(3,{truncated:true})])
  await show()
  await dom.click(entry(3)+'button.hi-link')
  await dom.click('.hi-forward-footer button')
  expect(dom.container.textContent).toContain('The full saved text')
  expect(dom.container.textContent).toContain('Part 4')
  await show('return')
  expect(dom.container.textContent).toContain('The full saved text')
  expect(dom.container.textContent).toContain('Part 4')
  expect(calls.filter(m=>m==='context.item')).toHaveLength(2)
})

it('keeps a search reveal temporary when a closed panel matches', async () => {
  const {show} = setup([card(1)])
  await show()
  const input=dom.container.querySelector<HTMLInputElement>('[aria-label="Search loaded messages"]')!
  const query=(value:string)=>act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value)
    input.dispatchEvent(new Event('input',{bubbles:true}))
    await new Promise(resolve=>setTimeout(resolve,15))
  })
  await query('First value')
  expect(sections(1)).toEqual([true,true])
  await query('')
  expect(sections(1)).toEqual([false,true])
  await show('restored')
  expect(sections(1)).toEqual([false,true])
})

it('displays each system notice as an event, and the real author avatar opens the same local profile', async () => {
  const {show,calls}=setup([row(3),row(2,{senderId:'system',senderName:'Imported'}),row(1,{senderId:'system'})])
  await show()
  for (const n of [1,2]) {
    const notice=dom.container.querySelector(entry(n)+'[role=article]')!
    expect(notice.textContent).toContain('Draft '+n)
    expect(notice.textContent).toContain('System')
    expect(notice.querySelector('time')).not.toBeNull()
    expect(notice.querySelector('.hi-sender-avatar, [aria-haspopup=dialog]')).toBeNull()
  }
  const button=dom.container.querySelector<HTMLButtonElement>(entry(3)+'.log-turn__node button')!
  expect(button.closest('[aria-hidden=true]')).toBeNull()
  await act(async()=>button.click())
  expect(document.body.querySelector('[role=dialog]')?.textContent).toContain('Kai')
  expect(calls).toEqual(['context.history'])
})

it('follows a nested quote to its exact saved parent within the open topic, leaving the main selection intact', async () => {
  const topic = {threadId:'thread'}
  const {show,calls}=setup([row(3,{...topic,parentId:'row2'}),row(2,{...topic,parentId:'row1'}),row(1,topic)])
  await show()
  await dom.click('.hi-log .hi-open-thread')
  const quote='.hi-thread '+entry(3)+'.hi-quote'
  expect(dom.container.querySelector(quote)?.textContent).toContain('Draft 2')
  const before=dom.container.querySelector('.hi-log [data-selected=true]')?.getAttribute('data-message-id')
  const reads = calls.slice()
  expect(reads).toEqual(['context.history','context.history'])
  await dom.click(quote)
  expect(dom.container.querySelector('.hi-thread [data-selected=true]')?.getAttribute('data-message-id')).toBe('row2')
  expect(dom.container.querySelector('.hi-log [data-selected=true]')?.getAttribute('data-message-id')).toBe(before)
  expect(calls).toEqual(reads)
})

it('keeps an unmatched deleted author inspectable without using opaque ID digits as a name or initials', async () => {
  const id = 'unresolved_person_00195'
  const view = setup([row(1,{senderName:'',senderId:id,deleted:true,text:''}),row(2,{senderName:'Lina',senderId:'another'})])
  await view.show()
  const removed = dom.container.querySelector('[data-message-id="row1"]')!
  expect(removed.textContent).toContain('Deleted message')
  expect(removed.querySelector('bdi[title="'+id+'"]')?.textContent).toBe('Unknown sender')
  expect(removed.querySelector('.hi-sender-avatar')?.textContent).not.toContain('95')
  expect(dom.container.querySelector('[data-message-id="row2"]')?.textContent).toContain('Lina')
  expect(view.calls).toEqual(['context.history'])
})
