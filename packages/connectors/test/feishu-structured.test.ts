import { fixtureEpoch, fixtureDay, fixtureDayLabel, fixtureClock } from '../../../test/fixture-values.mjs'
import { expect, it } from 'vitest'
import { parseContextMessagePresentation, parseContextSignal } from '@agentmux/core'
import { createFeishuContextChannel } from '../src/human/feishu.js'
import { createFeishuCliContextChannel } from '../src/human/feishu-cli.js'
import { feishuMessageParts, feishuResources, feishuResourceType } from '../src/human/feishu-content.js'
import { messagePage } from '../src/human/feishu-history.js'
import { openHistoryWindow } from '../src/human/history.js'

const source = {adapterId:'feishu',accountId:'ou_reader',channelId:'oc_room'}
const at = 365 * 86_400_000
const cardTime = at + 61_234
const page = messagePage(source, openHistoryWindow(source, null, {from:at,to:at + 1}))
function capture(data: object, msg_type = 'interactive', deleted = false) {
  const content = JSON.stringify(data)
  const event = page.decode({has_more:false,items:[{
    chat_id:'oc_room',message_id:'om_one',create_time:String(at),sender:{id:'ou_writer'},msg_type,deleted,
    body:{content}
  }]}).events[0]!
  if (!deleted) expect(event.text).toBe(content)
  return event
}
const api = createFeishuContextChannel()
const cli = createFeishuCliContextChannel()
const plain = (content:string) => ({tag:'plain_text',content})
const column = (weight: number, ...elements: object[]) => ({tag:'column',weight,elements})
const row = (...columns: object[]) => ({tag:'column_set',columns})
const text = (text:string) => ({kind:'text',text})
const visible = (event: ReturnType<typeof capture>) =>
  api.messageParts!(event,'structured')?.map(part => 'text' in part ? part.text : part.kind).join('')

it('keeps weighted columns contiguous across empty columns, nested rows and disclosure boundaries', () => {
  const fold = {tag:'collapsible_panel',header:{title:plain('Details')},expanded:true,elements:[plain('Body')]}
  const first = {tag:'column',property:{weight:3,elements:[fold]}}
  const nested = row(column(500,plain('A')),column(-2,{tag:'img',img_key:'img_public'}))
  const event = capture({body:{elements:[row(column(2),first,column(2,plain(' ')),column(1,nested)),plain('After')]}})
  expect(event.resources).toEqual(['img_public'])
  expect(feishuResourceType(event,'img_public')).toBe('image')
  for (const channel of [api,cli]) {
    expect(channel.structuredParts).toBe(true)
    expect(channel.messageParts!(event,'structured')).toEqual([
      {kind:'columns',sizes:[2,3],weights:[3,1]},
      {...text('Details'),style:{role:'title'},disclosure:{size:1,expanded:true}},text('\nBody'),
      {kind:'columns',sizes:[1,1]},text('A'),{kind:'image',resourceId:'img_public'},text('\nAfter')
    ])
    for (const mode of ['styled',true,false] as const) {
      const parts = channel.messageParts!(event,mode)!
      expect(parts.some(part => part.kind === 'columns')).toBe(false)
      expect(parts.filter(part => part.kind === 'image')).toEqual([{kind:'image',resourceId:'img_public'}])
    }
  }
})

it('drops a one-column wrapper and preserves the neighboring text after a fully blank set', () => {
  const single = row(column(1),column(2,plain('Only')),column(1,plain(' ')))
  const empty = row(column(1),column(1))
  const event = capture({elements:[single,empty,plain('After')]})
  expect(visible(event)).toBe('Only\nAfter')
})

