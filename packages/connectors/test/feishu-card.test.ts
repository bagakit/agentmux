import { expect, it } from 'vitest'
import { feishuQuestionCard } from '../src/adapters/feishu/question-card.js'
import { feishuReplyCard } from '../src/adapters/feishu/reply-card.js'
import { createFeishuContextChannel } from '../src/human/feishu.js'
import { createFeishuCliContextChannel } from '../src/human/feishu-cli.js'
import { projectFeishuCard } from '../src/human/feishu-card.js'
import { feishuMessageParts, feishuResources, feishuResourceType } from '../src/human/feishu-content.js'
import { messagePage } from '../src/human/feishu-history.js'
import { openHistoryWindow } from '../src/human/history.js'

const source = { adapterId:'feishu', accountId:'ou_reader', channelId:'oc_chat' }
const at = 365 * 86_400_000
const page = messagePage(source, openHistoryWindow(source, null, { from: at, to: at + 1 }))
function read(card: object) {
  const content = JSON.stringify(card)
  const { events } = page.decode({has_more:false,items:[{
    message_id:'om_example', chat_id:source.channelId, sender:{id:'ou_writer'}, create_time:String(at),
    msg_type:'interactive', body:{content}, mentions:[{key:'@_user_1', id:'ou_peer', name:'Taylor'}]
  }]})
  const event = events[0]!
  const styled = feishuMessageParts(event, 'styled')
  expect(event.text).toBe(content)
  return {event,styled}
}
const plain = (content: string) => ({tag:'plain_text',property:{content}})
const text = (text: string) => ({kind:'text',text})
const mention = (value: string) => ({...text(value),style:{role:'mention'}})
const url = 'https://example.org/brief'

