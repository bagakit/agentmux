import { expect, it, vi } from 'vitest'
import { contextTableText, parseContextSignal, type ContextSignal } from '@agentmux/core'
import { feishuMessageParts, feishuResources, feishuResourceType } from '../src/human/feishu-content.js'
import { createFeishuCliContextChannel, createFeishuContextChannel } from '../src/human/index.js'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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

it('bounds inline reads but streams large verified message originals without loading the whole movie', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feishu-movie-'))
  const source = { adapterId: 'feishu', accountId: 'ou_owner', channelId: 'oc_chat' }
  const channel = createFeishuContextChannel(dir)
  const video = { ...event, kind: 'video' as const, text: '{"file_key":"file_1"}' }
  const fetcher = vi.fn<typeof fetch>()
  const reply = (response: Response) => fetcher
    .mockResolvedValueOnce(Response.json({ code: 0, data: { open_id: source.accountId } })).mockResolvedValueOnce(response)
  const current = async () => {}
  vi.stubGlobal('fetch', fetcher)
  vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', undefined)
  try {
    writeFileSync(join(dir, 'feishu-user-token'), 'demo-token', { mode: 0o600 })
    const cancel = vi.fn()
    const stream = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1024 * 1024)) }, cancel })
    reply(new Response(stream))
    await expect(channel.resource!(source, video, 'file_1', current)).rejects.toThrow(/8 MiB.*Save/)
    expect(cancel).toHaveBeenCalledTimes(1)
    reply(Response.json({error:'private'}))
    await expect(channel.resource!(source, video, 'file_1', current)).rejects.toMatchObject({code:'CONTROL_UNAVAILABLE'})

    let pulled = 0
    reply(new Response(new ReadableStream({
      pull(c) {
        if (pulled === 10) c.close()
        else c.enqueue(new Uint8Array(1024 * 1024).fill(++pulled))
      }
    }, { highWaterMark: 0 }), { headers: { 'content-length': String(10 * 1024 * 1024) } }))
    let length = 0
    for await (const bytes of channel.streamResource!(source, video, 'file_1', current, new AbortController().signal)) {
      expect(pulled).toBe(1 + Math.floor(length / 1048576))
      expect(bytes.length).toBeLessThanOrEqual(256 * 1024)
      expect(bytes[0]).toBe(pulled)
      length += bytes.length
    }
    expect(length).toBe(10 * 1024 * 1024)
    expect(fetcher.mock.calls.at(-1)).toEqual([
      'https://open.feishu.cn/open-apis/im/v1/messages/om_1/resources/file_1?type=file',
      expect.objectContaining({ redirect: 'error', headers: { authorization: 'Bearer demo-token' } })
    ])
  } finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  }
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
    { kind: 'text', text: '\n' },
    { kind: 'text', text: '确认', format: 'literal' }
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

it.each(['card','post'] as const)('preserves the original %s and marks only the table beyond the cell limit', kind => {
  const table = {tag:'table',columns:[{name:'v'}],rows:Array.from({length:2047}, () => ({v:1}))}
  function saved() {
    const body = kind === 'card' ? {elements:['Before',table,'After']} : {content:[['Before'],[table],['After']]}
    return parseContextSignal({...event,kind,text:JSON.stringify(body)})
  }
  const exact = saved()
  table.rows.push({v:2})
  const over = saved()
  const original = JSON.stringify(over)
  for (const channel of [createFeishuContextChannel(),createFeishuCliContextChannel()]) {
    for (const mode of [false,true,'styled','structured'] as const) {
      const full = channel.messageParts!(exact,mode)!.find(part => part.kind === 'table')
      expect(full?.rows).toHaveLength(2047)
      const parts = channel.messageParts!(over,mode)!
      expect(parts.map(part => 'text' in part ? part.text : part.kind).join(''))
        .toBe('Before\nTable too large to display. See the original content.\nAfter')
    }
  }
  expect(JSON.stringify(over)).toBe(original)
})