it('negotiates heading levels, semantic tags, colors, names, emoji and table alignment', () => {
  const event = capture({
    json_attachment:{persons:{ou_x:{display_name:'Maya',avatar_key:'img_private'}}},
    newBody:{elements:[
      {tag:'heading',property:{level:3,textAlign:'center',elements:[plain('Brief'),{tag:'emoji',key:'CustomOK'}]}},
      {tag:'text_tag',color:'purple',text:plain('Pending')},
      {tag:'person',property:{userID:'ou_x'}},{tag:'at',property:{userID:'ou_x'}},
      {tag:'table',columns:[
        {name:'name',dataType:'lark_md',horizontalAlign:'left'},{name:'cost',horizontal_align:'right'},
        {name:'open',horizontal_align:'unsupported'}
      ],rows:[{name:'**Item**',cost:2,open:true,private:'unrelated'}]}
    ]}
  })
  const structured = api.messageParts!(event,'structured')!
  expect(visible(event)).toContain('Brief[CustomOK]')
  expect(structured.filter(part => part.kind !== 'text' || part.text.trim())).toEqual([
    {...text('Brief'),style:{role:'title',level:3,align:'center'}},
    {...text('[CustomOK]'),style:{role:'emoji',align:'center'}},
    {...text('Pending'),style:{role:'tag',tone:'purple'}},
    {...text('Maya'),style:{role:'person'}},{...text('@Maya'),style:{role:'mention'}},
    {kind:'table',header:['name','cost','open'],rows:[['**Item**','2','true']],markdownColumns:[0],align:['left','right',null]}
  ])
  expect(event.resources).toBeUndefined()
  expect(cli.messageParts!(event,'structured')).toEqual(structured)
  expect(JSON.stringify(api.messageParts!(event,'styled'))).not.toMatch(/level|align|purple|person|emoji|"tag"/u)
})

it('uses declared post and card code languages and native Markdown mentions without interpreting code', () => {
  const mention = '<at user_id="ou_1">Maya</at>'
  const runs = [{tag:'code_block',language:'C++',content:mention},{tag:'code_block',language:'bad name',text:'x'},
    {tag:'md',content:mention},{tag:'emotion',emoji_type:'FutureEmoji'}]
  for (const event of [capture({elements:runs}),capture({content_v2:[runs]},'post')]) {
    expect(api.messageParts!(event,'structured')?.filter(part => 'text' in part && part.text.trim())).toEqual([
      {...text(mention),format:'code',language:'C++'},{...text('x'),format:'code'},
      {...text('@Maya'),style:{role:'mention'}},{...text('[FutureEmoji]'),style:{role:'emoji'}}
    ])
    expect(JSON.stringify(api.messageParts!(event,'styled'))).not.toContain('language')
  }
})

it('uses only resolved native mention placeholders for plain text and leaves authored syntax alone', () => {
  const original = '**Hi** @_user_1 and @_user_2 @Maya [OK]'
  const event = page.decode({has_more:false,items:[{
    chat_id:'oc_room',message_id:'om_text',create_time:String(at),sender:{id:'ou_writer'},msg_type:'text',
    body:{content:JSON.stringify({text:original})},mentions:[{key:'@_user_1',id:'ou_1',name:'Maya'}]
  }]}).events[0]!
  expect(event.text).toBe(original)
  expect(api.messageParts!(event,'structured')).toEqual([
    text('**Hi** '),{...text('@Maya'),style:{role:'mention',mentionId:'ou_1'}},text(' and @_user_2 @Maya [OK]')
  ])
  expect(cli.messageParts!(event,'styled')).toEqual([text('**Hi** @Maya and @_user_2 @Maya [OK]')])
})

