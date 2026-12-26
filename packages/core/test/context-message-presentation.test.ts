import { expect, it } from 'vitest'
import { parseUserContextParams, parseUserContextResult } from '../src/context/amux.js'
import { checkParts, type ContextMessagePart } from '../src/context/message-content.js'
import { parseContextSignal } from '../src/context/human.js'
import { parseContextMessageDetail, parseContextMessagePresentation } from '../src/context/message-presentation.js'

const source = { adapterId: 'fixture', accountId: 'a', channelId: 'room' }
const legacy = { source, recent: true, bodies: true, rich: 'structured' } as const
const request = { ...legacy, presentation: true } as const
const item = { source, sequence: 7, rich: 'structured', presentation: true } as const
const event = { id: 'm', senderId: 'author', at: 12, text: 'Hello', kind: 'text' } as const
const preview = { ...event, sequence: 7, truncated: false }
const parts = [{ kind:'text', text:'Header' }, { kind:'text', text:'Go', style:{ role:'action' } }] as const
const card = { kind:'card', headerSize:1, tone:'teal', actions:[{ index:1, appearance:'primary' }] }
const forward = { kind:'forward', entries:[{ author:'Sam', text:'a\nb', at:21 }], total:2, truncated:true }

it('opts into private, inert layouts on structured full reads only', () => {
  expect(parseUserContextParams('context.history', request)).toEqual(request)
  expect(parseUserContextParams('context.item', item)).toEqual(item)
  for (const presentation of [card, forward, {kind:'chat',title:'Design'}, {kind:'contact',title:'Lee'}]) {
    const full = { source, event, parts, presentation, sequence:7 }
    const page = { source, events:[{ ...preview, presentation, parts }], next:null }
    expect(parseUserContextResult('context.history', page, request)).toEqual(page)
    expect(parseUserContextResult('context.item', full, item)).toEqual(full)
    expect(() => parseUserContextResult('context.history', page, legacy)).toThrow()
    expect(() => parseUserContextResult('context.item', full, { source, sequence:7, rich:'structured' })).toThrow()
    expect(() => parseContextSignal({ ...event, presentation })).toThrow()
  }
  for (const change of [{ rich:'detailed' }, { presentation:false }, { recent:false }, { bodies:false }])
    expect(() => parseUserContextParams('context.history', { ...request, ...change })).toThrow()
  expect(() => parseUserContextParams('context.item', { ...item, rich:true })).toThrow()
  for (const change of [{ truncated:true }, { text:'', retained:'metadata' }, { text:'', deleted:true }, { kind:'document', text:'' }]) {
    expect(() => parseUserContextResult('context.history', {
      source, next:null, events:[{ ...preview, ...change, presentation:forward }]
    }, request)).toThrow()
  }
})

it('binds card ranges and action roles to checked parts and excludes executable or misleading fields', () => {
  expect(() => parseContextMessagePresentation({ kind:'card', headerSize:3 }, parts)).toThrow()
  for (const change of [ { headerSize:-1 }, { tone:'url(x)' }, { actions:[] },
    { actions:[{ index:0, appearance:'danger' }] }, { actions:[{ index:1, appearance:'foo' }] },
    { actions:[{ index:1, appearance:'danger', callback:'send' }] }, { actions:[...card.actions, ...card.actions] }])
    expect(() => parseContextMessagePresentation({ ...card, ...change }, parts)).toThrow()
  for (const first of [{ kind:'columns', sizes:[1,1] }, { kind:'text', format:'code', text:'x' },
    { kind:'text', disclosure:{ size:1, expanded:true }, text:'x' }] satisfies ContextMessagePart[])
    expect(() => parseContextMessagePresentation(card, [first, parts[1]])).toThrow()
  for (const format of ['markdown','code'] as const)
    expect(() => parseContextMessagePresentation(card, [parts[0], { ...parts[1], format }])).toThrow()
  expect(() => parseContextMessageDetail({ messageId:'m', presentation:card })).toThrow()
  for (const presentation of [{ kind:'chat', title:'x', channelId:'secret' }, { kind:'contact', title:'a\nb' },
    { ...forward, total:0 }, { ...forward, entries:[{ text:'x', userId:'secret' }] }, { ...forward, entries:[] },
    { ...forward, entries:[{ author:'\u202Ebad', text:'x' }] }, { ...forward, entries:Array(51).fill({text:'x'}) }])
    expect(() => parseContextMessageDetail({ messageId:'m', presentation })).toThrow()
})