it.each([false,true])('checks table text after expanding mentions, with surrounding content %s', surrounded => {
  const originalCell = '@_user_1 '.repeat(255) + 'x'.repeat(254)
  function saved(extra: string) {
    const table = {tag:'table',columns:[{name:'v'}],rows:[{v:{tag:'lark_md',content:originalCell + extra},private:'hidden'}]}
    const body = surrounded ? {elements:['Before',table,'After']} : table
    return parseContextSignal({...event,kind:'card',text:JSON.stringify(body),mentions:['ou_1'],
      mentionLabels:[{key:'@_user_1',name:'a'.repeat(254)}]})
  }
  const exact = saved('')
  const over = saved('!')
  const original = JSON.stringify(over)
  for (const channel of [createFeishuContextChannel(),createFeishuCliContextChannel()]) {
    const part = channel.messageParts!(exact,'structured')!.find(part => part.kind === 'table')
    expect(part?.kind === 'table' && contextTableText(part).length).toBe(65536)
    const parts = channel.messageParts!(over,'structured')!
    expect(parts).toContainEqual({kind:'text',text:'Table too large with expanded names. Showing original mentions.',style:{role:'note'}})
    expect(parts.find(part => part.kind === 'table')).toEqual({kind:'table',header:['v'],rows:[[originalCell + '!']]})
    if (surrounded) expect(parts.map(part => 'text' in part ? part.text : part.kind).join(''))
      .toMatch(/^Before\nTable .*\ntable\nAfter$/)
  }
  expect(JSON.stringify(over)).toBe(original)
})

it.each(['card','post'] as const)('keeps a visible %s translation ahead of a cell limit warning', kind => {
  const table = {tag:'table',columns:[{name:'v'}],rows:Array(2048).fill({})}
  const wrap = (node: unknown) => kind === 'card' ? {elements:[node]} : {content:[[node]]}
  const zh_cn = wrap(table)
  const body = {zh_cn,en_us:wrap({tag:'img',img_key:'img_1'})}
  expect([...feishuResources(kind,body).keys()]).toEqual(['img_1'])
  const parts = (body: unknown) => feishuMessageParts({...event,kind,text:JSON.stringify(body)},'structured')
  expect(parts(body)).toEqual([{kind:'image',resourceId:'img_1'}])
  expect(parts({zh_cn})).toEqual([{kind:'text',text:'Table too large to display. See the original content.',style:{role:'note'}}])
})

it('reads native post marks only on a styled read and keeps blank paragraphs and code literal', () => {
  const content = { title: '标题', content: [[
    { tag: 'text', text: 'A', style: ['bold','bold','italic','background:red'] },
    { tag: 'a', text: 'B', href: 'https://example.org/', style: ['underline','lineThrough'] },
    { tag: 'at', user_id: '@_user_1', style: ['bold'] }
  ], [], [{ tag: 'code_block', text: 'x < 3\n@_user_1' }]] }
  const saved = { ...event, text: JSON.stringify({ post: { zh_cn: content } }), mentions: ['ou_peer'],
    mentionLabels: [{ key: '@_user_1', name: 'Lin' }] }
  expect(feishuMessageParts(saved, 'styled')).toEqual([
    { kind: 'text', text: '标题', style: { role: 'title' } }, { kind: 'text', text: '\n' },
    { kind: 'text', text: 'A', style: { marks: ['bold','italic'] } },
    { kind: 'link', text: 'B', href: 'https://example.org/', style: { marks: ['underline','strike'] } },
    { kind: 'text', text: '@Lin', style: { marks: ['bold'], role: 'mention' } },
    { kind: 'text', text: '\n\n' }, { kind: 'text', format: 'code', text: 'x < 3\n@_user_1' }
  ])
  for (const rich of [false, true]) expect(feishuMessageParts(saved, rich)).toEqual([
    { kind: 'text', text: '标题\nA' }, { kind: 'link', text: 'B', href: 'https://example.org/' },
    { kind: 'text', text: '@Lin\n\n' }, { kind: 'text', format: 'code', text: 'x < 3\n@_user_1' }
  ])
})

