import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import type { ContextMessageDetail, ContextSignal, UserContextChannel } from '@agentmux/core'
import { HumanContext } from '../src/context/human/index.js'
import { ContextStore } from '../src/context/store.js'
import { fixture, person, ref, source } from './helpers/context-heartbeat.js'

const settings = { source, enabled:true, retention:'full' } as const
const read = { source, recent:true, bodies:true, rich:'structured', order:'sent' } as const
const original = (id:string, text = 'bundle', at = 5): ContextSignal =>
  ({ id, senderId:'author', senderName:'Lee', text, at, kind:'text' })
const detail = (messageId:string, text = 'private reply'): ContextMessageDetail =>
  ({ messageId, presentation:{ kind:'forward', entries:[{ author:'S', text }] } })

async function opened(quota?: number) {
  let n = 0
  const collect = vi.fn<UserContextChannel['collect']>(async () => ({ cursor:String(++n), events:[], more:false }))
  const query = vi.fn<NonNullable<UserContextChannel['messageDetails']>>(async (_, events, current) => {
    await current()
    return events.map(event => detail(event.id))
  })
  const reactions = vi.fn<NonNullable<UserContextChannel['messageReactions']>>(async () => [])
  const channel: UserContextChannel = {
    adapterId:source.adapterId, account:async () => source.accountId, capabilities:['history','message-reactions'],
    collect, structuredParts:true, messageReactions:reactions,
    messageParts: event => [{ kind:'text', text:event.text }],
    messagePresentation(event) {
      if (event.text === 'card') return { kind:'card', headerSize:1, tone:'info' }
      if (event.text === 'bad') return { kind:'card', headerSize:2 }
      if (event.text === 'chat') return { kind:'chat', title:'Design' }
    },
    needsMessageDetails: event => event.text === 'bundle',
    messageDetails:query
  }
  const context = fixture(false, undefined, quota, [channel])
  await context.host.owner.call('context.source', settings, person)
  const next = (events:ContextSignal[]) => collect.mockResolvedValueOnce({ cursor:String(++n), events, more:false })
  const load = (events:ContextSignal[] = []) => {
    next(events)
    return context.host.owner.call('context.collect', { source }, person)
  }
  const history = () => context.host.owner.call('context.history', { ...read, presentation:true }, person)
  const inspect = () => {
    const db = new DatabaseSync(context.path, { readOnly:true })
    try { return db.prepare('SELECT data FROM personal_message_details').all() } finally { db.close() }
  }
  return { context, query, reactions, channel, load, next, history, inspect }
}

it('projects inert layouts and exact private forward details on the requested page and item only', async () => {
  const { context, query, reactions, load, next, history, inspect } = await opened()
  const event = original('f')
  await load([event, original('c','card',4), original('x','bad',3), original('s','chat',2)])
  expect(query.mock.calls[0]?.slice(0,2)).toEqual([source, [event]])
  expect(reactions.mock.calls[0]?.[4]).toEqual(new Map([['author','Lee']]))
  await vi.waitFor(async () => expect((await history()).events.map(row => row.presentation)).toEqual([
    detail('f').presentation, {kind:'card',headerSize:1,tone:'info'}, undefined, {kind:'chat',title:'Design'}
  ]))
  expect((await history()).events[2]?.parts).toEqual([{kind:'text',text:'bad'}])
  await context.grant()
  next([event])
  await context.sync()
  context.reopen()
  const owner = context.host.owner
  const current = (await history()).events.find(row => row.id === event.id)!
  const item = { source, sequence:current.sequence, rich:'structured' } as const
  expect((await owner.call('context.item', { ...item, presentation:true }, person)).presentation).toEqual(detail('f').presentation)
  expect(await owner.call('context.item', item, person)).not.toHaveProperty('presentation')
  expect(JSON.stringify(await owner.call('context.history', read, person))).not.toContain('private reply')
  expect(JSON.stringify(await owner.call('context.events', ref, person))).not.toContain('private reply')
  expect((await owner.call('context.search', { sources:[source], text:'private reply' }, person)).items).toEqual([])
  await expect(owner.call('context.item', { ...item, presentation:true },
    { ...person, agent:{ hostId:'local',agentSessionId:'reader' } })).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  await load()
  expect(query).toHaveBeenCalledOnce()
  const { senderName:_, ...retired } = event
  next([{ ...retired, deleted:true, text:'', updatedAt:6 }])
  await context.sync()
  expect(inspect()).toEqual([])
})

it('rejects late details from retired versions and revoked sources, and retries missing data on a manual empty page', async () => {
  const { context, query, load, history, inspect } = await opened()
  const first = Promise.withResolvers<ContextMessageDetail[]>()
  query.mockReturnValueOnce(first.promise)
  await load([original('one')])
  const check = query.mock.calls[0]![2]
  await load([{ ...original('one','card'), updatedAt:10, edited:true }])
  await expect(check()).rejects.toThrow()
  first.resolve([detail('one','retired content')])
  const second = Promise.withResolvers<ContextMessageDetail[]>()
  query.mockReturnValueOnce(second.promise)
  await load([original('two')])
  await context.host.owner.call('context.source', { ...settings, enabled:false }, person)
  await expect(query.mock.calls[1]![2]()).rejects.toThrow()
  second.resolve([detail('two','revoked')])
  await context.host.owner.call('context.source', settings, person)
  await vi.waitFor(() => expect(inspect()).toEqual([]))
  expect(JSON.stringify(await history())).not.toMatch(/retired content|revoked/)
  await load()
  expect(query.mock.calls[2]![1].map(event => event.id)).toEqual(['two'])
  await vi.waitFor(() => expect(JSON.stringify(inspect())).toContain('private reply'))
})

