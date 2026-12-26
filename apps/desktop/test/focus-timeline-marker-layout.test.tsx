// @vitest-environment happy-dom
import React, { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RecentFocusTimeline } from '../src/renderer/src/components/RecentFocusTimeline'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import { composerDOM } from './helpers/composer-dom-fixture'
import { agentCardConversationFixture } from './helpers/agent-card-conversation-fixture'
import { layoutTimelineMarkers, TIMELINE_MARKER_HEIGHT, TIMELINE_MARKER_MAX_OFFSET, TIMELINE_MARKER_SIZE } from '../src/renderer/src/lib/timeline-marker-layout'
import { conversationAxis, clusterConversationAxis, speaksAsHuman } from '../src/renderer/src/lib/conversation-axis'
import { ConversationAxis } from '../src/renderer/src/components/ConversationAxis'
import { createFocusMessageIndex, focusClipInsets, focusMessageMarkers, focusMessageVoice } from '../src/renderer/src/lib/focus-message-markers'
import { projectConversationRecords } from '@agentmux/client-ui/conversation-records'
import type { RulerRecord } from '../src/renderer/src/lib/conversation-ruler'
afterEach(() => { vi.unstubAllGlobals() })
const dom = composerDOM()
const render = dom.render
const buttons = () => [...dom.container.querySelectorAll<HTMLButtonElement>('button')]
const buttonNamed = (name: string) => buttons().find(button => button.getAttribute('aria-label') === name)!
const markers = (centers: number[], width=1000) => centers.map((center,index)=>({fraction:center/width,member:index}))
const records=(points:number[]):RulerRecord[]=>points.map((at,index)=>({kind:'ruler-record',id:'r'+index,recordedAt:at,speaker:{role:'human',id:'author'+index},target:{kind:'observed',index},record:{id:'raw'+index,kind:'user-message',startedAt:at,contentParts:[{kind:'text',text:'Original '+index}]}}))
const messages=projectConversationRecords({agentSessionId:'s',timeline:{agentSessionId:'s',revision:1,items:[0,20,40].map((at,index)=>({id:'m'+index,agentSessionId:'s',kind:'user_message' as const,source:'native-hook' as const,status:'complete' as const,createdAt:at,updatedAt:at,title:'Recorded input',content:'Original '+index}))}})

// Count actual array iteration (including spreads) and shifted suffix slots only
// during synchronous packing, with input construction and assertions outside.
function measurePacking<T>(pack: () => T) {
  let visits = 0, moved = 0, measured = 0, centerReads = 0
  const iterate = Array.prototype[Symbol.iterator], splice = Array.prototype.splice
  // The prefix search uses direct indices. Count actual center reads after
  // the initial screen sort, excluding its comparisons and the final checks.
  const sort = Array.prototype.sort
  const sorts = vi.spyOn(Array.prototype, 'sort').mockImplementation(function (this: { center: number }[]) {
    Reflect.apply(sort, this, arguments)
    if (!measured && typeof this[0]?.center === 'number') {
      measured = this.length
      this.forEach(mark => {
        const center = mark.center
        Object.defineProperty(mark, 'center', { get() { centerReads++; return center } })
      })
    }
    return this
  })
  const iterations = vi.spyOn(Array.prototype, Symbol.iterator).mockImplementation(function (this: unknown[]) {
    const original = iterate.call(this), next = original.next.bind(original)
    original.next = () => { const step = next(); if (!step.done) visits++; return step }
    return original
  })
  const splices = vi.spyOn(Array.prototype, 'splice').mockImplementation(function (this: unknown[], start) {
    const length = this.length
    const removed = Reflect.apply(splice, this, arguments)
    if (this.length !== length) moved += length - start - removed.length
    return removed
  })
  try { return { result: pack(), visits, moved, measured, centerReads } }
  finally { splices.mockRestore(); iterations.mockRestore(); sorts.mockRestore() }
}