it('selects one meaningful post translation and preserves repeated image positions from historical records', () => {
  const image = { tag: 'img', image_key: 'cover' }
  const valid = { content: [[image, {tag:'text',text:' / '}, image]] }
  const other = { content: [[{ tag: 'img', image_key: 'img_other' }]] }
  for (const post of [
    { en_us: other, 'zh-CN': valid },
    { zh_cn: { content: [[], [{ tag:'text', text:' ' }]] }, en_us: valid, ja_jp: other },
    { zh_cn: { title:'', content:[] }, en_us: {content_v2: valid.content}, ja_jp: other }
  ]) {
    const saved = { ...event, text: JSON.stringify(post), resources: ['img_other','cover'] }
    expect(feishuMessageParts(saved)).toEqual([{kind:'image',resourceId:'cover'}, {kind:'text',text:' / '},
      {kind:'image',resourceId:'cover'}])
    expect(feishuResourceType(saved,'cover')).toBe('image')
    expect(() => feishuResourceType(saved,'img_other')).toThrow()
  }
})

it('chooses post translations and body versions by decoded text or visible native media only', () => {
  const blank = [[{tag:'text',text:'&nbsp;&#x20;',un_escape:true},{tag:'img',image_key:'../invalid'},
    {tag:'text',image_key:'img_hidden'},{tag:'md',text:'<br>&nbsp;'}]]
  const content = [[{tag:'text',text:'Report'},{tag:'img',image_key:'img_report'}]]
  const other = {content:[[{tag:'img',image_key:'img_other'}]]}
  for (const post of [
    {zh_cn:{content:blank},en_us:{content},ja_jp:other},
    {post:{zh_cn:{content_v2:blank,content},en_us:other}},
    {content_v2:blank,content}
  ]) {
    expect([...feishuResources('post',post).keys()]).toEqual(['img_report'])
    const saved = {...event,text:JSON.stringify(post),resources:['img_other','img_hidden','img_report']}
    for (const rich of [true,false,'styled'] as const) expect(feishuMessageParts(saved,rich)).toEqual([
      {kind:'text',text:'Report'},{kind:'image',resourceId:'img_report'}
    ])
    expect(feishuResourceType(saved,'img_report')).toBe('image')
    expect(() => feishuResourceType(saved,'img_other')).toThrow()
    expect(() => feishuResourceType(saved,'img_hidden')).toThrow()
  }
  const escaped = {zh_cn:{content:[[{tag:'text',text:'&amp;nbsp;',un_escape:true}]]},en_us:other}
  expect(feishuMessageParts({...event,text:JSON.stringify(escaped)})).toEqual([{kind:'text',text:'&nbsp;'}])
})

it('keeps independent media and checks historical keys against the actual rendered card', () => {
  const card = {elements:[
    {tag:'button', text:{tag:'plain_text',content:'Read'}, value:{image_key:'img_action'}},
    {tag:'img', img_key:'picture'}
  ]}
  const old = {...event, kind:'card' as const, resources:['img_action','picture'], text:JSON.stringify(card)}
  expect(feishuMessageParts(old)).toEqual([
    {kind:'text',text:'Read',format:'literal'},{kind:'text',text:'\n'},{kind:'image',resourceId:'picture'}
  ])
  expect(feishuResourceType(old,'picture')).toBe('image')
  expect(() => feishuResourceType(old,'img_action')).toThrow()
  const audio = {...event,kind:'audio' as const,resources:['img_audio'],text:'{"file_key":"img_audio","file_name":"voice.ogg"}'}
  expect(feishuMessageParts(audio)).toEqual([{ kind:'audio',resourceId:'img_audio',name:'voice.ogg' }])
  expect(feishuResourceType(audio,'img_audio')).toBe('file')
})