it('binds each native mention to its own recipient, never names, positions, broadcasts or conflicting evidence', () => {
  const labels = [
    {key:'@_user_2',name:'Kai',id:'ou_b',id_type:'open_id'},
    {key:'@_user_1',name:'Kai',id:'ou_a'},
    {key:'@_all',name:'all',id:'ou_everyone'},
    {key:'@_user_3',name:'Unknown',id:'ou_wrong',id_type:'user_id'},
    {key:'@_user_4',name:'A',id:'ou_4'}, {key:'@_user_4',name:'A',id:'ou_5'}
  ]
  const bind = (msg_type:string, data:object) => page.decode({has_more:false,items:[{
    chat_id:'oc_room',message_id:'om_named',create_time:String(at),sender:{id:'ou_writer'},msg_type,
    body:{content:JSON.stringify(data)},mentions:labels
  }]}).events[0]!
  const plain = bind('text',{text:'@Kai @_user_1 @_user_2 @_all @_user_3 @_user_4 \x60@_user_1\x60 https://example.org/@_user_2'})
  const post = bind('post',{content:[[{tag:'at',user_id:'ou_a'},{tag:'at',user_id:'@_user_2'},
    {tag:'at',user_id:'ou_b',user_name:'@_user_1'},{tag:'at',user_id:'ou_a',style:['code']},
    {tag:'at',user_name:'Kai'},{tag:'code_block',text:'@_user_1'}]]})
  const card = bind('interactive',{elements:[{tag:'markdown',content:'<at id="ou_a"></at> and @_user_2'},
    {tag:'at',user_id:'ou_b'},{tag:'at_all',user_id:'ou_a'},{tag:'person',user_id:'ou_a'}]})
  for (const channel of [api,cli]) {
    for (const event of [plain,post,card]) {
      const parts = channel.messageParts!(event,'structured')!
      const recipients = parts.flatMap(part => part.kind === 'text' && part.style?.mentionId ? [part.style.mentionId] : [])
      expect(recipients).toEqual(event === card ? ['ou_a','ou_b','ou_b'] : ['ou_a','ou_b'])
      expect(JSON.stringify(channel.messageParts!(event,'styled'))).not.toContain('mentionId')
    }
    const archived = {...plain,mentionLabels:plain.mentionLabels!.map(({key,name}) => ({key,name}))}
    expect(visible(archived)).toBe(visible(plain))
    expect(JSON.stringify(channel.messageParts!(archived,'structured'))).not.toContain('mentionId')
  }
})

it('shows only read-only control captions, checked state and declared chart axes', () => {
  const hidden = {tag:'img',img_key:'img_private'}
  const elements = [
    {tag:'action',actions:[
      {tag:'checker',checked:true,text:plain('Read'),value:hidden},
      {tag:'checker',checked:false,text:plain('Reply')},
      {tag:'select_person',placeholder:plain('Owner'),options:[{text:plain('private')}],fields:[hidden]},
      {tag:'date_picker',placeholder:plain('Due date'),initialDate:'private'}
    ]},
    {tag:'local_datetime',milliseconds:cardTime},
    {tag:'chart',chart_spec:{title:{text:'Progress'},xField:'day',yField:'total',seriesField:'day',dataId:'days',
      data:[{id:'days',values:[{day:'Mon',total:0,private:'secret'},{day:'Tue',total:2}]},{url:'https://private.example'}]}}
  ]
  const event = capture({elements})
  expect(visible(event)).toBe(`☑ Read\n☐ Reply\nOwner\nDue date\n${new Date(cardTime).toISOString()}\nProgress\ntable`)
  expect(api.messageParts!(event,'structured')?.at(-1)).toEqual({
    kind:'table',header:['day','total'],rows:[['Mon','0'],['Tue','2']]
  })
  expect(event.resources).toBeUndefined()
  expect(() => feishuResourceType({...event,resources:['img_private']},'img_private')).toThrow()
})

it('does not materialize chart rows or unrelated attachment dictionaries to collect images', () => {
  for (const count of [1,500]) {
    let reads = 0
    const chart = {tag:'chart',chartSpec:{xField:'day',data:{get values() { reads++; return [] }}}}
    const card = {elements:[...Array(count).fill(chart),{tag:'img',img_key:'img_visible'}]}
    expect([...feishuResources('card',card).keys()]).toEqual(['img_visible'])
    expect(reads).toBe(0)
  }
})

it('omits hidden chart titles, unrelated data sets and transformed or ambiguous series', () => {
  const data = [
    {id:'public',values:[{day:'Mon',total:0,private:'secret'}]},
    {id:'extra',values:[{day:'private',total:9}]}
  ]
  const chart = (spec: object) => capture({elements:[plain('Start'),{tag:'chart',chartSpec:{
    title:{visible:false,text:'secret'},xField:'day',yField:'total',data,...spec
  }}]})
  expect(api.messageParts!(chart({dataId:'public'}),'structured')).toEqual([
    text('Start\n'),{kind:'table',header:['day','total'],rows:[['Mon','0']]}
  ])
  for (const spec of [{},{dataId:'missing'},{dataId:'public',series:[{}]},
    {dataId:'public',data:[data[0],data[0]]},{data:{...data[0],transforms:[{}]}}])
    expect(visible(chart(spec))?.trim()).toBe('Start')
})

