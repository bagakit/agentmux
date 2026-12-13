import { expect, it, vi } from 'vitest'
import type { ContextSignal } from '@agentmux/core'
import { feishuMessageParts, feishuResourceType } from '../src/human/feishu-content.js'
import { readMessageResource } from '../src/human/message-resource.js'

const event: ContextSignal = { id:'om_1', senderId:'ou_1', at:1, kind:'post', text:'', resources:['img_1','file_1'] }

it('keeps post order, mentions, topic links, media and title without exposing native markup as prose', () => {
  const content = {zh_cn:{title:'Launch', content:[
    [{tag:'at',user_name:'K'}, {tag:'text', text:' see '}, {tag:'a',href:'https://example.org',text:'Brief'}],
    [{tag:'img', image_key:'img_1'}, {tag:'media',file_key:'file_1',file_name:'Cut.mp4'}]
  ]}}
  expect(feishuMessageParts({...event,text:JSON.stringify(content)})).toEqual([
    {kind:'text',text:'Launch\n@K see '},{kind:'link',text:'Brief',href:'https://example.org'},{kind:'text',text:'\n'},
    {kind:'image',resourceId:'img_1'},{kind:'video',resourceId:'file_1',name:'Cut.mp4'}])
})

it('renders card markdown and safe labels without authorizing arbitrary resources or actions', () => {
  const card = {header:{title:{tag:'plain_text',content:'Report'}},body:{elements:[
    {tag:'markdown',content:'See [results](https://example.org/1)'}, {tag:'img',img_key:'not-saved'},
    {tag:'button',text:{content:'Open'},url:'file:///tmp/private'}]}}
  const plain = feishuMessageParts({...event,kind:'card',resources:[],text:JSON.stringify(card)}, false)
  expect(plain).toContainEqual({kind:'link',text:'results',href:'https://example.org/1'})
  const parts = feishuMessageParts({...event,kind:'card',resources:[],text:JSON.stringify(card)})!
  expect(parts).toContainEqual({kind:'text',format:'markdown',text:'See [results](https://example.org/1)'})
  expect(JSON.stringify(parts)).not.toMatch(/private|not-saved/)
  expect(parts.at(-1)).toMatchObject({text:expect.stringContaining('Open')})
})

it('reads localized card fields once, preferring valid translations and preserving the plain fallback', () => {
  const card = { schema: '2.0', header: { title: { tag: 'plain_text', content: 'Report', i18n_content: { zh_cn: '周报' } } },
    body: { elements: [
      { tag: 'markdown', content: 'Fallback', i18n_content: { zh_cn: '  ', en_us: 'Changes' } },
      { tag: 'button', text: { tag:'plain_text', i18n_content: { ja_jp: '開く' } }, url: 'https://example.org/report' },
      { tag: 'plain_text', content: 'End', i18n_content: { zh_cn: false } }
    ] } }
  const parts = feishuMessageParts({ ...event, kind: 'card', resources: [], text: JSON.stringify(card) })!
  expect(parts.filter(p => p.kind === 'text').map(p => p.text).join('').split(/\s+/u).filter(Boolean))
    .toEqual(['周报', 'Changes', 'End'])
  expect(parts).toContainEqual({ kind: 'link', text: '開く', href: 'https://example.org/report' })
})

it('does not promote blank card separators to content or double a native mention prefix', () => {
  const blank = { header: { title: { tag: 'plain_text', content: '' } }, elements: [{ tag: 'hr' }] }
  expect(feishuMessageParts({ ...event, kind: 'card', resources: [], text: JSON.stringify(blank) })).toBeUndefined()
  const body = { content: [[{ tag: 'at', user_id: '@_user_1' }, { tag: 'text', text: ' 请确认' }]] }
  for (const post of [body, { zh_cn: body.content }])
    expect(feishuMessageParts({ ...event, resources: [], text: JSON.stringify(post) })).toEqual([{ kind: 'text', text: '@_user_1 请确认' }])
})

it('recognizes file names, media posters and binary resource types only for an exact saved key', () => {
  const video = { ...event, kind:'video' as const, text:'{"image_key":"img_1","file_key":"file_1","file_name":"movie.mp4"}' }
  expect(feishuResourceType(video,'file_1')).toBe('file')
  expect(feishuResourceType(video,'img_1')).toBe('image')
  expect(() => feishuResourceType(video,'unknown')).toThrow()
  expect(() => feishuResourceType({...video,id:'../files'},'file_1')).toThrow()
  expect(feishuMessageParts(video)).toContainEqual({kind:'video',name:'movie.mp4',resourceId:'file_1'})
})

it('stops a chunked binary response over budget and refuses platform error payloads', async () => {
  const cancel = vi.fn()
  const stream = new ReadableStream({pull(controller) { controller.enqueue(new Uint8Array(1024*1024)) },cancel})
  await expect(readMessageResource(new Response(stream))).rejects.toThrow('8 MiB')
  expect(cancel).toHaveBeenCalledTimes(1)
  await expect(readMessageResource(Response.json({error:'private'}))).rejects.toThrow('8 MiB')
})