it('reads the display values of system notice groups without exposing identifiers or actions', () => {
  const notice = { message_template: '{actor} invited {users} / {unknown}', content_values: {
    actor:{ name:'A' },
    users:{ items:[{text:'first',i18n_text:{zh_CN:'甲',en_us:'One'}},{text:'乙',action:{text:'hidden'}},{id:'ou_hidden'}] }
  } }
  expect(feishuMessageParts({ ...event, kind:'other', text:JSON.stringify(notice) }))
    .toEqual([{ kind:'text', text:'A invited 甲, 乙 / {unknown}' }])
})

it('preserves readable text when the original post fits but the style runs exceed the response limit', () => {
  const rows = Array.from({length:1050}, (_,i) => ({ tag:'text', text:'a', style:[i % 2 ? 'bold' : 'italic'] }))
  const text = JSON.stringify({content:[rows]})
  expect(text.length).toBeLessThan(65536)
  expect(feishuMessageParts({...event,text}, 'styled')).toEqual([{kind:'text', text:'a'.repeat(rows.length)}])
})

it('falls back to the full readable panel and literal controls if styled parts exceed the response limit', () => {
  const runs = Array.from({length:1050},() => ({tag:'text',text:'x',style:['bold']}))
  const caption = 'https://example.org/option'
  const panel = {tag:'collapsible_panel',header:{title:{tag:'plain_text',content:'Details'}},elements:[
    runs,{tag:'overflow',options:[{text:{tag:'plain_text',content:caption},value:'private'}]}
  ]}
  const text = JSON.stringify({elements:[panel,{tag:'plain_text',content:'Tail'}]})
  expect(text.length).toBeLessThan(65536)
  const saved = {...event,kind:'card' as const,text}
  const parts = [{kind:'text',text:'Details\n'+'x'.repeat(runs.length)+'\n'},
    {kind:'text',text:caption,format:'literal'},{kind:'text',text:'\nTail'}]
  expect(feishuMessageParts(saved,'styled')).toEqual(parts)
  expect(feishuMessageParts(saved,true)).toEqual(parts)
})

it('reads a legacy post text beside its attachments without duplicating the newer body', () => {
  const post = { title:'Report', text:'original text', file_attachments:[{key:'file_old',name:'Report.pdf'}] }
  const file = {kind:'file',resourceId:'file_old',name:'Report.pdf'}
  const saved = (value:object) => ({...event, resources:['file_old'], text:JSON.stringify(value)})
  expect(feishuMessageParts(saved(post), 'styled')).toEqual([
    {kind:'text',text:'Report',style:{role:'title'}},{kind:'text',text:'\noriginal text'},file
  ])
  expect(feishuMessageParts(saved({zh_cn:{text:'中文',content:[]},en_us:post}))).toEqual([{kind:'text',text:'中文'}])
  expect(feishuMessageParts(saved({...post,content:[[{tag:'text',text:'Latest'}]]}))).toEqual([
    {kind:'text',text:'Report\nLatest'},file
  ])
})

it('selects attachment-only posts and reads only their own and common files across saved envelopes', () => {
  const common = {key:'file_common',name:'common.pdf'}
  const chosen = {file_key:'file_zh',file_name:'中文.pdf'}
  const other = {text:'Other',file_attachments:[{key:'file_en',name:'English.pdf'}]}
  const variants = {zh_cn:{file_attachments:[chosen]},en_us:other}
  for (const post of [
    {...variants,file_attachments:[common]},
    {post:{...variants,file_attachments:[common]}},
    {post:variants,file_attachments:[common]},
    {post:variants,file_attachments:[chosen,common]}
  ]) {
    expect([...feishuResources('post',post).keys()]).toEqual(['file_zh','file_common'])
    const saved = {...event,text:JSON.stringify(post),resources:['file_zh','file_common','file_en']}
    expect(feishuMessageParts(saved)).toEqual([
      {kind:'file',resourceId:'file_zh',name:'中文.pdf'}, {kind:'file',resourceId:'file_common',name:'common.pdf'}
    ])
    expect(feishuResourceType(saved,'file_zh')).toBe('file')
    expect(feishuResourceType(saved,'file_common')).toBe('file')
    expect(() => feishuResourceType(saved,'file_en')).toThrow()
  }
})