it('bounds UTF-8 payloads per original and per page', () => {
  const entry = { text:'文'.repeat(2000) }
  const presentation = { kind:'forward', entries:Array(5).fill(entry) }
  expect(() => parseContextMessagePresentation({ ...presentation, entries:Array(6).fill(entry) })).toThrow()
  const events = Array.from({ length:5 }, (_, i) => ({ ...preview, sequence:7-i, id:String(i), presentation }))
  const page = { source, next:null, events:events.slice(0,4) }
  expect(parseUserContextResult('context.history', page, request)).toEqual(page)
  expect(() => parseUserContextResult('context.history', { ...page, events }, request)).toThrow()
})

it('requires explicit expanded projection consent for structured children', () => {
  const presentation = { kind:'forward', entries:[{ text:'fallback', parts:[{kind:'text',text:'saved'}] }] }
  const single = { source, sequence:7, event, presentation }
  const page = { source, events:[{ ...preview, presentation }], next:null }
  expect(() => parseUserContextResult('context.history', page, request)).toThrow()
  expect(() => parseUserContextResult('context.item', single, item)).toThrow()
  const expanded = parseUserContextParams('context.history', {...request,presentation:'expanded'})
  expect(parseUserContextResult('context.history', page, expanded)).toEqual(page)
  expect(parseUserContextResult('context.item', single, {...item,presentation:'expanded'})).toEqual(single)
  expect(() => parseUserContextParams('context.item', {...item, presentation:'expanded', rich:'styled'})).toThrow()
})

it('validates the private forward tree, same-group quotes and content-only cards under one budget', () => {
  const nested = {kind:'forward', entries:[{text:'Inside'}]}
  const rich = {kind:'forward', entries:[{text:'One',forward:nested},{text:'Two',replyTo:0,parts,card},
    {text:'Three',replyTo:null,truncated:true}]}
  expect(parseContextMessagePresentation(rich)).toBe(rich)
  expect(() => parseContextMessagePresentation(rich,undefined,false)).toThrow()
  const wrapper = (child:object) => ({kind:'forward',entries:[{text:'Inside',forward:child}]})
  for (const change of [{parts:[{kind:'image',resourceId:'img_private'}]}, {parts:[{kind:'link',href:'file:///private',text:'Local'}]},
    {parts:[{kind:'columns',sizes:[1,1]}]}, {card}, {parts,card:nested}, {parts,card:{kind:'card',headerSize:3}},
    {replyTo:1},{replyTo:-1},{replyTo:1.5},{forward:{kind:'chat',title:'Other'}},{truncated:false}])
    expect(() => parseContextMessagePresentation({ ...rich, entries:[{text:'One'},{text:'Two',...change}] })).toThrow()
  expect(() => parseContextMessagePresentation(wrapper(wrapper(wrapper(nested))))).toThrow()
  expect(() => parseContextMessagePresentation(wrapper({kind:'forward',entries:Array(50).fill({text:'x'})}))).toThrow()
})

it('accepts a glyph only on negotiated structured native emoji, preserving the original words', () => {
  const button = (style: object) => [{kind:'text',text:'[Wave]',style}]
  const icon = {role:'emoji',glyph:'👋'}
  expect(() => checkParts(button(icon),event,'structured')).not.toThrow()
  expect(() => checkParts(button(icon),event,'structured',false)).toThrow()
  for (const style of [{glyph:'👋'},{...icon,role:'action'},{...icon,glyph:'\n'},{...icon,glyph:'not an emoji'},
    {...icon,glyph:'👋'.repeat(33)}]) expect(() => checkParts(button(style),event,'structured')).toThrow()
})
