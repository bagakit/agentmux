import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { parseContextSignal } from '@agentmux/core'
import { createFeishuContextChannel } from '../src/human/feishu.js'
import { createFeishuCliContextChannel } from '../src/human/feishu-cli.js'
import { feishuResources, feishuResourceType } from '../src/human/feishu-content.js'
import { messagePage } from '../src/human/feishu-history.js'
import { openHistoryWindow } from '../src/human/history.js'

const source = { adapterId: 'feishu', accountId: 'ou_me', channelId: 'oc_chat' }
const at = 365 * 86_400_000 + 345
const base = { message_id: 'om_one', create_time: String(at), chat_id: source.channelId,
  sender: { id: 'ou_peer', sender_type: 'user', id_type: 'open_id', sender_name: 'Alex' },
  msg_type: 'text', body: { content: '{"text":"hello"}' } }
const range = { from: at, to: at + 1 }
const decode = (...items: object[]) => messagePage(source, openHistoryWindow(source, null, range))
  .decode({ items, has_more: false }).result.events

it('reads only requested bodies while validating the exact chat and timestamps across the rounded page', () => {
  const boundary = { ...base, create_time: String(range.to), body: { content: 'outside' } }
  expect(decode({ ...boundary, create_time: String(at - 1) }, base, boundary)).toMatchObject([
    { senderName: 'Alex', senderId: 'ou_peer', text: 'hello', at }
  ])
  for (const invalid of [
    { ...boundary, chat_id: 'oc_wrong' }, { ...boundary, create_time: 'invalid' },
    { ...boundary, create_time: String(at) }, { ...base, sender: { ...base.sender, id: '' } },
    { ...base, mentions: [{ id: 123 }] }, { ...base, msg_type: 'post', body: { content: '{' } }
  ]) expect(() => decode(base, invalid)).toThrow()
})

it('keeps structured content and media references, omitting unsafe display names and names on tombstones', () => {
  const content = (msg_type: string, data: object) => ({ ...base, msg_type, message_id: 'om_' + msg_type,
    body: { content: JSON.stringify(data) } })
  const events = decode(
    content('post', { content: [[{ tag: 'img', image_key: 'img_inline' }]] }),
    content('image', { image_key: 'img_one' }), content('file', { file_key: 'file_one' }),
    content('media', { file_key: 'file_video', image_key: 'img_cover' }),
    content('interactive', { elements: [{ tag: 'img', img_key: 'img_card' }] })
  )
  expect(events.map(event => event.resources)).toEqual([
    ['img_inline'], ['img_one'], ['file_one'], ['file_video', 'img_cover'], ['img_card']
  ])
  for (const event of events) expect(event.senderName).toBe('Alex')
  for (const name of ['', 'bad\nname', ' '.repeat(4), 'a'.repeat(257)]) {
    const [event] = decode({ ...base, sender: { ...base.sender, sender_name: name } })
    expect(event).not.toHaveProperty('senderName')
    expect(event?.text).toBe('hello')
  }
  expect(decode({ ...base, deleted: true })[0]).not.toHaveProperty('senderName')
})

it('uses safe native sender names as labels only and omits every name on a tombstone', () => {
  const sender = { ...base.sender, sender_i18n_names: { zh_cn: 'unsafe\nname', en_us: '  Taylor  ', ja_jp: 'テイラー' } }
  const fallback = { ...sender, sender_name: '' }
  const [original, localized, deleted] = decode({ ...base, sender }, { ...base, sender: fallback },
    { ...base, sender: fallback, deleted: true })
  expect(original?.senderName).toBe('Alex')
  expect(localized).toMatchObject({ senderName: 'Taylor', senderId: base.sender.id })
  expect(deleted).not.toHaveProperty('senderName')
  expect(decode({ ...base, sender: { ...fallback, sender_i18n_names: { token: 'not a name', en_us: 'x'.repeat(257) } } })[0])
    .not.toHaveProperty('senderName')
})