it('keeps native inline code separate from neighboring prose even without style hints', () => {
  const value = 'https://example.org/'
  const prose = {kind:'text',text:value}
  const saved = {...event, text:JSON.stringify({content:[[
    {tag:'text',text:value},{tag:'text',text:value,style:['inline_code','bold']},{tag:'text',text:value}
  ]]})}
  expect(feishuMessageParts(saved,'styled')).toEqual([prose,{...prose,style:{marks:['code','bold']}},prose])
  expect(feishuMessageParts(saved,true)).toEqual([prose,{...prose,format:'literal'},prose])
  expect(feishuMessageParts(saved,false)).toEqual([{kind:'text',text:value.repeat(3)}])
})

it('preserves inline code and declared table semantics when a styled post exceeds the part budget', () => {
  const runs = Array.from({length:1050}, () => ({tag:'text',text:'x',style:['bold']}))
  const value = 'https://example.org/'
  const table = {tag:'table',columns:[{name:'doc',data_type:'lark_md'}],rows:[{doc:`[Doc](${value})`}]}
  const text = JSON.stringify({content:[[...runs,{tag:'text',style:['code'],text:value},table]]})
  expect(text.length).toBeLessThan(65536)
  expect(feishuMessageParts({...event,text},'styled')).toEqual([
    {kind:'text',text:'x'.repeat(runs.length)},{kind:'text',text:value,format:'literal'},
    {kind:'table',header:['doc'],rows:[[`[Doc](${value})`]],markdownColumns:[0]}
  ])
})

it('annotates only native post mentions, keeping lookalike prose literal', () => {
  const content = [[{tag:'text',text:'Ask @Lin or '},{tag:'at',user_name:'Lin'}]]
  const saved = {...event, text:JSON.stringify({content})}
  expect(feishuMessageParts(saved,'styled')).toEqual([
    {kind:'text',text:'Ask @Lin or '},{kind:'text',text:'@Lin',style:{role:'mention'}}
  ])
  expect(feishuMessageParts(saved)).toEqual([{kind:'text',text:'Ask @Lin or @Lin'}])
})

it('converts complete native paragraphs before Markdown parsing and preserves code, empty lines and explicit links', () => {
  const source = '<p>**开场**</p><p>`<p>literal</p>` and <at id=ou_peer>Sam</at></p><p>[More](https://example.org)</p>'
  const body = { content:[[{tag:'md',text:source}]] }
  const card = { body:{elements:[{tag:'markdown',content:source}]} }
  for (const data of [{kind:'post' as const,text:JSON.stringify(body)}, {kind:'card' as const,text:JSON.stringify(card)}]) {
    const message = { ...event, ...data }
    expect(feishuMessageParts(message, 'structured')).toEqual([
      {kind:'text',format:'markdown',text:'**开场**\n\n`<p>literal</p>` and @Sam\n\n[More](https://example.org)'}
    ])
    expect(feishuMessageParts(message, false)).toContainEqual({kind:'link',text:'More',href:'https://example.org'})
  }
  const post = {content:[[{tag:'text',text:'<p>one</p><p></p><p>three</p>'}]]}
  expect(feishuMessageParts({...event,text:JSON.stringify(post)},'styled')).toEqual([{kind:'text',text:'one\n\nthree'}])
})

it('keeps literal, ambiguous, escaped or attributed tags inert in messages and code', () => {
  const literal = '<p>example</p><p>body</p>'
  for (const value of ['Use <p> as a tag', '<p>open', '<p>one</p> body <p>two</p>',
    '<p onclick="ignored">one</p><p>two</p>', '<p>one<p>two</p>', '&lt;p&gt;one&lt;/p&gt;', 'Show <p>example</p>']) {
    const post = {content:[[{tag:'text',text:value}]]}
    expect(feishuMessageParts({...event,text:JSON.stringify(post)},'structured')).toEqual([{kind:'text',text:value}])
  }
  const post = {content:[[{tag:'text',style:['inline_code'],text:literal},{tag:'code_block',text:literal}]]}
  expect(feishuMessageParts({...event,text:JSON.stringify(post)},'structured')).toEqual([
    {kind:'text',text:literal,style:{marks:['code']}},{kind:'text',text:literal,format:'code'}
  ])
  const card = {elements:[{tag:'plain_text',content:literal}]}
  expect(feishuMessageParts({...event,kind:'card',text:JSON.stringify(card)},'structured')).toEqual([{kind:'text',text:literal}])
})