it('renders system templates from local names, preserving unknown fields without executing actions', () => {
  const template = '{from_user} invited {to_user} to {chat_name}.'
  const body = { template, from_user: [{ name: 'A' }], to_user: [{ name: 'B' }, { name: 'C' }],
    action: { url: 'https://example.org/private' } }
  expect(feishuMessageParts({ ...event, kind: 'other', resources: [], text: JSON.stringify(body) }))
    .toEqual([{ kind: 'text', text: 'A invited B, C to {chat_name}.' }])
  const notice = { message_template: '{user} joined', content_values: { user: { i18n_text: { zh_cn: '甲', en_us: 'A' } } } }
  expect(feishuMessageParts({ ...event, kind: 'other', resources: [], text: JSON.stringify(notice) }))
    .toEqual([{ kind: 'text', text: '甲 joined' }])
})

it('projects a localized card, table and Lark markdown with inert nested controls', () => {
  const card = { body: { elements: [
    { tag: 'markdown', content: '<at id=ou_mary>Mary</at> [Report](https://example.org/report)' },
    { tag: 'table', columns: [{ name: 'item', display_name: 'Task' }, { name: 'count', display_name: 'Open' }],
      rows: [{ count: 0, hidden: 'private', item: 'Review' }] },
    { tag: 'button', property: { text: { tag: 'plain_text', property: { content: 'Fallback', i18nContent: { zh_cn: '确认' } } },
      behaviors: [{ type: 'callback', value: 'secret' }] } }
  ] } }
  const parts = feishuMessageParts({ ...event, kind: 'card', resources: [], text: JSON.stringify(card) })
  expect(parts).toEqual([
    { kind: 'text', format: 'markdown', text: '@Mary [Report](https://example.org/report)' },
    { kind: 'text', text: '\n' },
    { kind: 'table', header: ['Task', 'Open'], rows: [['Review', '0']] },
    { kind: 'text', text: '\n确认' }
  ])
})

it('keeps post code literal and markdown links clickable without promoting action data', () => {
  const content = [[{ tag: 'md', text: '[Plan](https://example.org/plan)' }],
    [{ tag: 'code_block', text: '@_user_1 [literal](https://example.org/code)' }]]
  expect(feishuMessageParts({ ...event, resources: [], text: JSON.stringify({ content }) })).toEqual([
    { kind: 'text', format: 'markdown', text: '[Plan](https://example.org/plan)' },
    { kind: 'text', text: '\n' },
    { kind: 'text', format: 'code', text: '@_user_1 [literal](https://example.org/code)' }
  ])
})

it('keeps oversized repeated labels in their original form and never expands undeclared table cells', () => {
  const placeholder = '@_user_1'
  const text = (placeholder + ' ').repeat(6000)
  const label = { key: placeholder, name: 'a'.repeat(256) }
  expect(feishuMessageParts({ ...event, kind: 'text', text, mentions: ['ou_1'], mentionLabels: [label] })).toBeUndefined()
  const table = { tag: 'table', columns: [{ name: 'a' }, { name: 'a' }], rows: [{ a: true, b: 'private' }] }
  expect(feishuMessageParts({ ...event, kind: 'card', resources: [], text: JSON.stringify(table) }))
    .toEqual([{ kind: 'table', header: ['a'], rows: [['true']] }])
})

it('keeps an entire native markdown block including its link and code spans without promoting ordinary text', () => {
  const text = '**Read [label](https://example.org/report)** and `code`'
  const body = { elements: [
    {tag:'plain_text',content:text}, {tag:'div', text:{tag:'lark_md', content:text}},
    {tag:'markdown',property:{content:'Default',i18nContent:{zh_cn:'**本周**'}}}
  ] }
  const input = { ...event,kind:'card' as const,resources:[],text:JSON.stringify(body) }
  expect(feishuMessageParts(input)).toEqual([
    {kind:'text',text:text+'\n'}, {kind:'text',format:'markdown',text},
    {kind:'text',text:'\n'}, {kind:'text',format:'markdown',text:'**本周**'}
  ])
  expect(input.text).toBe(JSON.stringify(body))
})

it('preserves visible cells, including multiline content and literal delimiters, and drops unknown fields', () => {
  const table = {tag:'table',columns:[{name:'title'},{name:'value'}],rows:[
    {title:{tag:'plain_text', content:'**not**'},value:'one\ntwo\tthree',secret:'hidden'},
    {title:{tag:'a',text:'Review',href:'file:///private'},value:false}
  ]}
  expect(feishuMessageParts({...event,resources:[],text:JSON.stringify(table)})).toEqual([
    {kind:'table',header:['title','value'],rows:[['**not**','one\ntwo\tthree'],['Review','false']]}
  ])
})