function checkConsumers(points: number[], expected: [number, number, number[]][], width = 1000) {
  // Boundary records set the same temporal scale as Focus even when the
  // first and last inspected markers lie strictly inside the window.
  const marks = conversationAxis(records([0, ...points, width]), speaksAsHuman).slice(1, -1)
  const inputs = points.map((recordedAt, index) => ({ ...messages[0]!, id: 'record-' + index, recordedAt }))
  const axis = measurePacking(() => clusterConversationAxis(marks, width))
  const focus = measurePacking(() => focusMessageMarkers(inputs, { start: 0, end: width }, width))
  expect(axis.result).toEqual(expected.map(([fraction, anchorFraction, indices]) =>
    ({ fraction, anchorFraction, members: indices.map(i => marks[i]) })))
  expect(focus.result).toEqual(expected.map(([fraction, anchorFraction, indices]) => ({
    fraction, anchorFraction, records: indices.map(i => inputs[i]),
    startAt: Math.min(...indices.map(i => points[i]!)), endAt: Math.max(...indices.map(i => points[i]!))
  })))
  for (const [owner, { visits, moved, measured, centerReads }] of Object.entries({ axis, focus })) {
    expect(measured).toBe(points.length)
    expect(centerReads).toBeGreaterThanOrEqual(points.length)
    expect.soft(centerReads, owner + ' packed center reads').toBeLessThanOrEqual(points.length * 12)
    expect(visits).toBeGreaterThan(0)
    expect.soft(visits, owner + ' iterated entries').toBeLessThanOrEqual(points.length * 8)
    expect.soft(moved, owner + ' shifted slots').toBeLessThanOrEqual(points.length)
  }
}