it('keeps the original visible language and its media when a supplemental label becomes readable', () => {
  const image = {tag:'img',img_key:'img_original'}
  for (const extra of [
    {tag:'chart',chartSpec:{title:{text:'Chart'}}},
    {tag:'action',actions:[{tag:'checker',checked:true}]},
    {tag:'local_datetime',milliseconds:cardTime}
  ]) {
    const old = capture({newBody:{elements:[extra]},body:{elements:[image]}})
    const translated = capture({i18n_elements:{zh_cn:[extra],en_us:[image]}})
    const wrapped = capture({zh_cn:{elements:[extra]},elements:[image]})
    for (const event of [old,translated,wrapped]) {
      expect(event.resources).toEqual(['img_original'])
      expect(feishuResourceType(event,'img_original')).toBe('image')
      expect(api.messageParts!(event,'structured')).toEqual([{kind:'image',resourceId:'img_original'}])
    }
    expect(visible(capture({i18n_elements:{zh_cn:[extra]}}))).toBeTruthy()
    expect(visible(capture({zh_cn:{elements:[extra]}}))).toBeTruthy()
  }
})

it('distinguishes identical opaque payloads by native type and never grants keys through a display hint', () => {
  const raw = {file_key:'file_private',file_name:'Project'}
  for (const [kind, label] of [['sticker','Sticker\nSticker image unavailable from this source'],['folder','Folder\nProject']] as const) {
    const event = capture(raw,kind)
    expect(event).toMatchObject({kind:'other',nativeType:kind})
    expect(visible(event)).toBe(label)
    expect(event.resources).toBeUndefined()
    expect(() => feishuResourceType({...event,resources:['file_private']},'file_private')).toThrow()
    expect(capture(raw,kind,true)).not.toHaveProperty('nativeType')
  }
  const unknown = capture(raw,'future_type')
  expect(unknown).not.toHaveProperty('nativeType')
  expect(feishuMessageParts(unknown,'structured')).toBeUndefined()
  expect(visible(capture({chat_id:'oc_private'},'share_chat'))).toBe('Shared group')
  expect(visible(capture({user_id:'ou_private'},'share_user'))).toBe('Shared contact')
})

it('keeps a sticker description without granting a download for opaque keys or remote thumbnails', () => {
  const sticker = capture({file_key:'file_private',image_key:'img_private',thumbnail:'https://example.org/icon',
    description:'Waving cat',name:'Waving cat'},'sticker')
  for (const channel of [api,cli]) {
    expect(channel.messageParts!(sticker,'structured')).toEqual([
      {...text('Sticker'),style:{role:'title'}}, text('\nWaving cat\n'),
      {...text('Sticker image unavailable from this source'),style:{role:'note'}}
    ])
    expect(sticker.resources).toBeUndefined()
    for (const key of ['file_private','img_private']) expect(() => feishuResourceType({...sticker,resources:[key]},key)).toThrow()
  }
})

it('keeps archived post media ahead of newly readable emoji-only translations and body versions', () => {
  const original = {content:[[{tag:'img',image_key:'img_saved'}]]}
  for (const icon of [{tag:'emoji',key:'OK'},{tag:'emotion',token:'[OK]'}]) {
    const newer = {content_v2:[[icon]]}
    for (const body of [{...newer,...original},{zh_cn:newer,en_us:original},{...original,zh_cn:newer}]) {
      const event = capture(body,'post')
      expect(event.resources).toEqual(['img_saved'])
      const archived = {...event,resources:['img_saved']}
      expect(feishuResourceType(archived,'img_saved')).toBe('image')
      for (const channel of [api,cli]) {
        expect(channel.messageParts!(archived,'structured')).toEqual([{kind:'image',resourceId:'img_saved'}])
      }
    }
    expect(visible(capture({zh_cn:newer},'post'))).toBe('[OK]')
  }
})