it('preserves actorless system events without treating them, uncertain edit times, or broadcasts as personal mentions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'feishu-history-'))
  try {
    writeFileSync(join(root, 'feishu-user-token'), 'demo-token', { mode: 0o600 })
    vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', undefined)
    vi.spyOn(Date, 'now').mockReturnValue(at + 5_000)
    const items = [
      { ...base, sender: undefined, msg_type: 'system' },
      { ...base, sender: { sender_type: 'system', id: '' } },
      { ...base, update_time: '0' },
      { ...base, mentions: [{ key: '@_all', id: '' }] },
      { ...base, msg_type: 'post', mentions: [{ key: '@_all', id: '' },
        { key: '@_user_1', id: 'ou_me', id_type: 'open_id', name: 'Robin' }],
        body: { content: JSON.stringify({ content: [[{ tag: 'at', user_id: '@_user_1' }, { tag: 'text', text: ' OK?' }]] }) } },
      { ...base, sender: { ...base.sender, sender_name: '', sender_i18n_names: { ja_jp: 'きみ' } },
        msg_type: 'interactive', body: { content: JSON.stringify({ i18n_elements: {
          ja_jp: [{ tag: 'markdown', content: 'テスト' }]
        } }) } }
    ].map((row, index) => ({ ...row, message_id: 'om_' + index }))
    const reply = (data: object) => Response.json({ code: 0, data })
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(reply({ open_id: source.accountId }))
      .mockResolvedValueOnce(reply({ items, has_more: false }))
      .mockResolvedValueOnce(reply({ chat_mode: 'group' }))
    vi.stubGlobal('fetch', transport)
    const channel = createFeishuContextChannel(root)
    const { events } = await channel.collect(source, null, async () => {}, undefined, { automation: true })
    expect(events.map(event => event.automationEvent)).toEqual([undefined, undefined, undefined, 'broadcast', 'mention', 'group'])
    expect(events[5]?.senderName).toBe('きみ')
    expect(channel.messageParts!(events[5]!)).toEqual([{ kind: 'text', format: 'markdown', text: 'テスト' }])
    expect(events.slice(0, 2).map(event => event.senderId)).toEqual(['system', 'system'])
    expect(events[2]).not.toHaveProperty('updatedAt')
    expect(events[4]?.mentions).toEqual(['ou_me'])
    expect(channel.messageParts!(events[4]!)).toEqual([{ kind: 'text', text: '@Robin OK?' }])
    expect(transport).toHaveBeenCalledTimes(3)
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    rmSync(root, { recursive: true })
  }
})

it('omits ambiguous or unsafe labels without losing the page, known recipients, or original content', () => {
  const mentions = [
    { id: 'ou_a', key: '@_user_1', name: 'A' }, { id: 'ou_b', key: '@_user_1', name: 'B' },
    { id: 'ou_c', key: '@_user_2', name: 'Di\nsplay' }, { id: 'ou_d', key: '@_user_3', name: 'x'.repeat(257) }
  ]
  const full = { ...base, mentions, body: { content: '{"text":"@_user_1 @_user_2 @_user_3"}' } }
  const [item, deleted] = decode(full, { ...base, mentions: [mentions[0]], deleted: true })
  expect(item).toMatchObject({ text: '@_user_1 @_user_2 @_user_3', mentions: mentions.map(m => m.id) })
  expect(item).not.toHaveProperty('mentionLabels')
  expect(deleted).not.toHaveProperty('mentionLabels')
  const labels = Array.from({ length: 80 }, (_, i) => ({ id: 'ou_' + i, key: '@_user_' + i, name: 'x'.repeat(255) }))
  expect(decode({ ...base, mentions: labels })[0]?.mentions).toHaveLength(labels.length)
  expect(() => decode(base, { ...full, mentions: [{ key: '@_user_1', name: 'Alex', id: 1 }] })).toThrow()
})

it('admits bounded label hints only on original full messages with mention evidence', () => {
  const [original] = decode(base)
  const label = { key: '@_user_1', name: 'Alex' }
  const event = { ...original, mentions: ['ou_1'], mentionLabels: [label] }
  expect(parseContextSignal(event)).toEqual(event)
  const identified = {...event,mentionLabels:[{...label,senderId:'ou_1'}]}
  expect(parseContextSignal(identified)).toEqual(identified)
  for (const patch of [
    {mentionLabels:[{...label,senderId:'ou_missing'}]},
    { mentions: undefined }, { retained: 'metadata', text: '' }, { deleted: true, text: '' }, { kind: 'document', text: '' },
    { mentionLabels: [] }, { mentionLabels: [label, label] }, { mentionLabels: [{ ...label, url: 'unexpected' }] },
    { mentionLabels: [{ ...label, name: 'x'.repeat(257) }] }, { mentionLabels: [{ ...label, key: 'x'.repeat(65) }] },
    { mentionLabels: Array.from({ length: 80 }, (_, i) => ({ key: 'k' + i, name: 'x'.repeat(255) })) }
  ]) expect(() => parseContextSignal({ ...event, ...patch })).toThrow()
})