describe('bounded local packing of original timeline authors',()=>{
 it('reserves the right edge for a later record when an earlier pair can share a target', () => {
   checkConsumers([70, 70, 100], [[.7, .7, [0, 1]], [.9, 1, [2]]], 100)
   checkConsumers([70, 70, 100, 100], [[.7, .7, [0, 1]], [.9, 1, [2, 3]]], 100)
   checkConsumers([70, 70, 95, 100], [[.7, .7, [0, 1]], [.9, .95, [2, 3]]], 100)
 })
 it('keeps independent targets when merging an earlier pair would not free the occupied slot', () => {
   checkConsumers([30, 30, 65, 75, 80], [
     [.1, .15, [0]], [.2, .15, [1]], [.3, .325, [2]], [.4, .375, [3, 4]]
   ], 200)
 })
 it.each([1024, 2048, 4096])('keeps a long feasible prefix while packing coincident and distinct neighbours at width %i', width => {
   const prefix = Array.from({ length: width / 32 }, (_, index) => 16 + index * 32)
   for (const span of [0, 4]) {
     const tail = Array.from({ length: width / 4 }, (_, i) => width - 16 + span * (i + 1) / (width / 4))
     // After packing the tail every remaining anchor fits, including the first at 16px.
     const expected = prefix.map<[number, number, number[]]>((x, index) => [
       x / width, x / width, index === prefix.length - 1 ? [index, ...tail.map((_, i) => prefix.length + i)] : [index]
     ])
     checkConsumers([...prefix, ...tail], expected, width)
   }
 })
 it.each([64, 1024])('packs %i simultaneous records in both consumers without recopying members or moving pending records', count => {
   checkConsumers([0, ...Array(count).fill(500), 1000], [
     [.01, 0, [0]], [.49, .5, [1]], [.51, .5, Array.from({ length: count - 1 }, (_, i) => i + 2)], [.99, 1, [count + 1]]
   ])
 })
 it('keeps the original indices and anchors across out-of-order local merges in both consumers', () => {
   checkConsumers([0, 525, 500, 524, 501, 541, 538, 515, 560, 1000], [
     [.01, 0, [0]], [.49, .5, [2, 4]], [.51, .515, [1, 3, 7]], [.53, .538, [6]],
     [.55, .541, [5]], [.57, .56, [8]], [.99, 1, [9]]
   ])
 })
 it.each([-1,-.5,0,.5,1])('keeps both nearby avatars at 20%+d when local space permits',delta=>{const result=layoutTimelineMarkers(markers([100,120+delta]),1000);expect(result).toHaveLength(2);expect(TIMELINE_MARKER_SIZE).toBe(20);expect(TIMELINE_MARKER_HEIGHT).toBe(24);expect(TIMELINE_MARKER_MAX_OFFSET).toBe(10);result.forEach(group=>expect(Math.abs(group.fraction-group.anchorFraction)*1000).toBeLessThanOrEqual(10));expect((result[1]!.fraction-result[0]!.fraction)*1000).toBeGreaterThanOrEqual(20-1e-10)})
 it.each([-1,-.5,0,.5,1])('never uses the former 64px group width at 64%+d',delta=>{expect(layoutTimelineMarkers(markers([100,164+delta]),1000)).toHaveLength(2)})
 it('retains four already free targets and does not chain AB into free C/D',()=>{expect(layoutTimelineMarkers(markers([100,125.92,151.84,177.76]),1000).map(g=>g.members)).toEqual([[0],[1],[2],[3]]);expect(layoutTimelineMarkers(markers([100,120,140,165]),1000).map(g=>g.members)).toEqual([[0],[1],[2],[3]])})
 it('checks clamped final boxes and expands after resize or pan',()=>{expect(layoutTimelineMarkers(markers([0,24]),1000).map(g=>g.members)).toEqual([[0],[1]]);expect(layoutTimelineMarkers(markers([976,1000]),1000).map(g=>g.members)).toEqual([[0],[1]]);const input=[{fraction:.2,member:'a'},{fraction:.205,member:'b'},{fraction:.21,member:'c'}];expect(layoutTimelineMarkers(input,1000)).toHaveLength(2);expect(layoutTimelineMarkers(input,2000)).toHaveLength(3);expect(layoutTimelineMarkers(input.map(m=>({...m,fraction:m.fraction+.5})),2000)).toHaveLength(3);expect(input[0]!.fraction).toBe(.2)})
 it('keeps source order and exact times for same-time 100+ records and unknown width',()=>{const input=Array.from({length:103},(_,index)=>({fraction:.5,member:index}));const groups=layoutTimelineMarkers(input,300);expect(groups.map(g=>g.members.length)).toEqual([1,102]);expect(groups.flatMap(g=>g.members)).toEqual(input.map(m=>m.member));for(const width of [0,NaN,Infinity])expect(layoutTimelineMarkers(input,width)).toHaveLength(103);expect(layoutTimelineMarkers(input,10)).toHaveLength(1)})
 it('both production owners consume the same boxes and preserve record indices/0 time',()=>{const items=records([0,20,40,1000]);const marks=conversationAxis(items,speaksAsHuman);expect(clusterConversationAxis(marks,1000).map(g=>g.members.map(m=>m.index))).toEqual([[0],[1],[2],[3]]);expect(items.map(m=>m.recordedAt)).toEqual([0,20,40,1000]);const focus=focusMessageMarkers(messages,{start:0,end:1000},1000);expect(focus.map(g=>g.records.map(r=>r.rawId))).toEqual([['m0'],['m1'],['m2']]);expect(focus.map(g=>[g.startAt,g.endAt])).toEqual([[0,0],[20,20],[40,40]]);expect(focus[0]!.fraction).toBe(.01);expect(focus[0]!.anchorFraction).toBe(0)})
 it('separates same-time two authors and points at their original coordinates',()=>{const input=markers([100,100]),before=JSON.stringify(input),groups=layoutTimelineMarkers(input,1000);expect(groups.map(g=>g.fraction*1000)).toEqual([90,110]);expect(groups.map(g=>g.anchorFraction*1000)).toEqual([100,100]);expect(groups.map(g=>g.members)).toEqual([[0],[1]]);expect(JSON.stringify(input)).toBe(before)})
 it('keeps a near-neighbour chain individual with only small local displacement',()=>{const groups=layoutTimelineMarkers(markers([100,119,138,157,176]),1000);expect(groups.map(g=>g.fraction*1000)).toEqual([98,118,138,158,178]);expect(groups.every(g=>g.members.length===1)).toBe(true)})
 it('counts only unavoidable capacity and preserves a free original neighbour',()=>{const groups=layoutTimelineMarkers(markers([100,100,100,150]),1000);expect(groups.map(g=>g.members)).toEqual([[0],[1,2],[3]]);expect(groups[2]!.fraction).toBe(.15);expect(groups.flatMap(g=>g.members)).toEqual([0,1,2,3])})
 it.each([0,1000,-1000,2000])('clamps same-time edge/outside inputs without throwing or inventing time: %j',center=>{const input=markers([center,center]),groups=layoutTimelineMarkers(input,1000);expect(groups).toHaveLength(1);expect(groups[0]!.members).toEqual([0,1]);expect(groups[0]!.fraction).toBe(center<=0?.01:.99);expect(groups[0]!.anchorFraction).toBe(input[0]!.fraction)})
 it('renders bounded stems for same-time marks while keyboard uses original indices',async()=>{const onSelect=vi.fn();await render(<ConversationAxis items={records([0,500,500,1000])} belongs={speaksAsHuman} label="Authors" size={16} describe={s=>({name:s.id!})} selectedIndex={null} width={1000} recentFraction={null} onSelect={onSelect}/>);expect(buttons()).toHaveLength(4);const first=buttonNamed('author1'),second=buttonNamed('author2');expect(first.style.left).toBe('49%');expect(second.style.left).toBe('51%');expect(first.querySelector<HTMLElement>('.timeline-marker-stem')!.style.width).toBe('10px');expect(second.querySelector<HTMLElement>('.timeline-marker-stem')!.dataset.anchorSide).toBe('left');await act(async()=>second.focus());await act(async()=>second.click());expect(onSelect).toHaveBeenCalledWith(2)})
 it('keeps single author keyboard/hover indices and nullable recent era',async()=>{const onSelect=vi.fn(),onPeek=vi.fn();await render(<ConversationAxis items={records([0,300,600,1000])} belongs={speaksAsHuman} label="Authors" size={16} describe={s=>({name:s.id!})} selectedIndex={null} width={1000} recentFraction={null} onSelect={onSelect} onPeek={onPeek}/>);const button=buttonNamed('author2');await act(async()=>button.focus());expect(onPeek.mock.calls[0]![0].mark.index).toBe(2);await act(async()=>button.click());expect(onSelect).toHaveBeenCalledWith(2);expect(button.hasAttribute('data-era')).toBe(false);expect(buttons()).toHaveLength(4)})
 it('uses a compact exact count and original member menu for 103 authors',async()=>{const onSelect=vi.fn();await render(<ConversationAxis items={records(Array(103).fill(0))} belongs={speaksAsHuman} label="Authors" size={16} describe={s=>({name:s.id!})} selectedIndex={102} width={24} onSelect={onSelect}/>);const group=buttonNamed('103 messages; choose a record');expect(group.textContent).toBe('99+');expect(group.querySelector('.conversation-axis__avatar')).toBeNull();await act(async()=>group.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true})));let member:HTMLElement|null=null;await vi.waitFor(()=>{member=[...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find(item=>item.textContent?.includes('author102'))??null;expect(member).not.toBeNull()});await act(async()=>member!.click());expect(onSelect).toHaveBeenCalledWith(102)})
 it('renders the real Recent consumer with distinct author glyphs and truthful mixed count direction',async()=>{
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly deliver: ResizeObserverCallback) {}
    observe(target: Element) {
      if (!target.matches('.recent-focus__time-scale, .recent-focus__tick > time')) return
      const size = { inlineSize: target.matches('time') ? 40 : 864, blockSize: 18 }
      this.deliver([{ target, contentRect: new DOMRect(0, 0, size.inlineSize, size.blockSize),
        borderBoxSize: [size], contentBoxSize: [size], devicePixelContentBoxSize: [size] }], this)
    }
    unobserve() {}
    disconnect() {}
  })
  const now=Date.now(),id='agent-1',timeline={agentSessionId:id,revision:1,items:[
    {id:'old-input',agentSessionId:id,kind:'user_message' as const,source:'user' as const,status:'complete' as const,createdAt:now-7200000,updatedAt:now-7200000,title:'Input',content:'Original human input',authorHuman:true},
    {id:'input',agentSessionId:id,kind:'user_message' as const,source:'user' as const,status:'complete' as const,createdAt:now-10000,updatedAt:now-10000,title:'Input',content:'Original input',authorHuman:true},
    {id:'extra-input',agentSessionId:id,kind:'user_message' as const,source:'user' as const,status:'complete' as const,createdAt:now-10000,updatedAt:now-10000,title:'Input',content:'Other original input',authorHuman:true},
    {id:'reply',agentSessionId:id,kind:'assistant_message' as const,source:'native-hook' as const,status:'complete' as const,createdAt:now-10000,updatedAt:now-10000,title:'Reply',content:'Original reply'}]}
  vi.spyOn(api.sessions,'historySources').mockResolvedValue({ sources: [], warnings: [] })
  vi.spyOn(api.sessions,'historyPage').mockResolvedValue({agentSessionId:id,source:{providerId:'codex',nativeSessionId:'native'},items:[],nextCursor:null})
  vi.spyOn(api.sessions,'timeline').mockResolvedValue(timeline)
  useAppStore.setState({timelines:{[id]:timeline},agentFocus:{execution:{sessionId:id,history:[]},pmo:{sessionId:null}}})
  await agentCardConversationFixture(() => ({ providerId: 'codex', nativeSessionId: 'native' }))
  const contexts=createFocusProjectionSelector()(useAppStore.getState()).contexts
  await render(<RecentFocusTimeline entries={[]} currentSessionId={id} currentContext={{id,hostId:'local'}} contexts={contexts} onSelect={()=>{}} />)
  // Keep the asynchronous Reader and the delayed hover updates inside act.
  async function expectCount(root: ParentNode, selector: string, count: number) {
    for (let i = 0; i < 100 && root.querySelectorAll(selector).length !== count; i++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    }
    expect(root.querySelectorAll(selector), selector).toHaveLength(count)
  }
  await expectCount(dom.container, '.recent-focus__message', 3)
  const group=dom.container.querySelector<HTMLButtonElement>('.recent-focus__message--group')!,single=dom.container.querySelector<HTMLButtonElement>('.recent-focus__message[data-message-raw-id="old-input"]')!
  expect(group.dataset.recordKind).toBe('mixed');expect(group.dataset.recordCount).toBe('2')
  expect([...group.querySelectorAll('.recent-focus__message-pair use')].map(icon => icon.getAttribute('href')))
    .toEqual(['#agentmux-icon-object.user', '#agentmux-icon-object.history'])
  expect(group.querySelector('.recent-focus__message-count, .recent-focus__message-avatar')).toBeNull()
  expect(single.dataset.messageRawId).toBe('old-input');expect(single.dataset.voice).toBe('user')
  expect(single.querySelector('.recent-focus__voice-icon use')?.getAttribute('href')).toBe('#agentmux-icon-object.user')
  await act(async()=>single.dispatchEvent(new MouseEvent('mouseover',{bubbles:true})))
  await expectCount(document, '.recent-focus__message-preview[role=tooltip]', 1)
  const hover=document.querySelector('.recent-focus__message-preview[role=tooltip]')!,author=hover.querySelector('header strong')!.textContent!,caption=hover.querySelector('.recent-focus__message-caption')!.textContent!
  expect(author).not.toBe('');expect(hover.querySelector('.recent-focus__message-caption [aria-label="To"] use')?.getAttribute('href')).toBe('#agentmux-icon-conversation.outgoing');expect(caption).not.toContain(author)
  await act(async()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})))
  const before=vi.mocked(api.sessions.historyPage).mock.calls.length
  const reads = vi.mocked(api.conversation.readAgentConversation).mock.calls.length
  expect(reads).toBeGreaterThan(0)
  await act(async()=>group.click())
  await expectCount(document, '[aria-label="Available conversation records"] button', 2)
  expect([...document.querySelectorAll('[data-record-raw-id]')].map(e=>e.getAttribute('data-record-raw-id'))).toEqual(['extra-input','reply']);expect(vi.mocked(api.sessions.historyPage).mock.calls).toHaveLength(before)
  expect(vi.mocked(api.conversation.readAgentConversation).mock.calls).toHaveLength(reads)
 })

})