it('reads public location, meeting, calendar, poll and task fields without exposing opaque metadata', () => {
  expect(visible(capture({name:'Park',latitude:'31.1',longitude:'121.3'},'location'))).toBe('Location\nPark\n31.1, 121.3')
  const clock = (minutes: number) => new Date(at + minutes * 60_000).toISOString().slice(11, 16)
  const start = clock(0), end = clock(30), due = clock(60)
  expect(visible(capture({topic:'Standup',start_time:start},'video_chat'))).toBe(`Meeting\nStandup\n${start}`)
  expect(visible(capture({summary:'Planning',start_time:start,end_time:end},'share_calendar_event')))
    .toBe(`Calendar event\nPlanning\n${start}\n${end}`)
  expect(visible(capture({topic:'Day?',options:[{text:'Mon',value:'private'},'Tue']},'vote'))).toBe('Poll\nDay?\n• Mon\n• Tue')
  expect(visible(capture({task_id:'private',summary:{content:[[{tag:'text',text:'Review'}]]},due_time:due},'todo')))
    .toBe(`Task\nReview\n${due}`)
  expect(visible(capture({content:'Merged and Forwarded Message',actions:['private']},'merge_forward')))
    .toBe('Merged and Forwarded Message')
  expect(visible(capture({text:'[红包]'},'hongbao'))).toBe('[红包]')
})

it('keeps a full original when only the optional native label exceeds the record budget', () => {
  const mentions = Array.from({length:31},(_,i) => ({id:String(i).padEnd(4096,'x')}))
  function read(padding: number) {
    const content = JSON.stringify({text:'Visible',extra:'x'.repeat(padding)})
    return page.decode({has_more:false,items:[{
      chat_id:'oc_room',message_id:'om_one',create_time:String(at),sender:{id:'ou_writer'},
      msg_type:'hongbao',body:{content},mentions
    }]}).events[0]!
  }
  const original = read(0)
  expect(original.nativeType).toBe('hongbao')
  const exact = read(131072 - JSON.stringify(original).length + 1)
  expect(exact).not.toHaveProperty('nativeType')
  expect(exact.mentions).toEqual(mentions.map(row => row.id))
  expect(visible(exact)).toBe('Visible')
})

it('retains readable content and media when the column count exceeds the public part budget', () => {
  const many = Array.from({length:1024},() => ({tag:'column',text:'a'}))
  const event = capture({elements:[row(...many),{tag:'img',img_key:'img_original'}]})
  const projected = api.messageParts!(event,'structured')!
  expect(projected).toEqual([text('a\n'.repeat(many.length)),{kind:'image',resourceId:'img_original'}])
})

it('falls back to styled runs and the original image when structured styles exceed the serialized budget', () => {
  const name = 'M'.repeat(255)
  const person = {tag:'person',user_id:'ou_user',text_align:'center'}
  const image = {kind:'image',resourceId:'img_saved'}
  for (const count of [800,810]) {
    const event = capture({json_attachment:{persons:{ou_user:{content:name}}},
      elements:[Array(count).fill(person),{tag:'img',img_key:'img_saved'}]})
    const result = api.messageParts!(event,'structured')!
    const styled = api.messageParts!(event,'styled')!
    expect(result).toHaveLength(count + 2)
    expect(result.at(-1)).toEqual(image)
    expect(feishuResourceType(event,'img_saved')).toBe('image')
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(262144)
    if (count === 800) expect(result[0]).toEqual({...text(name),style:{role:'person',align:'center'}})
    else {
      expect(result).toEqual(styled)
      expect(result[0]).toEqual({...text(name),style:{role:'mention'}})
    }
  }
})