it('keeps adjacent rich rows and parsed card runs separated at scale without promoting other languages', () => {
  for (const count of [2, 512]) {
    const lines = Array.from({length:count}, (_,index) => '段落 '+index)
    const runs = lines.map(line => ({tag:'text',text:'<p>'+line+'</p>'}))
    const saved = { zh_cn:{content:runs.map(run => [run])}, en_us:{content:[[{tag:'img',image_key:'img_other'}]]} }
    const card = { elements:[{tag:'markdown',property:{elements:runs}}] }
    expect([...feishuResources('post',saved).keys()]).toEqual([])
    for (const data of [{kind:'post' as const,text:JSON.stringify(saved)}, {kind:'card' as const,text:JSON.stringify(card)}])
      expect(feishuMessageParts({...event,...data},'structured')).toEqual([{kind:'text',text:lines.join('\n')}])
  }
})

it('unwraps only complete paragraph sequences across post runs and preserves native mentions, styling and code', () => {
  const read = (runs: object[]) => feishuMessageParts({...event, text:JSON.stringify({content:[runs]})},'structured')
  const run = (text:string, ...style:string[]) => ({tag:'text',text,style})
  const at = {tag:'at',user_name:'Maya'}
  const code = run('<p>literal</p>', 'inline_code')
  expect(read([run('<p>甲</p>'),run('<p>乙</p>')])).toEqual([{kind:'text',text:'甲\n乙'}])
  expect(read([run('<p>请 ', 'bold'), at, run(' 核对</p><p>下一项</p>')])).toEqual([
    {kind:'text',text:'请 ',style:{marks:['bold']}}, {kind:'text',text:'@Maya',style:{role:'mention'}},
    {kind:'text',text:' 核对\n下一项'}
  ])
  expect(read([run('<p>示例 '),code, run('</p>'), run('<p>第三行</p>', 'italic')])).toEqual([
    {kind:'text',text:'示例 '},{kind:'text',text:'<p>literal</p>',style:{marks:['code']}},
    {kind:'text',text:'\n第三行',style:{marks:['italic']}}
  ])
  const many = Array.from({length:512}, (_,index) => '行'+index)
  expect(read(many.map(label => run('<p>'+label+'</p>')))).toEqual([{kind:'text',text:many.join('\n')}])
})

it('leaves the entire post row literal when paragraph evidence is incomplete or appears outside text runs', () => {
  const run = (text:string) => ({tag:'text',text})
  const wrapped = '<p>甲</p><p>乙</p>'
  for (const runs of [[run('示例 '),run(wrapped)], [run(wrapped),run(' 结束')], [run(wrapped),run('<p>未闭合')],
    [run('<p>一</p>'),run('<p dir="rtl">二</p>')], [run('<p>单'),run('段</p>')],
    [run('<p>一</p>'),{...run('<p>代码</p>'),style:['inline_code']}],
    [run(wrapped),{tag:'at',user_name:'Maya',text:'@Maya'}]]) {
    const parts = feishuMessageParts({...event,text:JSON.stringify({content:[runs]})}, 'structured')!
    expect(parts.map(part => 'text' in part && part.text).join('')).toBe(runs.map(item => item.text).join(''))
  }
})