const peopleCard = { i18n_elements: {
  zh_cn: [{ tag: 'person_list', persons: [{ id: '@_user_1' }] }],
  en_us: [{ tag: 'img', img_key: 'img_en' }]
} }
const peopleRow = { ...base, msg_type: 'interactive', body: { content: JSON.stringify(peopleCard) } }

it('uses the saved mention label to select a people-only translation and reject the other image even on old records', () => {
  const label = { key: '@_user_1', name: '林' }
  const event = decode({ ...peopleRow, mentions: [label] })[0]!
  expect(event.mentions).toEqual([])
  expect(event.mentionLabels).toEqual([label])
  const old = { ...event, resources: ['img_en'] }
  for (const channel of [createFeishuContextChannel(), createFeishuCliContextChannel()]) {
    expect(channel.messageParts!(old, 'styled')).toEqual([{ kind: 'text', text: '@林', style: { role: 'mention' } }])
    expect(channel.messageParts!(event, true)).toEqual([{ kind: 'text', text: '@林' }])
  }
  expect(() => feishuResourceType(old, 'img_en')).toThrow()
  expect([...feishuResources('card', peopleCard, event.mentionLabels)]).toEqual([])
  expect(event.resources).toBeUndefined()
})

it('reselects and saves the image when names exceed the label budget or the complete record budget', () => {
  const manyNames = Array.from({ length: 80 }, (_, index) => ({
    key: '@_user_' + index, id: 'ou_' + index, name: '林'.repeat(255)
  }))
  const largeRecord = manyNames.slice(0, 31).map(entry => ({ ...entry, id: entry.id.padEnd(4096, 'a') }))
  for (const mentions of [manyNames, largeRecord]) {
    const event = decode({ ...peopleRow, mentions })[0]!
    expect(event).not.toHaveProperty('mentionLabels')
    expect(event.mentions).toEqual(mentions.map(entry => entry.id))
    expect(event.text).toBe(peopleRow.body.content)
    expect(event.resources).toEqual(['img_en'])
    expect(createFeishuContextChannel().messageParts!(event, 'styled')).toEqual([{ kind: 'image', resourceId: 'img_en' }])
    expect(feishuResourceType(event, 'img_en')).toBe('image')
  }
})

it('records only explicit visible attachment keys while keeping the unmodified message', () => {
  const image = {tag:'img', image_key:'img_chosen'}
  const post = {zh_cn:{content:[[image,image], [{tag:'media',file_key:'file_movie',image_key:'img_cover'}]]},
    en_us:{content:[[{tag:'img',image_key:'img_other'}]]}}
  const card = {header:{title:{tag:'plain_text',content:'Read'}},body:{elements:[
    {tag:'img',img_key:'img_visible'}, {tag:'button',text:{content:'Open'},value:{file_key:'secret'}}]}}
  const [first,second] = decode({ ...base, msg_type:'post', body:{content:JSON.stringify(post)} },
    { ...base, msg_type:'interactive', body:{content:JSON.stringify(card)} })
  expect(first?.text).toBe(JSON.stringify(post))
  expect(new Set(first?.resources)).toEqual(new Set(['img_chosen','img_cover','file_movie']))
  expect(first?.resources).toHaveLength(3)
  expect(second?.text).toBe(JSON.stringify(card))
  expect(second?.resources).toEqual(['img_visible'])
})

it('keeps the page and declared media stable as unrelated payloads grow beyond the record resource budget', () => {
  for (const count of [1, 500]) {
    const body = { elements:[{tag:'button',text:{content:'Keep'},value:Array.from({length:count},(_,i)=>({img_key:'img_'+i}))},
      {tag:'img', img_key:'img_kept'}] }
    const [item] = decode({...base,msg_type:'interactive',body:{content:JSON.stringify(body)}})
    expect(item?.resources).toEqual(['img_kept'])
    expect(createFeishuContextChannel().messageParts!(item!, true)).toEqual([
      { kind:'text', format:'literal', text:'Keep' }, { kind:'text', text:'\n' },
      { kind:'image', resourceId:'img_kept' }
    ])
  }
})