it('reads the original pending question, options and written answer instructions in order', () => {
  const prompt = '部署到哪个环境？'
  const card = feishuQuestionCard({kind:'question',status:'pending',text:prompt,actionRef:'private-action',
    questions:[{id:'private-field',prompt,acceptsText:true,
      options:[{id:'private-staging',label:'预发布'},{id:'private-production',label:'生产'}]}]
  },'private-session',{kind:'agent'})
  const {event,styled} = read(card)
  const captions = ['Choose an option','预发布','生产','Or write your answer','Your answer','Submit answers','Open in amux']
  const visible = ['Agent · Question',prompt,'Choose one option or write an answer. Written text is used when provided.',
    ...captions].join('\n')
  for (const parts of [styled,feishuMessageParts(event,true),feishuMessageParts(event,false)]) {
    expect(parts?.map(part => part.kind === 'text' ? part.text : part.kind).join('')).toBe(visible)
    expect(JSON.stringify(parts)).not.toMatch(/private-|question_0|submit_original_answer|amux:\/\//u)
  }
  expect(styled?.flatMap(part => part.kind === 'text' && part.style?.role === 'action' ? [part.text] : [])).toEqual(captions)
  expect(event.resources).toBeUndefined()
})

it('reads only display labels from static controls inside an action group', () => {
  const hidden = {tag:'img',img_key:'img_private'}
  const {event,styled} = read({elements:[{tag:'action',property:{actions:[
    {tag:'multi_select_static',property:{placeholder:plain('Choose'),options:[
      {text:{tag:'plain_text',property:{i18nContent:{zh_cn:'甲',en_us:'A'}}},value:hidden},
      {property:{text:plain(url),value:'private-value',url}}, {value:'missing-label'}
    ],behaviors:[{type:'callback',value:hidden}]}},
    {tag:'input',property:{label:plain('Details'),placeholder:plain('Add text'),description:plain('Optional'),
      defaultValue:'private-answer',value:hidden,fields:[hidden]}},
    {type:'callback',action:{url},value:hidden},hidden
  ]}},{tag:'img',img_key:'img_visible'}]})
  const captions = ['Choose','甲',url,'Details','Add text','Optional']
  const image = {kind:'image',resourceId:'img_visible'}
  expect(styled).toEqual([...captions.flatMap(value => [{...text(value),style:{role:'action'}},text('\n')]),image])
  expect(feishuMessageParts(event,true)).toEqual([...captions.flatMap(value => [{...text(value),format:'literal'},text('\n')]),image])
  expect(event.resources).toEqual(['img_visible'])
  expect(() => feishuResourceType({...event,resources:['img_visible','img_private']},'img_private')).toThrow()
})

it('keeps overflow menu captions read-only inside an action group or a standalone localized form', () => {
  const hidden = {tag:'img',img_key:'img_private'}
  const menu = {tag:'overflow',property:{options:[
    {text:{tag:'plain_text',property:{i18nContent:{zh_cn:'详情',en_us:'Details'}}},actions:[{type:'open_url',action:{url}}]},
    {text:plain(url),value:hidden,actions:[{type:'callback',action:{url,value:hidden}}]},
    {text:plain('Archive'),disabled:true},{value:'private-label',url}
  ]}}
  for (const wrapper of [{tag:'action',property:{actions:[menu]}},{tag:'form',elements:[menu]}]) {
    const {event,styled} = read({i18n_elements:{zh_cn:[wrapper],en_us:[hidden]}})
    const labels = ['详情',url,'Archive']
    const captions = (attrs:object) => labels.flatMap(value => [{...text(value),...attrs},text('\n')]).slice(0,-1)
    expect(styled).toEqual(captions({style:{role:'action'}}))
    expect(feishuMessageParts(event,true)).toEqual(captions({format:'literal'}))
    expect(feishuMessageParts(event,false)).toEqual([text(labels.join('\n'))])
    expect(event.resources).toBeUndefined()
  }
})

it('keeps image choices in order and grants only explicit native keys from the selected options', () => {
  const hidden = {tag:'img',img_key:'img_private'}
  const choice = {img_key:'img_a',alt:plain('Front'),value:hidden}
  const control = {tag:'select_img',property:{name:'private-field',selectedValues:['img_selected'],options:[
    {imageID:'img_internal',value:'img_value',image:{url},actions:[{type:'callback',action:hidden}]},
    {img_key:url,value:'img_other'},choice,{property:{image_key:'img_b'}},choice
  ]}}
  const front = {kind:'image',resourceId:'img_a',name:'Front'}
  const back = {kind:'image',resourceId:'img_b'}
  for (const wrapper of [{tag:'action',property:{actions:[control]}},{tag:'form',property:{elements:[control]}}]) {
    const {event,styled} = read({body:{elements:[hidden]},newBody:{i18nElements:{zh_cn:[wrapper],en_us:[hidden]}},
      json_attachment:{images:{img_internal:{origin_key:'img_origin'}}}})
    expect(event.resources).toEqual(['img_a','img_b'])
    expect(styled).toEqual([front,text('\n'),back,text('\n'),front])
    for (const channel of [createFeishuContextChannel(),createFeishuCliContextChannel()]) {
      expect(channel.messageParts!(event,'styled')).toEqual(styled)
      expect(channel.messageParts!(event,true)).toEqual(styled)
    }
    expect(feishuResourceType(event,'img_a')).toBe('image')
    expect(feishuResourceType(event,'img_b')).toBe('image')
    for (const key of ['img_private','img_internal','img_origin','img_selected','img_value','img_other',url])
      expect(() => feishuResourceType({...event,resources:[key]},key)).toThrow()
  }
})

it('retains image choice captions offline and skips private-only choices when selecting a translation', () => {
  const invalid = {tag:'select_img',options:[{imageID:'img_internal',value:{image_key:'img_private'}},{img_key:url}]}
  const control = {tag:'select_img',label:plain('Pick'),options:[
    {img_key:'img_current',alt:plain('Cover')},{imageID:'img_other',text:plain('Other')}
  ],description:plain('Optional')}
  const {event} = read({i18n_elements:{zh_cn:[invalid],en_us:[control]}})
  expect(event.resources).toEqual(['img_current'])
  const offline = {...event,resources:['img_other']}
  expect(feishuMessageParts(offline,false)).toEqual([text('Pick\nCover\nOther\nOptional')])
  expect(() => feishuResourceType(offline,'img_current')).toThrow()
})

it('discovers image choices without reading unrelated control values or option labels', () => {
  for (const count of [1,500]) {
    let reads = 0
    const options = Array.from({length:count},() => ({
      get value() { reads++; return {img_key:'img_private'} },
      get alt() { reads++; return plain('Other') },
      get text() { reads++; return plain('Other') }
    }))
    for (const choices of [options,options.map(property => ({property}))]) {
      const card = {elements:[{tag:'select_img',options:[{property:{image_key:'img_selected'}},...choices]}]}
      expect([...feishuResources('card',card)]).toEqual([['img_selected','image']])
    }
    expect(reads).toBe(0)
  }
})

it('keeps the Markdown body columns from a native reply on both styled readers', () => {
  const {event} = read(feishuReplyCard(`| 项目 | 进度 |\n|---|---|\n| **报告** | [计划](${url}) |`))
  const table = {kind:'table',header:['项目','进度'],rows:[['**报告**',`[计划](${url})`]]}
  for (const channel of [createFeishuContextChannel(), createFeishuCliContextChannel()]) {
    expect(channel.messageParts!(event,'styled')).toEqual([{...table,markdownColumns:[0,1]}])
    for (const rich of [true,false]) expect(channel.messageParts!(event,rich)).toEqual([table])
  }
})

it('indexes only declared Markdown columns after filtering and deduplicating native names', () => {
  const value = `**Report**\n[Brief](${url}) \\*`
  const {styled,event} = read({elements:[{tag:'table',property:{
    columns:[{name:'',data_type:'lark_md'},{name:'plain',display_name:'**Raw**',data_type:'text'},
      {name:'first',data_type:'lark_md'},{name:'first',data_type:'lark_md'},
      {name:'unknown',data_type:'markdown'},{name:'last',data_type:'lark_md'}],
    rows:[{plain:value,first:{data:value},unknown:value,last:value,secret:{image_key:'img_hidden'}}]
  }}]})
  expect(styled).toEqual([{kind:'table',header:['**Raw**','first','unknown','last'],
    rows:[[value,value,value,value]],markdownColumns:[1,3]}])
  expect(event.resources).toBeUndefined()
})

it('keeps parsed Markdown cells in embedded and standalone native tables without promoting their metadata', () => {
  const markdown = (...elements:object[]) => ({tag:'markdown',property:{originTag:'lark_md',elements,markdownElements:[]}})
  const embedded = {tag:'table',property:{
    columns:[{name:'0',displayName:'PR',dataType:'markdown'},{name:'1',displayName:'内容',dataType:'markdown'}],
    rows:[{0:{data:markdown(plain('#1'))},1:{data:markdown(plain('加急'),plain('标记'))}}]
  }}
  const standalone = {tag:'table',property:{
    columns:[{name:'price',displayName:'每月',dataType:'number'},{name:'note',displayName:'说明',dataType:'markdown'}],
    rows:[{price:{data:0},note:{data:markdown(plain('预授权 $100'),{tag:'br'},
      {tag:'link',property:{url,elements:[plain('会退回')]}},{tag:'img',img_key:'img_private'})}}]
  }}
  const {event,styled} = read({newBody:{elements:[markdown(plain('结论'),embedded),standalone]}})
  expect(styled).toEqual([text('结论'),{kind:'table',header:['PR','内容'],rows:[['#1','加急标记']]},text('\n'),
    {kind:'table',header:['每月','说明'],rows:[['0','预授权 $100\n会退回']]}])
  expect(event.resources).toBeUndefined()
  for (const rich of [true,false]) expect(feishuMessageParts(event,rich)).toEqual(styled)
})

it('selects a valid table by shape without materializing any of its rows during resource discovery', () => {
  for (const count of [1,1000]) {
    let reads = 0
    const rows = Array.from({length:count},() => ({get task() { reads++; return {data:'Task'} }}))
    const table = {tag:'table',property:{columns:[{name:'task'}],rows}}
    const languages = {i18n_elements:{zh_cn:[table],en_us:[{tag:'img',img_key:'img_old'}]}}
    const card = {elements:[languages,{tag:'img',img_key:'img_current'}]}
    expect([...feishuResources('card',card)]).toEqual([['img_current','image']])
    expect(reads).toBe(0)
  }
})

it('uses the same decoded text and named people inside native Markdown table cells', () => {
  const data = {tag:'markdown',property:{elements:[
    plain('A &amp; B<br/>'),{tag:'person_list',persons:[{user_id:'@_user_1'}]},
    {tag:'code_span',property:{content:'&lt;raw&gt;'}}
  ]}}
  const {styled} = read({elements:[{tag:'table',columns:[{name:'team'}],rows:[{team:{data}}]}]})
  expect(styled).toEqual([{kind:'table',header:['team'],rows:[['A & B\n@Taylor<raw>']]}])
})

it('reads compact user cards by row, keeping title, link label, mention and line breaks', () => {
  const {event,styled} = read({title:'Report', elements:[
    [{tag:'text',text:'See '},{tag:'a',href:url,text:'brief'},{tag:'text',text:' for '},{tag:'at',user_id:'@_user_1'}],
    [{tag:'text',text:'Today'}]
  ]})
  expect(styled).toEqual([{...text('Report'),style:{role:'title'}},text('\nSee '),
    {kind:'link',text:'brief',href:url},text(' for '),mention('@Taylor'),text('\nToday')])
  for (const rich of [true,false]) expect(feishuMessageParts(event,rich)).toEqual([
    text('Report\nSee '),{kind:'link',text:'brief',href:url},text(' for @Taylor\nToday')])
})

const heading = (title:string,size:number,expanded = false) =>
  ({...text(title),style:{role:'title'},disclosure:{size,expanded}})

it('counts emitted parts of nested panels without merging inner or outer text with the following block', () => {
  const hidden = {tag:'img',img_key:'img_hidden'}
  const inner = {tag:'collapsible_panel',property:{expanded:true,
    header:{title:plain('Open'),expandedTitle:plain('Inside'),icon:hidden},
    i18nElements:{zh_cn:[{tag:'select_img',options:[{img_key:'img_chart',value:hidden}]},plain('End')],en_us:[hidden]}
  }}
  const title = {tag:'markdown',property:{elements:[plain('影响'),{tag:'br'},{tag:'link',property:{content:'范围',url}}]}}
  const outer = {tag:'collapsible_panel',property:{expanded:false,header:{title,expandedTitle:plain('Close')},
    elements:[plain('Start'),inner,plain('After')]}}
  const {event,styled} = read({schema:'2.0',newBody:{tag:'body',property:{elements:[plain('Before'),outer,plain('Tail')]}}})
  const chart = {kind:'image',resourceId:'img_chart'}
  expect(styled).toEqual([text('Before\n'),{...heading('影响',6),disclosure:{size:6,expanded:false,titleSize:3}},
    text('\n'),{kind:'link',text:'范围',href:url,style:{role:'title'}},text('\nStart\n'),heading('Inside',3,true),
    text('\n'),chart,text('\nEnd'),text('\nAfter'),text('\nTail')])
  expect(event.resources).toEqual(['img_chart'])
  expect(feishuResourceType(event,'img_chart')).toBe('image')
  expect(() => feishuResourceType({...event,resources:['img_hidden']},'img_hidden')).toThrow()
  for (const channel of [createFeishuContextChannel(),createFeishuCliContextChannel()]) {
    expect(channel.messageParts!(event,'styled')).toEqual(styled)
    for (const rich of [false,true]) {
      const parts = channel.messageParts!(event,rich)
      expect(parts?.some(part => 'disclosure' in part)).toBe(false)
      expect(parts?.map(part => 'text' in part ? part.text : part.kind).join(''))
        .toBe('Before\n影响\n范围\nStart\nInside\nimage\nEnd\nAfter\nTail')
    }
  }
})

it('keeps the prefix before a collapse divider visible and separates folded controls from the next panel', () => {
  const panel = {tag:'collapsible_panel',header:{title:{tag:'markdown',content:'Details'}},elements:[
    plain('Always'),{tag:'collapse_divider'},{tag:'overflow',options:[{text:plain(url)}]}
  ]}
  const adjacent = {tag:'collapsible_panel',expanded:'true',header:{title:{tag:'link',text:plain('Next'),url}},
    elements:[plain('Last'),{tag:'br'}]}
  const {event,styled} = read({elements:[panel,adjacent,plain('Outside')]})
  expect(styled).toEqual([text('Always\n'),{...heading('Details',2),format:'markdown'},text('\n'),{...text(url),style:{role:'action'}},
    text('\n'),{...heading('Next',1),kind:'link',href:url},text('\nLast\n'),text('Outside')])
  for (const rich of [false,true]) expect(feishuMessageParts(event,rich)?.map(part=>'text' in part && part.text).join(''))
    .toBe('Always\nDetails\n'+url+'\nNext\nLast\nOutside')
})

it('keeps authored markup in a panel heading and ignores a break-only heading when selecting a language', () => {
  const panel = (content:string) => ({tag:'collapsible_panel',header:{title:{tag:'markdown',content}},elements:[plain('Body')]})
  const content = `**本周** [计划](${url}) &amp; 数字`
  expect(read({elements:[panel(content)]}).styled).toEqual([{...heading(content,1),format:'markdown'},text('\nBody')])
  const {event,styled} = read({i18n_elements:{zh_cn:[{...panel('<br/>'),elements:[]}],en_us:[{tag:'img',img_key:'img_cover'}]}})
  expect(event.resources).toEqual(['img_cover'])
  expect(styled).toEqual([{kind:'image',resourceId:'img_cover'}])
})

it('keeps empty and unnamed panels readable without adding empty folds or dropping their controls', () => {
  const {event,styled} = read({elements:[
    {tag:'collapsible_panel',header:{title:plain('Title')},elements:[]},
    {tag:'collapsible_panel',elements:[plain('Body'),{tag:'input',label:plain('Answer')}]},
    {tag:'collapsible_panel',header:{title:plain('Only')},elements:[{tag:'br'}]},
    {tag:'collapsible_panel',header:{title:plain('Photo')},elements:[{tag:'img',img_key:'img_cover'}]}
  ]})
  expect(styled?.filter(part => 'disclosure' in part)).toEqual([heading('Photo',2)])
  const offline = feishuMessageParts({...event,resources:[]},'styled')
  expect(offline?.some(part => 'disclosure' in part)).toBe(false)
  expect(offline?.map(part => 'text' in part ? part.text : part.kind).join('').trimEnd()).toBe('Title\nBody\nAnswer\nOnly\n\nPhoto')
})

it('reads one body and one translation, with explicit roles and typography only on styled reads', () => {
  const {event,styled} = read({
    header:{tag:'card_header',property:{template:'green',title:plain('Done'),subtitle:plain('Sprint')}},
    body:{elements:[plain('obsolete')]}, newBody:{elements:[
      {tag:'note',property:{i18nElements:{zh_cn:[{tag:'plain_text',property:{
        content:'注意',textStyle:{attributes:['bold','bold','underline','strikethrough','unknown']}}}],en_us:[plain('Note')]}}},
      {tag:'hr'},
      {tag:'blockquote',property:{elements:[plain('Review')]}},
      {tag:'action',actions:[{tag:'button',property:{type:'primary',text:plain('Confirm'),
        actions:[{type:'callback',action:{url}}, {type:'callback',value:'hidden'}]}}]}
    ]}
  })
  expect(styled?.filter(part => 'style' in part)).toEqual([
    {...text('Done'),style:{role:'title',tone:'success'}},{...text('Sprint'),style:{role:'subtitle',tone:'success'}},
    {...text('注意'),style:{role:'note',marks:['bold','underline','strike']}},
    {...text('───'),style:{role:'divider'}},{...text('Review'),style:{role:'quote'}},
    {...text('Confirm'),style:{role:'action',tone:'info'}}
  ])
  expect(JSON.stringify(styled)).not.toMatch(/obsolete|Note|hidden|example\.org/u)
  expect(feishuMessageParts(event)?.some(part => 'style' in part)).toBe(false)
})

it('keeps adjacent markdown runs inline, resolves nested addresses once and distinguishes node ids from users', () => {
  const {styled} = read({body:{elements:[{tag:'markdown',property:{elements:[
    plain('A &amp; '),plain('B'),{tag:'br'},{tag:'at',id:'node',property:{content:'@Sam',userID:'ou_peer'}},
    plain(' / '),{tag:'at_all'},{tag:'link',property:{content:'Brief',url:{url}}},
    {tag:'link',property:{content:'Other',anchor:{href:url+'/other'}}},
    {tag:'link',property:{content:'Forbidden',url:'file:///tmp/unsafe'}}
  ]}}]}})
  expect(styled).toEqual([text('A & B\n'),mention('@Sam'),text(' / '),mention('@all'),{kind:'link',text:'Brief',href:url},
    {kind:'link',text:'Other',href:url+'/other'},text('Forbidden')])
})

it('unwraps complete card paragraphs across styled text, mentions and links on both archived channels', () => {
  const runs = [
    {tag:'text',property:{textStyle:{attributes:['bold']},i18nContent:{zh_cn:'<p>请 ',en_us:'Other'}}},
    {tag:'at',user_id:'@_user_1'}, {tag:'text',text:' 看 '}, {tag:'link',property:{content:'R&amp;D',url:{url}}},
    {tag:'text',text:'。</p><p></p><p>附图'}, {tag:'img',img_key:'img_saved'}, {tag:'text',text:'</p>'}
  ]
  const card = {body:{elements:[{tag:'markdown',property:{i18nElements:{zh_cn:runs,en_us:[{tag:'img',img_key:'img_other'}]}}}]}}
  const {event,styled} = read(card)
  const link = {kind:'link',text:'R&D',href:url}
  const tail = [link,text('。\n\n附图'),{kind:'image',resourceId:'img_saved'}]
  expect(styled).toEqual([{...text('请 '),style:{marks:['bold']}},mention('@Taylor'),text(' 看 '),...tail])
  expect(event.resources).toEqual(['img_saved'])
  for (const channel of [createFeishuCliContextChannel(),createFeishuContextChannel()]) {
    const saved = JSON.parse(JSON.stringify(event))
    expect(channel.messageParts!(saved,'structured')).toEqual([
      {...text('请 '),style:{marks:['bold']}}, {...text('@Taylor'),style:{role:'mention',mentionId:'ou_peer'}}, text(' 看 '), ...tail
    ])
    expect(channel.messageParts!(saved,false)).toEqual([text('请 @Taylor 看 '),...tail])
    expect(channel.resourceKeys!(saved)).toEqual(['img_saved'])
    expect(saved).toEqual(event)
  }
})

it('preserves literal code inside split card paragraphs, including code boundaries in other runs', () => {
  const run = (content:string) => ({tag:'text',content})
  const literal = '<p>示例</p>'
  const runs = [run('<p>一'),{tag:'code_span',content:literal},{...run(literal),style:['inline_code']},
    run('</p><p>二`'),run(literal),run('`</p>')]
  const {styled} = read({elements:[{tag:'lark_md',elements:runs},plain(literal)]})
  const code = {...text(literal),style:{marks:['code']}}
  expect(styled).toEqual([text('一'),code,code,text('\n二`'+literal+'`\n'+literal)])
})

it('leaves incomplete card paragraphs or text outside their wrappers intact', () => {
  const run = (content:string) => ({tag:'text',content})
  const pair = [run('<p>甲'),{tag:'at_all'},run('乙</p>')]
  for (const runs of [[...pair,run('尾注')],[run('举例'),...pair],[...pair,run('<p>未闭合')],
    [run('<p dir="rtl">甲'),...pair.slice(1)], [run('<p>甲'),{tag:'code_span',content:'乙</p>'}]]) {
    const {styled} = read({elements:[{tag:'markdown',elements:runs}]})
    expect(styled?.map(part => 'text' in part && part.text).join('')).toBe(
      runs.map(node => 'content' in node ? node.content : '@all').join(''))
  }
})

it('reads split card paragraphs in linear work and skips their text during resource discovery', () => {
  for (const count of [1,256]) {
    let reads = 0, result = ''
    const run = (value:string) => ({tag:'text',get content() { reads++; return value }})
    const lines = Array.from({length:count},(_,i) => String(i))
    const elements = lines.flatMap(line => [run('<p>'+line),{tag:'at_all'},run('</p>')])
    const card = {elements:[{tag:'markdown',elements}]}
    expect([...feishuResources('card',card)]).toEqual([])
    expect(reads).toBe(0)
    projectFeishuCard(card,{rich:'structured',labels:new Map(),text(value) { result += value },
      separate() {}, link() {}, code() {}, markdown() {}, media() { return false }, table() {}})
    expect(result).toBe(lines.map(line => line+'@all').join('\n'))
    expect(reads).toBeLessThanOrEqual(count * 4)
  }
})

it('keeps literal code lines and protects inline code from mention or URL conversion', () => {
  const literal = '<at id=ou_peer>Sam</at>'
  const content = '`'+literal+'` '+literal+'\n\n~~~\n'+literal+'\n~~~'
  const {styled} = read({body:{elements:[
    {tag:'markdown',content},
    {tag:'markdown',property:{elements:[{tag:'code_span',property:{content:'&lt;x&gt; '+url}}]}},
    {tag:'code_block',property:{contents:[
      {contents:[{content:'foo'},{content:'(1)\r\n'}]},{contents:[]},{contents:[{content:'&lt; '+url}]}]}}
  ]}})
  expect(styled).toEqual([
    {...text('`'+literal+'` @Sam\n\n~~~\n'+literal+'\n~~~'),format:'markdown'},text('\n'),
    {...text('<x> '+url),style:{marks:['code']}},text('\n'),{...text('foo(1)\n\n&lt; '+url),format:'code'}
  ])
})

it('decodes the supported tags inside a parsed markdown run without promoting ordinary text or labels', () => {
  const literal = 'A&amp;B<br/><a href="'+url+'?x=1&amp;y=2">Q&amp;A</a><font color="red">Urgent</font>'
  expect(read({elements:[plain(literal),{tag:'markdown',property:{elements:[plain(literal)]}}]}).styled)
    .toEqual([text(literal+'\nA&B\n'),{kind:'link',href:url+'?x=1&y=2',text:'Q&A'},
      {...text('Urgent'),style:{tone:'danger'}}])
})

it('limits attachments to visible card leaves while keeping repeat occurrences, names and unavailable image alt text', () => {
  const image = {tag:'img',img_key:'img_chart',alt:plain('Chart')}
  const {event,styled} = read({i18n_elements:{zh_cn:[image,plain('Next'),image,
    {tag:'img',alt:plain('Offline')},{tag:'video',file_key:'file_clip',file_name:'demo.mp4'},
    {tag:'button',text:plain('OK'),behaviors:[{type:'callback',value:{image_key:'img_hidden'}}]}],
    en_us:[{tag:'img',img_key:'img_other'}]}})
  const part = {kind:'image',resourceId:'img_chart',name:'Chart'}
  expect(event.resources).toEqual(['img_chart','file_clip'])
  expect(styled?.slice(0,5)).toEqual([part,text('\nNext\n'),part,text('\nOffline\n'),
    {kind:'video',resourceId:'file_clip',name:'demo.mp4'}])
})

it('reads a fallback once, numbers flat list items by level, and unwraps only declared table cells', () => {
  const {styled} = read({elements:[
    {tag:'markdown_v1',property:{elements:[{tag:'future',content:'hidden'}]},fallback:{tag:'markdown',
      property:{elements:[plain('Backup'),plain(' text')]}}},
    {tag:'list',property:{items:[{type:'ol',elements:[plain('First')]},{level:1,elements:[plain('Child')]},
      {type:'ol',elements:[plain('Second')]}]}},
    {tag:'table',property:{columns:[{name:'task',displayName:{zh_cn:'工作项'}},{name:'count',displayName:'Count'}],
      rows:[{task:{data:plain('Task')},count:{data:0},other:'hidden'},{task:{data:[{label:'QA'}]},count:{data:false}}]}}
  ]})
  expect(styled).toEqual([text('Backup text\n1. First\n  • Child\n2. Second\n'),
    {kind:'table',header:['工作项','Count'],rows:[['Task','0'],['QA','false']]}])
})

it('uses only explicit navigation targets on buttons and never promotes a callback URL', () => {
  const button = (type: string, url: string) => ({
    tag:'button', property:{text:plain('Open'),actions:[{type,action:{url}}]}
  })
  const {styled} = read({body:{elements:[
    button('open_url',url), button('callback',url+'/callback'), button('open_url','https://user@example.org/secret')
  ]}})
  expect(styled).toEqual([{kind:'link',href:url,text:'Open',style:{role:'action'}},text('\n'),
    {...text('Open'),style:{role:'action'}},text('\n'),{...text('Open'),style:{role:'action'}}])
})

it('retains read-only captions and inline code beside authored links without style hints', () => {
  const code = `<a href="${url}">Sample</a>`
  const {event,styled} = read({elements:[{tag:'markdown',property:{elements:[
    {tag:'button',text:plain(url),behaviors:[{type:'callback',value:{url}}]},
    plain(' '),{tag:'code_span',property:{content:url}},plain(' '),
    {tag:'plain_text',property:{content:code,textStyle:{attributes:['inline_code']}}},plain(' '),
    {tag:'button',text:plain('Read'),behaviors:[{type:'open_url',default_url:url}]}
  ]}}]})
  const space = text(' ')
  const link = {kind:'link',href:url,text:'Read'}
  const action = {role:'action'}
  const marks = ['code']
  expect(styled).toEqual([{...text(url),style:action},space,{...text(url),style:{marks}},space,
    {...text(code),style:{marks}},space,{...link,style:action}])
  const literal = {...text(url),format:'literal'}
  expect(feishuMessageParts(event,true)).toEqual([literal,space,literal,space,{...text(code),format:'literal'},space,link])
})

it('retains literal button and code captions after a styled card exceeds the part budget', () => {
  const runs = Array.from({length:1050}, () => ({tag:'text',text:'x',style:['italic']}))
  const {styled,event} = read({elements:[[...runs,{tag:'button',text:plain(url)},plain(' '),{tag:'code_span',content:url}]]})
  const literal = {...text(url),format:'literal'}
  expect(styled).toEqual([text('x'.repeat(runs.length)),literal,text(' '),literal])
  expect(feishuMessageParts(event,true)).toEqual(styled)
})

it('preserves the displayed body and native image keys when newer alternatives or fallbacks are blank', () => {
  for (const fallback of [{}, {tag:'fallback_text',property:{content:''}},
    {tag:'img',img_key:'img_fallback'}, {tag:'fallback_text',property:{content:'&#x20;&nbsp;'}},
    {tag:'markdown',content:'&#160;<br>'}, {tag:'markdown',elements:[plain(' ')]}]) {
    const {event,styled} = read({newBody:{elements:[]},body:{elements:[
      {tag:'markdown_v1',property:{elements:[plain('A'),{tag:'img',img_key:'img_a'}]},fallback}
    ]}})
    expect(event.resources).toEqual(['img_a'])
    expect(feishuResourceType(event,'img_a')).toBe('image')
    expect(styled).toEqual([text('A'),{kind:'image',resourceId:'img_a'}])
  }
})

it('counts a literal break in inline code as visible before selecting the body and its images', () => {
  const code = {tag:'plain_text',property:{content:'<br/>',textStyle:{attributes:['inline_code']}}}
  const {event,styled} = read({newBody:{elements:[{tag:'markdown',property:{elements:[code]}}]},
    body:{elements:[{tag:'img',img_key:'img_old'}]}})
  expect(event.resources).toBeUndefined()
  expect(styled).toEqual([{...text('<br/>'),style:{marks:['code']}}])
  expect(feishuMessageParts(event,true)).toEqual([{...text('<br/>'),format:'literal'}])
  expect(feishuMessageParts(event,false)).toEqual([text('<br/>')])
  expect(() => feishuResourceType({...event,resources:['img_old']},'img_old')).toThrow()
})

it('requires visible text from the same rendered fallback even when it includes an image', () => {
  const project = (run:object) => read({elements:[{tag:'markdown_v1',property:{elements:[plain('A'),{tag:'img',img_key:'img_a'}]},
    fallback:{tag:'markdown',property:{elements:[run,{tag:'img',img_key:'img_fallback'}]}}}]})
  for (const run of [{tag:'br'},plain('<br/>'),plain('&nbsp;<br>')]) {
    const {event,styled} = project(run)
    expect(event.resources).toEqual(['img_a'])
    expect(styled).toEqual([text('A'),{kind:'image',resourceId:'img_a'}])
    expect(() => feishuResourceType({...event,resources:['img_a','img_fallback']},'img_fallback')).toThrow()
  }
  const {event,styled} = project(plain('B'))
  expect(event.resources).toEqual(['img_fallback'])
  expect(styled).toEqual([text('B'),{kind:'image',resourceId:'img_fallback'}])
})

it('probes a fallback once when choosing both the card body and its resources', () => {
  for (const count of [1,500]) {
    let reads = 0
    const runs = Array.from({length:count},() => ({tag:'plain_text',get content() { reads++; return 'Visible' }}))
    const fallback = {tag:'markdown',elements:[...runs,{tag:'img',img_key:'img_current'}]}
    const card = {newBody:{elements:[{tag:'markdown_v1',elements:[plain('A')],fallback}]},
      body:{elements:[{tag:'img',img_key:'img_old'}]}}
    expect([...feishuResources('card',card)]).toEqual([['img_current','image']])
    expect(reads).toBe(1)
  }
})

it('selects a visible translation across card envelopes and never collects discarded branches', () => {
  const image = {tag:'img',img_key:'img_report'}
  const hidden = {tag:'img',img_key:'img_private'}
  const blank = [plain(' '),{tag:'hr'},{tag:'markdown',content:'&nbsp;&#x20;<br/>'},
    {tag:'button',text:plain(' '),behaviors:[{type:'callback',value:hidden}]},{tag:'img',img_key:'../invalid'}]
  const report = [plain('Report'),image,image]
  const variants = {zh_cn:blank,en_us:report,ja_jp:[hidden]}
  for (const card of [
    {i18n_elements:variants,elements:[hidden]},
    {body:{tag:'body',property:{i18nElements:variants,elements:[hidden]}}},
    {zh_cn:{body:{elements:blank}},en_us:{elements:report},ja_jp:{elements:[hidden]}},
    {i18n_elements:{zh_cn:blank},elements:report},
    {newBody:{elements:blank},body:{elements:report}}
  ]) {
    const {event,styled} = read(card)
    const part = {kind:'image',resourceId:'img_report'}
    expect(event.resources).toEqual(['img_report'])
    expect(styled).toEqual([text('Report\n'),part,text('\n'),part])
    expect(feishuMessageParts(event,true)).toEqual(styled)
    expect(feishuResourceType(event,'img_report')).toBe('image')
    expect(() => feishuResourceType({...event,resources:['img_private','img_report']},'img_private')).toThrow()
  }
})

it('keeps image-only, form-only and table-only translations ahead of other languages', () => {
  const image = {tag:'img',img_key:'img_first'}
  const other = [plain('Other'),{tag:'img',img_key:'img_other'}]
  const {event,styled} = read({i18n_elements:{en_us:other,zh_cn:[image]}})
  expect(event.resources).toEqual(['img_first'])
  expect(styled).toEqual([{kind:'image',resourceId:'img_first'}])
  expect(feishuMessageParts({...event,resources:['img_other']},'styled')).toBeUndefined()
  const field = {tag:'select_static',options:[{text:plain('Choice'),value:'private'}]}
  const table = {tag:'table',columns:[{name:'Status'}],rows:[{Status:'Done'}]}
  const result = read({elements:[{i18n_elements:{en_us:other,zh_cn:[field]}},{i18n_elements:{en_us:other,zh_cn:[table]}}]})
  expect(result.event.resources).toBeUndefined()
  expect(result.styled).toEqual([{...text('Choice'),style:{role:'action'}},text('\n'),
    {kind:'table',header:['Status'],rows:[['Done']]}])
})

it.each([
  {tag:'button',text:plain('&#32;'),value:{image_key:'img_private'}},
  {tag:'img',alt:plain('&nbsp;')},
  {tag:'file',text:plain('&#xA0;')}
])('does not let a blank $tag label mask a visible translation', blank => {
  const report = [plain('Report'),{tag:'img',img_key:'img_report'}]
  const {event,styled} = read({i18n_elements:{zh_cn:[blank],en_us:report}})
  expect(event.resources).toEqual(['img_report'])
  expect(styled).toEqual([text('Report\n'),{kind:'image',resourceId:'img_report'}])
})

it('skips blank character references without decoding a visible reference twice', () => {
  const {styled} = read({elements:[
    {tag:'markdown',i18n_content:{zh_cn:'<br/>&nbsp;',en_us:'Report'}},
    {tag:'markdown',property:{i18nElements:{zh_cn:[plain('&#xA0;')],en_us:[plain('Next')]}}},
    {tag:'markdown',property:{i18nElements:{zh_cn:[plain('&amp;nbsp;')],en_us:[plain('Other')]}}},
    {tag:'markdown',elements:[plain('&#x20;')],content:'Body'}
  ]})
  expect(styled).toEqual([{...text('Report'),format:'markdown'},text('\nNext\n&nbsp;\n'),{...text('Body'),format:'markdown'}])
})

it('stops inspecting translations after a visible preferred branch regardless of native key order', () => {
  for (const size of [1,500]) {
    let reads = 0
    const inactive = Array.from({length:size},() => ({tag:'img',img_key:'img_other'}))
    const i18n_elements = {get en_us() { reads++; return inactive },zh_cn:[{tag:'img',img_key:'img_selected'}]}
    expect([...feishuResources('card',{i18n_elements}).keys()]).toEqual(['img_selected'])
    const prose = Array.from({length:size},() => ({tag:'markdown',get content() { reads++; return 'Report' }}))
    const body = {elements:[...prose,{tag:'img',img_key:'img_current'}]}
    expect([...feishuResources('card',{body}).keys()]).toEqual(['img_current'])
    expect(reads).toBe(0)
  }
})

it('projects both image-list spellings without authorizing adjacent callback or inactive media', () => {
  for (const field of ['img_list','imgList']) {
    const group = {tag:'img_combination', [field]:[
      {tag:'img',img_key:'img_a',alt:plain('Example')},{tag:'img',img_key:'img_b'},
      {tag:'button',value:{image_key:'img_hidden'}}
    ]}
    const {event,styled} = read({body:{elements:[{tag:'img',img_key:'img_old'}]},newBody:{elements:[group]}})
    expect(event.resources).toEqual(['img_a','img_b'])
    expect(styled?.filter(part => part.kind === 'image')).toEqual([
      {kind:'image',resourceId:'img_a',name:'Example'},{kind:'image',resourceId:'img_b'}
    ])
    const saved = {...event,resources:['img_a','img_hidden','img_old']}
    expect(feishuResourceType(saved,'img_a')).toBe('image')
    expect(() => feishuResourceType(saved,'img_hidden')).toThrow()
    expect(() => feishuResourceType(saved,'img_old')).toThrow()
  }
})

it('keeps header tags, emoji and a nested link label without inventing a navigation target from a control', () => {
  const {styled} = read({header:{tag:'card_header',property:{title:plain('Title'),textTagList:[
    {tag:'text_tag',property:{color:'red',text:plain('Pending')}}]}},body:{elements:[
    {tag:'markdown',property:{elements:[
      {tag:'emoji',property:{key:'OK'}},plain(' see '),
      {tag:'link',property:{url:{url},elements:[plain('this '),plain('Q&amp;A')]}},plain(' now')
    ]}},
    {tag:'button',text:plain('Next'),behaviors:[{type:'open_url',default_url:url}]},
    {tag:'button',text:plain('Submit'),behaviors:[{type:'callback',default_url:url}]}
  ]}})
  expect(styled).toEqual([{...text('Title'),style:{role:'title'}},text(' '),
    {...text('Pending'),style:{tone:'danger'}},text('\n[OK] see '),{kind:'link',href:url,text:'this Q&A'},
    text(' now\n'),{kind:'link',href:url,text:'Next',style:{role:'action'}},text('\n'),
    {...text('Submit'),style:{role:'action'}}])
})

it('uses an available name instead of a person id and never infers a name from nearby mentions', () => {
  const person = (name?: string) => ({tag:'markdown_v1',property:{elements:[
    plain('Owner '),{tag:'person_v1',property:{userID:'ou_peer',name}}
  ]},fallback:{tag:'fallback_text',property:{content:'Owner Morgan'}}})
  const {styled} = read({elements:[person(),person('Jules'),{tag:'at',property:{userID:'ou_peer'}},
    {tag:'at',property:{userID:'ou_unknown'}}]})
  expect(styled).toEqual([text('Owner Morgan\nOwner '),mention('Jules'),text('\n'),mention('@Taylor'),
    text('\n'),mention('@ou_unknown')])
})

it('reads only the named people in list order from inline labels and matching card attachments', () => {
  const people = {tag:'person_list',property:{persons:[
    {id:'ou_owner'}, {id:'private-missing'}, {user_name:'Lin'}, {content:'Morgan'},
    {id:'ou_owner',name:'Local'}, {id:'@_user_1'}, {id:'ou_owner'}
  ]}}
  const {event,styled} = read({
    json_attachment:{persons:{
      ou_owner:{content:'Ari',person_id:'private-person',avatar_key:'img_avatar'},
      ou_other:{content:'private-other'}
    }},
    newBody:{elements:[{tag:'column_set',property:{columns:[{tag:'column',property:{elements:[
      {tag:'markdown',property:{elements:[plain('Owners '),people,plain('.')]}}
    ]}}]}}]},body:{elements:[{tag:'img',img_key:'img_old'}]}
  })
  const names = ['Ari','Lin','Morgan','Local','@Taylor','Ari']
  expect(styled).toEqual([text('Owners '),...names.flatMap((name,index) => index ? [text(', '),mention(name)] : [mention(name)]),text('.')])
  for (const rich of [true,false]) expect(feishuMessageParts(event,rich)).toEqual([text('Owners '+names.join(', ')+'.')])
  expect(event.resources).toBeUndefined()
})

it('selects a people-only translation by readable names without probing unrelated people or avatars', () => {
  expect(read({i18n_elements:{
    zh_cn:[{tag:'person_list',persons:[{id:'missing'},{name:'&nbsp;'}]}],en_us:[{tag:'person_list',persons:[{name:'Sam'}]}]
  }}).styled).toEqual([mention('Sam')])
  for (const count of [1,500]) {
    let reads = 0
    const persons: Record<string, unknown> = Object.fromEntries(Array.from({length:count},(_,index) =>
      ['other_'+index,{get content() { reads++; return 'Other' }}]))
    persons.owner = {content:'Ari',get avatar_key() { reads++; return 'img_private' }}
    const card = {json_attachment:{persons},i18n_elements:{
      zh_cn:[{tag:'person_list',persons:[{id:'owner'}]}], en_us:[{tag:'img',img_key:'img_other'}]
    }}
    expect([...feishuResources('card',card)]).toEqual([])
    expect(reads).toBe(0)
  }
})

it('keeps native color and exact placeholders on plain runs, preserving mixed Markdown as one source', () => {
  const color = '<font color="red">Urgent</font>'
  const at = '<at id="@_user_1"></at>'
  const {styled,event} = read({elements:[
    {tag:'markdown',content:color+' '+at},
    {tag:'markdown',content:'**'+at+'** '+color+' [link]('+url+')'}
  ]})
  expect(styled).toEqual([{...text('Urgent'),style:{tone:'danger'}},text(' '),mention('@Taylor'),text('\n'),
    {...text('**@Taylor** Urgent [link]('+url+')'),format:'markdown'}])
  expect(feishuMessageParts(event,true)).toContainEqual({...text('Urgent @Taylor'),format:'markdown'})
  expect(feishuMessageParts(event,false)).toContainEqual({kind:'link',href:url,text:'link'})
  const wrapped = read({elements:[{tag:'markdown',content:'<font color="red">**Keep emphasis**</font>'}]})
  expect(wrapped.styled).toEqual([{...text('**Keep emphasis**'),format:'markdown'}])
})