it('preserves header and button boundaries for both property envelopes and public cards', () => {
  const header = {template:'green',title:plain('发布进展'),subtitle:plain('Sprint 42'),
    text_tag_list:[{tag:'text_tag',text:plain('已完成'),color:'blue'}]}
  const open = {tag:'button',type:'primary',text:plain('查看报告'),
    behaviors:[{type:'open_url',default_url:'https://example.org/report'}]}
  const cancel = {tag:'button',type:'danger',text:plain('撤销'),value:{action:'private-callback'}}
  const elements = [row(column(2,plain('完成 28 项')),column(1,plain('剩余 2 项'))),
    row(column(1),column(2,open)),cancel]
  for (const body of [{header,body:{elements}}, {header:{tag:'card_header',property:header},newBody:{elements}}]) {
    const event = capture(body)
    for (const channel of [api,cli]) {
      const parts = channel.messageParts!(event,'structured')!
      const view = channel.messagePresentation!(event,parts)
      expect(view).toEqual({kind:'card',tone:'success',headerSize:5,actions:[
        {index:parts.findIndex(p => p.kind === 'link' && p.text === '查看报告'),appearance:'primary'},
        {index:parts.findIndex(p => p.kind === 'text' && p.text === '撤销'),appearance:'danger'}]})
      expect(parts.slice(0,5).map(p => 'text' in p && p.text).join('')).toBe('发布进展 已完成\nSprint 42')
      expect(JSON.stringify([parts,view])).not.toContain('private-callback')
      expect(channel.messagePresentation!(event, parts.slice(1))).toBeUndefined()
    }
  }
})

it('projects only the selected header, excludes body headings and never activates a disabled link', () => {
  const event = capture({zh_cn:{elements:[
    {tag:'heading',level:2,content:'局部标题',color:'red'},
    {tag:'button',type:'primary_text',text:plain('详情'),url:'https://example.org/report'},
    {tag:'button',type:'danger_filled',text:plain('删除'),disabled:true,url:'https://example.org/remove'},
    {tag:'button',text:plain('操作'),value:{url:'https://example.org/action'}}
  ]},en_us:{header:{title:plain('Other'),template:'red'}}})
  for (const channel of [api,cli]) {
    const parts = channel.messageParts!(event,'structured')!
    expect(channel.messagePresentation!(event, parts)).toEqual({kind:'card',headerSize:0,actions:[
      {index:2,appearance:'primary'},{index:4,appearance:'danger'},{index:6,appearance:'default'}]})
    expect(parts.filter(p => p.kind === 'link').map(p => p.href)).toEqual(['https://example.org/report'])
    expect(JSON.stringify(parts)).not.toContain('Other')
  }
})

it('shares the visible title and description across structured views and searchable text without exposing native fields', () => {
  const events = [
    capture({chat_id:'oc_secret',chat_name:'[研发] 测试组',description:'版本验收',actions:[{name:'secret'}]},'share_chat'),
    capture({user_id:'ou_secret',user_name:'林墨',content:'{"private":"secret"}'},'share_user'),
    capture({title:'项目记录',messages:[{text:'secret'}]},'merge_forward')]
  const views = [
    {kind:'chat',title:'[研发] 测试组',description:'版本验收'},
    {kind:'contact',title:'林墨'},
    {kind:'forward',title:'项目记录',entries:[]}]
  for (const channel of [api,cli]) for (const [index,event] of events.entries()) {
    const parts = channel.messageParts!(event,'structured')!
    expect(channel.messagePresentation!(event,parts)).toEqual(views[index])
    expect(visible(event)).toContain(views[index]!.title)
    expect(JSON.stringify([parts,channel.messageParts!(event,false)])).not.toContain('secret')
  }
})

it('reprojects archived event times, places and head counts across both transports without leaking identifiers', () => {
  const event = capture({ summary:'Design review', start_time:String(fixtureEpoch(20817, 36000)), end_time:String(fixtureEpoch(20817, 39600)),
    start_timezone:'Asia/Shanghai', location:'Studio 3', attendees:[{id:'private-a'},{id:'private-b'}],
    description:'Bring sketches', event_id:'private-id' },'share_calendar_event')
  const saved = JSON.stringify(event)
  for (const channel of [api, cli]) {
    const archived = parseContextSignal(JSON.parse(saved))
    const parts = channel.messageParts!(archived,'structured')!
    const presentation = channel.messagePresentation!(archived,parts)
    expect(parseContextMessagePresentation(presentation,parts)).toEqual({kind:'card',headerSize:3,tone:'info'})
    expect(parts[2]).toEqual({...text('Design review'),style:{role:'title'}})
    const words = parts.map(part => 'text' in part && part.text).join('')
    expect(words).toBe(`Calendar event\nDesign review\nTime  ${fixtureDayLabel(20817)} · ${fixtureClock(18, 0)}–${fixtureClock(19, 0)} (GMT+8)\nLocation  Studio 3\nAttendees  2\nBring sketches`)
    expect(channel.messagePresentation!(archived,parts.slice(1))).toBeUndefined()
    for (const mode of [false,true,'styled'] as const)
      expect(channel.messageParts!(archived,mode)?.map(part => 'text' in part && part.text).join('')).toBe(words)
    expect(JSON.stringify(archived)).toBe(saved)
  }
})