it('reads post paragraphs across blank lines and native row breaks without joining adjacent examples', () => {
  const run = (text: string) => ({tag:'text',text})
  const read = (content: unknown[]) => feishuMessageParts({...event,text:JSON.stringify({content})},'structured')!
  const first = run('<p>开场</p>'), last = run('<p>收尾</p>')
  expect(read([[first],[],[run('  ')],[last]])).toEqual([{kind:'text',text:'开场\n\n  \n收尾'}])
  expect(read([[run('<p>开场')],[],[run('继续</p>')],[last]])).toEqual([{kind:'text',text:'开场\n\n继续\n收尾'}])
  expect(read([[first],[run('标签示例')],[last]])).toEqual([{kind:'text',text:'<p>开场</p>\n标签示例\n<p>收尾</p>'}])
  expect(read([[run('<p>未结束')],[last]])).toEqual([{kind:'text',text:'<p>未结束\n<p>收尾</p>'}])
  const blank = Array.from({length:512},()=>[run('')])
  expect(read([[first],...blank,[last]])).toEqual([{kind:'text',text:'开场'+'\n'.repeat(513)+'收尾'}])
})

it('accepts one native post paragraph supported by a real inline object, but not a plain example or inline code', () => {
  const run = (text:string,style?:string) => ({tag:'text',text,...(style && {style:[style]})})
  const read = (...runs:unknown[]) => feishuMessageParts({...event,text:JSON.stringify({content:[runs]})},'structured')!
  const open=run('<p>请 '), end=run(' 核对</p>')
  const link={tag:'a',href:'https://example.org',text:'附件'}
  expect(read(open,link,end)).toEqual([{kind:'text',text:'请 '},{kind:'link',text:'附件',href:link.href},{kind:'text',text:' 核对'}])
  expect(read(open,run('重点','bold'),end)).toEqual([{kind:'text',text:'请 '},{kind:'text',text:'重点',style:{marks:['bold']}},{kind:'text',text:' 核对'}])
  expect(read(open,run('范例','inline_code'),end)).toEqual([
    {kind:'text',text:open.text},{kind:'text',text:'范例',style:{marks:['code']}},{kind:'text',text:end.text}])
  expect(read(open,run('范例'),end)).toEqual([{kind:'text',text:'<p>请 范例 核对</p>'}])
  expect(read(open,{tag:'at',user_name:'林'},run(' 看看'))[0]).toEqual({kind:'text',text:open.text})
})

it('uses only a resolved native mention placeholder as evidence for a single post paragraph', () => {
  const read = (text: string) => feishuMessageParts({...event,mentionLabels:[{key:'@_user_1',name:'林'}],
    text:JSON.stringify({content:[[{tag:'text',text}],[{tag:'img',image_key:'img_1'}]]})},'structured')
  expect(read('<p>请 @_user_1 核对</p>')).toEqual([
    {kind:'text',text:'请 '},{kind:'text',text:'@林',style:{role:'mention'}},{kind:'text',text:' 核对\n'},{kind:'image',resourceId:'img_1'}])
  for (const literal of ['<p>请 @_user_2 核对</p>','<p>`@_user_1`</p>','<p>https://example.org/@_user_1</p>'])
    expect(read(literal)).toEqual([{kind:'text',text:literal+'\n'},{kind:'image',resourceId:'img_1'}])
})

it('renders a complete single-paragraph post on its own while preserving literal messages, examples and source text', () => {
  for (const original of ['<p>一句话</p>', '<p>example</p>']) {
    const text = {tag:'text',text:original}
    for (const body of [{content:[[text]]},{content_v2:[[text]]},{post:{zh_cn:{text:original}}}]) {
      const saved = {...event,text:JSON.stringify(body)}
      for (const mode of [false, true, 'styled', 'structured'] as const)
        expect(feishuMessageParts(saved,mode)).toEqual([{kind:'text',text:original.slice(3,-4)}])
      expect(saved.text).toBe(JSON.stringify(body))
    }
    expect(feishuMessageParts({...event,kind:'text',text:original},'structured')).toBeUndefined()
    expect(feishuMessageParts({...event,text:JSON.stringify({content:[[{...text,style:['inline_code']}]]})},'structured'))
      .toEqual([{kind:'text',text:original,style:{marks:['code']}}])
  }
})