it('reads the richer native post once and keeps separate file attachments in the original message scope', () => {
  const content = JSON.stringify({
    content: [[{tag:'text',text:'Fallback'},{tag:'img',image_key:'img_old'}]],
    content_v2: [[{tag:'text',text:'A &amp; B',un_escape:true},{tag:'img',image_key:'img_current'}]],
    file_attachments:[{file_key:'file_original',file_name:'results.txt'}]
  })
  const [saved] = decode({...base, msg_type:'post', body:{content}})
  expect(saved?.resources).toEqual(['img_current','file_original'])
  expect(createFeishuContextChannel().messageParts!(saved!, 'styled')).toEqual([
    {kind:'text',text:'A & B'}, {kind:'image',resourceId:'img_current'},
    {kind:'file',resourceId:'file_original',name:'results.txt'}
  ])
  expect(saved?.text).toBe(content)
})

it('uses only same-message labels for native placeholders, avoiding ordinary text, code and links', () => {
  const mentions = [{key:'@_user_1',id:'ou_writer',name:'林'}]
  const literal = ' @_user_10 @林 mail@_user_1.example https://example.org/@_user_1 `@_user_1`'
  const text = '请@_user_1，谢谢。'+literal
  const saved = (msg_type:string, value:object) => decode({...base,msg_type,mentions,body:{content:JSON.stringify(value)}})[0]!
  const projected = [saved('text',{text}),saved('interactive',{elements:[{tag:'plain_text',content:text}]}),
    saved('post',{content:[[text]]})]
  const post = saved('post',{content:[[
    {tag:'text',text:'@_user_1',style:['bold']},{tag:'text',text:'@_user_1',style:['inline_code']},
    {tag:'at',user_id:'ou_writer'},{tag:'a',href:'https://example.org/@_user_1',text:'@_user_1'}
  ]]})
  for (const channel of [createFeishuCliContextChannel(),createFeishuContextChannel()]) {
    for (const event of projected) expect(channel.messageParts!(event,'structured')).toEqual([
      {kind:'text',text:'请'},{kind:'text',text:'@林',style:{role:'mention',mentionId:'ou_writer'}},{kind:'text',text:'，谢谢。'+literal}
    ])
    expect(channel.messageParts!(post,'structured')).toEqual([
      {kind:'text',text:'@林',style:{role:'mention',marks:['bold'],mentionId:'ou_writer'}},
      {kind:'text',text:'@_user_1',style:{marks:['code']}},
      {kind:'text',text:'@林',style:{role:'mention',mentionId:'ou_writer'}},
      {kind:'link',text:'@_user_1',href:'https://example.org/@_user_1'}
    ])
  }
})

it('keeps conflicting or wrong-namespace open IDs unresolved and escapes display names inside authored Markdown', () => {
  const mentions = [
    {id:'ou_a',key:'@_user_1',name:'A'}, {id:'ou_a',key:'@_user_2',name:'B'},
    {id:'ou_b',key:'@_user_3',id_type:'user_id',name:'Wrong'},
    {id:'ou_c',key:'@_user_4',name:'[Link](https://example.org)'}
  ]
  const source = '**@_user_4** <at id=ou_a></at> <at id=ou_b></at> <at id=ou_c></at> `@_user_4` [x](https://example.org/@_user_4)'
  const content = JSON.stringify({elements:[{tag:'markdown',content:source}]})
  const event = decode({...base,msg_type:'interactive',body:{content},mentions})[0]!
  const label = '@\\[Link\\]\\(https://example.org\\)'
  expect(createFeishuCliContextChannel().messageParts!(event,'structured')).toEqual([
    {kind:'text',format:'markdown',text:'**'+label+'** @ou\\_a @ou\\_b '+label+' `@_user_4` [x](https://example.org/@_user_4)'}
  ])
  expect(event.text).toBe(content)
})

it('keeps the original post, legacy placeholders and attachments when aliases or expanded names exceed the budget', () => {
  const mentions = Array.from({length:40},(_,i)=>({id:'ou_'+i,key:'@_user_'+i,name:'林'.repeat(255)}))
  const text = '@_user_1 '.repeat(1200)+mentions.map(m=>m.id).join(' ')
  const content = JSON.stringify({content:[[{tag:'text',text},{tag:'img',image_key:'img_saved'}]]})
  const event = decode({...base,msg_type:'post',body:{content},mentions})[0]!
  expect(event.mentionLabels).toEqual(mentions.map(({key,name,id})=>({key,name,senderId:id})))
  for (const channel of [createFeishuCliContextChannel(),createFeishuContextChannel()]) {
    expect(channel.messageParts!(event,'structured')).toEqual([{kind:'text',text},{kind:'image',resourceId:'img_saved'}])
    expect(channel.resourceKeys!(event)).toEqual(['img_saved'])
  }
})