it('isolates malformed observations and ambiguous sender labels without hiding a healthy sibling', async () => {
  const { query, reactions, load, history } = await opened()
  query.mockResolvedValueOnce([detail('one',''), detail('two')])
  await load([original('one'), { ...original('two'), senderName:'Another' }])
  expect(reactions.mock.calls[0]?.[4]?.size).toBe(0)
  await vi.waitFor(async () => {
    const rows = (await history()).events
    expect(rows.find(row => row.id === 'two')?.presentation).toEqual(detail('two').presentation)
    expect(rows.find(row => row.id === 'one')?.presentation).toBeUndefined()
  })
  await load()
  expect(query.mock.calls[1]![1].map(event => event.id)).toEqual(['one'])
})

it('never adds remote detail reads to a scheduled page, shared collection, metadata policy or a quota-limited save', async () => {
  const { context, next, query, channel, load } = await opened()
  await context.host.owner.call('context.source', { ...settings, continuous: true }, person)
  const store = new ContextStore(context.path)
  try {
    next([original('a')])
    await new HumanContext({ channel:() => channel,profile:async () => undefined },store).personal({source},person,'scheduled')
  } finally { store.close() }
  await context.host.owner.call('context.source', { ...settings, continuous: false }, person)
  await context.grant()
  next([original('b')])
  await context.sync()
  await context.host.owner.call('context.source', { ...settings, retention:'metadata' }, person)
  await load([original('c')])
  expect(query).not.toHaveBeenCalled()
  const bounded = await opened(1_000_000)
  await bounded.load([original('d')])
  expect(bounded.query).not.toHaveBeenCalled()
  expect((await bounded.history()).events[0]?.text).toBe('bundle')
})

it('keeps rich child content behind the requested presentation for old and current readers of the same archive', async () => {
  const { context, query, load, history } = await opened()
  const entries = [{ author:'S', text:'summary', parts:[{ kind:'text' as const, text:'detail' }] }]
  query.mockResolvedValueOnce([{ messageId:'f', presentation:{kind:'forward', entries} }])
  await load([original('f')])
  const legacy = { kind:'forward', entries:[{author:'S',text:'summary'}] }
  await vi.waitFor(async () => expect((await history()).events[0]?.presentation).toEqual(legacy))
  context.reopen()
  const {owner} = context.host
  const result = await owner.call('context.history',{...read,presentation:'expanded'},person)
  expect(result.events[0]?.presentation).toEqual({ kind:'forward', entries })
  const item = { source, sequence:result.events[0]!.sequence, rich:'structured' } as const
  expect((await owner.call('context.item',{...item,presentation:'expanded'},person)).presentation).toEqual({kind:'forward',entries})
  expect((await owner.call('context.item',{...item,presentation:true},person)).presentation).toEqual(legacy)
  expect(query).toHaveBeenCalledOnce()
})

it('validates the card against the full projection before omitting optional emoji for compact clients', async () => {
  const { context, channel, load, history } = await opened()
  channel.messageParts = () => [
    {kind:'text',text:'Review',style:{role:'title'}},
    {kind:'text',text:'[Approved]',style:{role:'emoji',glyph:'👍'}},
    {kind:'text',text:'@Kai',style:{role:'mention',mentionId:'actor'}}
  ]
  channel.messagePresentation = (_event, parts) => parts.some(part => 'style' in part && part.style?.glyph)
    ? {kind:'card',headerSize:1} : undefined
  await load([{...original('card','Review'),mentions:['actor']}])
  const compact = (await history()).events[0]!
  const full = (await context.host.owner.call('context.history',{...read,presentation:'expanded'},person)).events[0]!
  expect(compact.presentation).toEqual({kind:'card',headerSize:1})
  expect(full.presentation).toEqual(compact.presentation)
  expect(compact.parts?.[1]).toEqual({kind:'text',text:'[Approved]',style:{role:'emoji'}})
  expect(full.parts?.[1]).toMatchObject({style:{glyph:'👍'}})
  expect(full.parts?.[2]).toEqual({kind:'text',text:'@Kai',style:{role:'mention'}})
  expect(compact.parts?.[2]).toEqual(full.parts?.[2])
  const item = {source,sequence:full.sequence,rich:'structured'} as const
  expect((await context.host.owner.call('context.item',{...item,presentation:'expanded'},person)).parts).toEqual(full.parts)
  const identified = (await context.host.owner.call('context.history',{...read,presentation:'identified'},person)).events[0]!
  expect(identified.parts?.[1]).toEqual(full.parts?.[1])
  expect(identified.parts?.[2]).toMatchObject({style:{role:'mention',mentionId:'actor'}})
  expect((await context.host.owner.call('context.item',{...item,presentation:'identified'},person)).parts).toEqual(identified.parts)
  expect(JSON.stringify(await context.host.owner.call('context.history',read,person))).not.toContain('👍')
})