describe('single-line Focus clip content', () => {
  it('distinguishes the human, peer and answering Agent even when all three send identical text', () => {
    const common = { agentSessionId: 's', status: 'complete' as const, title: 'Recorded message', content: 'Identical text' }
    const projected = projectConversationRecords({ agentSessionId: 's', timeline: { agentSessionId: 's', revision: 1, items: [
      { ...common, id: 'question', kind: 'user_message', source: 'user', createdAt: 10, updatedAt: 10, authorHuman: true },
      { ...common, id: 'peer', kind: 'user_message', source: 'native-hook', createdAt: 20, updatedAt: 20, authorAgentSessionId: 'peer' },
      { ...common, id: 'response', kind: 'assistant_message', source: 'native-hook', createdAt: 30, updatedAt: 30, authorAgentSessionId: 's' }
    ] } })
    expect(Object.fromEntries(projected.map(record => [record.rawId, focusMessageVoice(record)]))).toEqual({
      question: 'user', peer: 'a2a', response: 'agent'
    })
  })

  it('fits the caption and film between the actual marker targets without moving their anchors', () => {
    const groups = focusMessageMarkers([100, 100, 380, 410, 950].map((recordedAt, index) =>
      ({ ...messages[0]!, id: String(index), recordedAt })), { start: 0, end: 1000 }, 1000)
    expect(focusClipInsets(groups, 1000, 10, 75)).toEqual({ left: 322, right: 0 })
    expect(focusClipInsets(groups, 1000, 10, 35)).toEqual({ left: 22, right: 82 })
    expect(focusClipInsets(groups, 1000, 12, 26)).toEqual({ left: 2, right: 12 })
    expect(focusClipInsets(groups, 1000, 10, 2)).toEqual({ left: 0, right: 20 })
    expect(focusClipInsets(groups, 1000, 47, 13)).toBeUndefined()
    expect(focusClipInsets(groups, 0, 10, 2)).toBeUndefined()
    expect(groups.map(item => item.anchorFraction)).toEqual([.10, .10, .38, .41, .95])
  })

  it('searches only nearby markers for each short work interval', () => {
    let visited = 0
    const groups = Array.from({ length: 2048 }, (_, i) => ({ get fraction() { visited++; return i / 2048 } }))
    expect(focusClipInsets(groups, 65536, 75, 100 / 2048)).toEqual({ left: 12, right: 12 })
    expect(visited).toBeLessThan(20)
  })
})