it('reprojects archived topic paragraphs on both transports without changing raw messages, author references or saved files', () => {
  const mentions = [{key:'@_user_1',id:'ou_writer',name:'林'}]
  const original = '<p>第一段 @_user_1</p>\r\n<p>第二段</p>'
  const thread_id = 'omt_123'
  const row = (msg_type: string, data: object) =>
    decode({...base, thread_id, msg_type, mentions, body:{content:JSON.stringify(data)}})[0]!
  const post = row('post', {content_v2:[[{tag:'text',text:original}],[{tag:'img',image_key:'img_one'}]]})
  const legacy = row('post', {post:{zh_cn:{text:original}}})
  const card = row('interactive', {elements:[{tag:'markdown',elements:[
    {tag:'text',content:original}, {tag:'code_span',content:'<p>原样</p>'}
  ]}]})
  for (const channel of [createFeishuCliContextChannel(),createFeishuContextChannel()]) {
    const body = [{kind:'text',text:'第一段 '},{kind:'text',text:'@林',style:{role:'mention',mentionId:'ou_writer'}},{kind:'text',text:'\n第二段'}]
    const read = (message: typeof post) => channel.messageParts!(parseContextSignal(JSON.parse(JSON.stringify(message))), 'structured')
    expect(read(legacy)).toEqual(body)
    expect(read(post)).toEqual([...body.slice(0,2),{kind:'text',text:'\n第二段\n'},{kind:'image',resourceId:'img_one'}])
    expect(read(card)).toEqual([...body,{kind:'text',text:'<p>原样</p>',style:{marks:['code']}}])
    expect(post.threadId).toBe(thread_id)
    expect(JSON.parse(post.text).content_v2[0][0].text).toBe(original)
    expect(channel.messageParts!(row('text',{text:'<p>literal</p><p>example</p>'}), 'structured')).toBeUndefined()
  }
})

const taggedMention = {tag:'at',user_id:'@_user_1'}
const projectedMention = {kind:'text',text:'@林',style:{role:'mention',mentionId:'ou_writer'}}
const savedImage = {tag:'img',image_key:'img_one'}

it.each([
  {
    name:'post paragraphs separated by an empty row',
    msg_type:'post',
    data:{content:[[{tag:'text',text:'<p>前文</p>'}],[],[{tag:'text',text:'<p>后文</p>'}],[savedImage]]},
    expected:[{kind:'text',text:'前文\n\n后文\n'}]
  },
  {
    name:'one post paragraph around a native mention',
    msg_type:'post',
    data:{content:[[{tag:'text',text:'<p>请 '},taggedMention,{tag:'text',text:' 核对</p>'}],[savedImage]]},
    expected:[{kind:'text',text:'请 '},projectedMention,{kind:'text',text:' 核对\n'}]
  },
  {
    name:'a card markdown paragraph across native mention and bold runs',
    msg_type:'interactive',
    data:{elements:[{tag:'markdown',property:{elements:[
      {tag:'text',text:'<p>请 '},taggedMention,{tag:'text',text:' 核对',style:['bold']},{tag:'text',text:'</p>'}
    ]}},{tag:'img',img_key:'img_one'}]},
    expected:[{kind:'text',text:'请 '},projectedMention,{kind:'text',text:' 核对',style:{marks:['bold']}},{kind:'text',text:'\n'}]
  }
])('reprojects archived $name on both transports without rewriting the archive', ({msg_type,data,expected}) => {
  const content = JSON.stringify(data)
  const mentions = [{key:'@_user_1',id:'ou_writer',name:'林'}]
  const saved = JSON.stringify(decode({...base,msg_type,mentions,body:{content}})[0]!)
  for (const channel of [createFeishuCliContextChannel(),createFeishuContextChannel()]) {
    const event = parseContextSignal(JSON.parse(saved))
    expect(event.text).toBe(content)
    expect(event.mentions).toEqual(['ou_writer'])
    expect(event.resources).toEqual(['img_one'])
    expect(channel.messageParts!(event,'structured')).toEqual([...expected,{kind:'image',resourceId:'img_one'}])
    expect(channel.resourceKeys!(event)).toEqual(['img_one'])
    expect(feishuResourceType(event,'img_one')).toBe('image')
    expect(JSON.stringify(event)).toBe(saved)
  }
})