it('keeps exclusive all-day dates, timed zone changes and opaque fields distinct', () => {
  const seconds = (instant:string) => Date.parse(instant)/1000
  const dates = {start:seconds(`${fixtureDay(20848)}T${fixtureClock(0, 0)}Z`),end:seconds(`${fixtureDay(20851)}T${fixtureClock(0, 0)}Z`),is_all_day:true, start_timezone:'America/Los_Angeles'}
  const event = {summary:'Retreat',locations:[{name:'Hilltop'}],...dates}
  for (const body of [{event_card:event},{rsvp_card_info:{basic_event_info:event}}]) {
    expect(visible(capture(body,'general_calendar')))
      .toBe(`Calendar\nRetreat\nTime  All day · ${fixtureDayLabel(20848)} – ${fixtureDayLabel(20850)}\nLocation  Hilltop`)
  }
  const shared = capture({calendar_event:{...event,status:3,calendar_id:'private-id'},attendees_count:3},'share_calendar_event')
  expect(visible(shared)).toBe(`Calendar event\nRetreat\nCancelled\nTime  All day · ${fixtureDayLabel(20848)} – ${fixtureDayLabel(20850)}\nLocation  Hilltop\nAttendees  3`)
  const late = {start_time:seconds(`${fixtureDay(20818)}T${fixtureClock(23, 30)}Z`),end_time:seconds(`${fixtureDay(20819)}T${fixtureClock(0, 30)}Z`),start_timezone:'UTC'}
  expect(visible(capture(late,'share_calendar_event'))).toContain(`${fixtureDayLabel(20818)} · ${fixtureClock(23, 30)} – ${fixtureDayLabel(20819)} · ${fixtureClock(0, 30)} (GMT)`)
  const change = {start_time:seconds(`${fixtureDay(20758)}T${fixtureClock(5, 30)}Z`),end_time:seconds(`${fixtureDay(20758)}T${fixtureClock(6, 30)}Z`),start_timezone:'America/New_York'}
  expect(visible(capture(change,'share_calendar_event'))).toContain(`${fixtureClock(1, 30)} (GMT-4) – ${fixtureClock(1, 30)} (GMT-5)`)
  expect(visible(capture({topic:'Standup',...late},'video_chat'))).toContain(fixtureClock(23, 30))
  expect(visible(capture({summary:'Submit',due_time:late.start_time,start_timezone:'UTC'},'todo'))).toContain(`Due  ${fixtureDayLabel(20818)} · ${fixtureClock(23, 30)}`)
  expect(visible(capture({summary:String(fixtureEpoch(20817, 36000)),start_time:'not scheduled'},'share_calendar_event')))
    .toBe(`Calendar event\n${String(fixtureEpoch(20817, 36000))}\nnot scheduled`)
  const partial = capture({start_time:String(fixtureEpoch(20817, 36000)),end_time:'TBC',start_timezone:'Unknown/Zone'},'share_calendar_event')
  expect(visible(partial)).toContain('TBC')
  expect(visible(partial)).toContain('GMT')
  expect(visible(partial)).not.toContain(String(fixtureEpoch(20817, 36000)))
})