it('reuses the recorded page while the window moves and indexes replacements independently', () => {
  const getIndex = createFocusMessageIndex()
  let reads = 0
  const page = Array.from({ length: 8192 }, (_, id) => ({ ...messages[0]!, get recordedAt() { reads++; return id } }))
  const first = getIndex(page)
  const baseline = reads
  for (let i = 0; i < 100; i++) {
    const view = { start: 7000 + i, end: 7000 + i }
    expect(getIndex(page).intersects(view)).toBe(true)
    expect(first.query(view)[0]).toBe(page[view.start])
  }
  expect(reads).toBe(baseline)
  const replacement = getIndex([{ ...page[42]!, recordedAt: NaN }, page[0]!])
  expect(replacement.query({ start: 0, end: 7999 })).toEqual([page[0]])
  expect(replacement.intersects({ start: 42, end: 42 })).toBe(false)
})

it('keeps original extrema and member order even above the spread argument limit', () => {
  const items = Array.from({ length: 150000 }, (_, i) => ({ ...messages[0]!, recordedAt: 150000 - i }))
  const marks = focusMessageMarkers(items, { start: 0, end: 150000 }, 32)
  expect(marks).toHaveLength(1)
  expect([marks[0]!.startAt, marks[0]!.endAt]).toEqual([1, 150000])
  expect(marks[0]!.records[0]).toBe(items[0])
  expect(marks[0]!.records.at(-1)).toBe(items.at(-1))
})