it('preserves untimed original details without inventing a range, action or empty event card', () => {
  const named = capture({summary:'Open planning',location:'Room D',description:'Details soon',
    callback:{time:'private'},event_id:'private'},'share_calendar_event')
  const empty = capture({calendar_id:'private'},'share_calendar_event')
  expect(visible(named)).toBe('Calendar event\nOpen planning\nLocation  Room D\nDetails soon')
  expect(visible(empty)).toBe('Calendar event')
  for (const channel of [api,cli]) {
    const parts = channel.messageParts!(named,'structured')!
    expect(channel.messagePresentation!(named,parts)).toEqual({kind:'card',headerSize:3,tone:'info'})
    expect(channel.messagePresentation!(empty,channel.messageParts!(empty,'structured')!)).toBeUndefined()
    for (const withheld of [{...named,retained:'metadata' as const},{...named,deleted:true as const}]) {
      expect(channel.messageParts!(withheld,'structured')).toBeUndefined()
      expect(channel.messagePresentation!(withheld,parts)).toBeUndefined()
    }
  }
})

it('reads explicit calendar changes, previous time and multiple rooms without interpreting callbacks', () => {
  const update = capture({calendar_event:{summary:'Review',start_time:String(fixtureEpoch(20817, 36000) / 1000),end_time:String(fixtureEpoch(20817, 39600) / 1000),
    start_timezone:'Asia/Shanghai',locations:[{name:'Campus'},{name:'Desk 8'}],meeting_rooms:['Room B','Room C'],
    template_card_info_for_diff:{start_time:String(fixtureEpoch(20817, 32400) / 1000),end_time:String(fixtureEpoch(20817, 36000) / 1000),location:'Studio',meeting_rooms:['Room A'],
      action:'hidden',calendar_id:'private'}}},'share_calendar_event')
  const rsvp = capture({calendar_type:4,rsvp_card_info:{card_status:1,basic_event_info:{summary:'Review'},
    card_change_info:{is_time_change:true,is_location_change:false,is_rrule_change:true},is_attendee_overflow:true,
    attendee_rsvp_info:[{user_id:'123',status:2},{user_id:'456',status:4},{user_id:'789',status:5},{user_id:'654',status:99}]
  }},'general_calendar')
  for (const channel of [api,cli]) {
    for (const mode of [false,true,'styled','structured'] as const) {
      const read = (event:typeof update) => channel.messageParts!(event,mode)!.map(part=>'text' in part ? part.text : '').join('')
      expect(read(update)).toContain(`Previous time  ${fixtureDayLabel(20817)} · ${fixtureClock(17, 0)}–${fixtureClock(18, 0)} (GMT+8)`)
      expect(read(update)).toContain('Location  Campus · Desk 8')
      expect(read(update)).toContain('Previous location  Studio')
      expect(read(update)).toContain('Rooms  Room B · Room C')
      expect(read(update)).toContain('Previous rooms  Room A')
      expect(read(update)).not.toMatch(/private|hidden/)
      expect(read(rsvp)).toContain('Updated\nChanged  Time · Recurrence')
      expect(read(rsvp)).toContain('Responses (partial)  1 accepted · 1 declined')
      expect(read(rsvp)).not.toMatch(/pending|cancelled|123|456|654|789/)
    }
  }
  const invalid = capture({calendar_type:4,rsvp_card_info:{basic_event_info:{summary:'Review'},card_status:2}},'general_calendar')
  expect(visible(invalid)).toContain('Invitation no longer valid')
  expect(visible(invalid)).not.toContain('Cancelled')
})

it('shares known native emoji glyphs without interpreting lookalike prose or unknown keys', () => {
  const icon = {tag:'emotion',emoji_type:'SMILE'}
  for (const event of [capture({elements:[icon]}),capture({content:[[icon]]},'post')]) {
    for (const channel of [api,cli]) {
      expect(channel.messageParts!(event,'structured')).toEqual([{kind:'text',text:'[SMILE]',style:{role:'emoji',glyph:'🙂'}}])
      expect(channel.messageParts!(event,'styled')).toEqual([text('[SMILE]')])
    }
  }
  const words = capture({content:[[{tag:'text',text:'[SMILE]'},{tag:'emoji',key:'Mystery'}]]},'post')
  expect(api.messageParts!(words,'structured')).toEqual([text('[SMILE]'),{...text('[Mystery]'),style:{role:'emoji'}}])
})
