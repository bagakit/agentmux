import { it, expect } from 'vitest'
import { parseUserContextParams, parseUserContextResult, requiresLocalContextUser } from '../src/context/amux.js'

import { checkParts, legacyContextParts, type ContextMessagePart } from '../src/context/message-content.js'

const source = { adapterId:'local', accountId:'owner', channelId:'channel' }
const request = { source, recent:true, bodies:true } as const
const image = { kind:'image', resourceId:'img_1' }
const event = { id:'id', kind:'post', at:12, senderId:'person', senderName:'J', text:'x'.repeat(300), resources:['img_1'] }
const item = { source, sequence:7 }
const row = { ...event, sequence:7, truncated:false, parts:[image] }
const result = { source, events:[row], next:null }

it('accepts change ranges only for negotiated, sent-order history checkpoints', () => {
  const checkpoint = 'a'.repeat(64)
  const input = {...request, order:'sent', checkpoint} as const
  const page = {...result, checkpoint:'b'.repeat(64), changed:{from:0,to:10}}
  expect(parseUserContextParams('context.history',input)).toEqual(input)
  for (const changed of [page.changed,null,undefined]) {
    const reply = changed === undefined ? {...result,checkpoint} : {...page,changed}
    expect(parseUserContextResult('context.history', reply,input)).toEqual(reply)
  }
  for (const args of [{...input,checkpoint:''},{...input,checkpoint:false},{...input,topicId:'a'},
    {...input,range:{from:1,to:5}},{...input,order:undefined}])
    expect(()=>parseUserContextParams('context.history',args)).toThrow()
  for (const args of [request,{...input,checkpoint:true} as const])
    expect(()=>parseUserContextResult('context.history',page,args)).toThrow()
  for (const reply of [{...result,changed:null},{...page,checkpoint:'invalid'},
    {...page,changed:{from:7,to:6}},{...page,changed:{from:0,to:5,rows:[]}}])
    expect(()=>parseUserContextResult('context.history',reply,input)).toThrow()
})

it('validates negotiated newer cursors and rejects replay or a direction change in located history', () => {
  const input = {...request, order:'sent', rich:true, anchor:7,newer:true} as const
  const cursor = {sequence:7,at:12}
  const continued = {...input,newer:cursor}
  const page = {...result,newer:cursor}
  expect(parseUserContextParams('context.history',input)).toEqual(input)
  expect(parseUserContextResult('context.history',page,input)).toEqual(page)
  expect(parseUserContextParams('context.history',continued)).toEqual(continued)
  const valid = {...page,newer:{sequence:1,at:14},events:[{...row,id:'newest',sequence:1,at:14},{...row,id:'tie',sequence:8}]}
  expect(parseUserContextResult('context.history',valid,continued)).toEqual(valid)
  expect(parseUserContextResult('context.history',{...result,events:[],newer:null},continued).events).toEqual([])
  for (const newer of [false,{}, {...cursor,at:-1},{...cursor,sequence:0},{...cursor,unknown:true}])
    expect(()=>parseUserContextParams('context.history',{...input,newer})).toThrow()
  expect(()=>parseUserContextParams('context.history',{...request,order:'sent',newer:true})).toThrow()
  expect(()=>parseUserContextResult('context.history',page,{...request,rich:true})).toThrow()
  for (const reply of [page,result,{...valid,next:8},{...valid,newer:cursor},{...valid,newer:{...valid.newer,at:15}},
    {...valid,events:[valid.events[0],{...row,sequence:6}]},{...valid,events:[{...row,at:14}]}])
    expect(()=>parseUserContextResult('context.history',reply,continued)).toThrow()
})

it.each(['styled','detailed'] as const)('returns only the current message and its declared references in a %s local read', rich => {
  const input = {...request, order:'sent', rich, referencesOf:7} as const
  const current = {...row, parentId:'parent', threadId:'root'}
  const parent = {...row, id:'parent', sequence:6}
  const root = {...row, id:'root', sequence:2}
  const page = {...result, events:[current,parent,root]}
  expect(parseUserContextParams('context.history',input)).toEqual(input)
  expect(parseUserContextResult('context.history',page,input)).toEqual(page)
  expect(parseUserContextResult('context.history',{...page,events:[current]},input).events).toEqual([current])
  for (const change of [{referencesOf:0},{topicId:'root'},{anchor:7},{limit:1},{range:{from:1,to:15}},
    {after:7,beforeAt:12},{rich:true},{order:undefined}]) {
    expect(() => parseUserContextParams('context.history',{...input,...change})).toThrow()
  }
  const removed = {id:row.id,kind:'other',senderId:row.senderId,at:row.at,text:'',sequence:7,truncated:false,deleted:true,parentId:'parent'}
  for (const events of [[parent],[current,{...parent,id:'other'}],[current,parent,{...root,id:'parent'}],
    [current,{...root,threadId:'conflict'}],[removed,parent]]) {
    expect(() => parseUserContextResult('context.history',{...page,events},input)).toThrow()
  }
  expect(() => parseUserContextResult('context.history',{...page,next:2},input)).toThrow()
})

it('limits mention profiles to visible, negotiated original text with a matching recipient', () => {
  const input = {...request, rich:'structured',presentation:'identified'} as const
  expect(parseUserContextParams('context.history',input)).toEqual(input)
  const style = {role:'mention',mentionId:'peer'}
  const hit = {kind:'text',text:'@Kai',style}
  const original = {...row,mentions:['peer','hidden'],parts:[hit]}
  const page = {...result,events:[original],people:[{senderId:'peer',name:'Kai',observedAt:12}]}
  expect(parseUserContextResult('context.history',page,input)).toEqual(page)
  for (const presentation of ['expanded',true,undefined] as const)
    expect(() => parseUserContextResult('context.history',{...result,events:[original]},
      {...request,rich:'structured',...(presentation && {presentation})})).toThrow()
  expect(() => parseUserContextResult('context.history',{...page,people:[{senderId:'hidden',observedAt:12}]},input)).toThrow()
  for (const part of [{...hit,format:'code'}, {...hit,kind:'link',href:'https://example.org'},
    {...hit,style:{...style,marks:['code']}}, {...hit,style:{...style,role:'note'}},
    {...hit,style:{...style,mentionId:'stranger'}}])
    expect(() => parseUserContextResult('context.history',{...result,events:[{...original,parts:[part]}]},input)).toThrow()
  const full = {...item,event:{...event,mentions:['peer']},parts:[hit]}
  expect(() => parseUserContextResult('context.item',full,{...item,rich:'structured',presentation:'expanded'})).toThrow()
  expect(parseUserContextResult('context.item',full,{...item,rich:'structured',presentation:'identified'})).toEqual(full)
  expect(() => parseUserContextResult('context.item',{...full,event},{...item,rich:'structured',presentation:'identified'})).toThrow()
})

it('bounds additional cached profiles per identified page and excludes system and withheld rows', () => {
  const input = {...request, rich:'structured',presentation:'identified'} as const
  const mentions = Array.from({length:51},(_,i) => 'peer'+i)
  const parts = mentions.map(mentionId => ({kind:'text',text:'@Kai',style:{role:'mention',mentionId}}))
  const page = {...result,events:[{...row,mentions,parts}]}
  const people = mentions.map(senderId => ({senderId,observedAt:3}))
  const bounded = {...page,people:people.slice(0,50)}
  expect(parseUserContextResult('context.history',bounded,input)).toEqual(bounded)
  expect(() => parseUserContextResult('context.history',{...page,people},input)).toThrow()
  const gone = {id:'retired',senderId:'peer',kind:'text',at:12,sequence:8,truncated:false,text:'',deleted:true}
  const retired = {...result,events:[gone],people:[{senderId:'peer',observedAt:12,name:'Known'}]}
  expect(parseUserContextResult('context.history',retired,input)).toEqual(retired)
  expect(() => parseUserContextResult('context.history',retired,{...input,presentation:'expanded'})).toThrow()
  for (const patch of [{senderId:'system'}, {retained:'metadata'}, {kind:'document'}]) {
    const event = {...gone,...patch}
    expect(() => parseUserContextResult('context.history',{...retired,events:[event],
      people:[{senderId:event.senderId,observedAt:12}]},input)).toThrow()
  }
})

it('binds optional directory details to the detailed history of the same authors', () => {
  const author = {senderId:event.senderId, observedAt:12, alternateName:'Jay', jobTitle:'Designer'}
  const page = {...result, people:[author]}
  const input = {...request, rich:'detailed'} as const
  expect(parseUserContextResult('context.history',page,input)).toEqual(page)
  for (const rich of [true,'styled'] as const) {
    const person = { senderId:event.senderId, observedAt:12, name:'J' }
    const original = {...result,people:[person]}
    expect(parseUserContextResult('context.history',original,{...request,rich})).toEqual(original)
    expect(() => parseUserContextResult('context.history',page,{...request,rich})).toThrow()
    for (const extra of [{alternateName:'Jay'}, {jobTitle:'Designer'}]) {
      expect(() => parseUserContextResult('context.history',{...result,people:[{...person,...extra}]},{...request,rich})).toThrow()
    }
  }
  for (const change of [{senderId:'another'},{alternateName:' '},{jobTitle:'x'.repeat(257)},{jobTitle:'line\nbreak'},{email:'private'}]) {
    expect(() => parseUserContextResult('context.history',{...page,people:[{...author,...change}]},input)).toThrow()
  }
})

it('limits personal bodies to requested recent versions and binds media to the saved resource list', () => {
  expect(parseUserContextParams('context.history',request)).toEqual(request)
  expect(() => parseUserContextParams('context.history',{source,bodies:true})).toThrow()
  expect(parseUserContextResult('context.history',result,request)).toEqual(result)
  expect(() => parseUserContextResult('context.history',result,{source,recent:true})).toThrow()
  for (const patch of [{truncated:true}, {resources:[]}, {senderName:'\0'}, { parts:[{kind:'link',text:'open',href:'file:///tmp/private'}] }])
    expect(() => parseUserContextResult('context.history',{...result,events:[{...row,...patch}]},request)).toThrow()
  const detail = { ...item,event,parts:[image] }
  expect(parseUserContextResult('context.item',detail,item)).toEqual(detail)
  expect(() => parseUserContextResult('context.item',{ ...detail,event:{...event,resources:[]} },item)).toThrow()
})

it('only accepts a bounded binary response to the original local user request', () => {
  const params = { ...item, resourceId:image.resourceId }
  const file = { ...params, base64:'YQ==', mimeType:'application/octet-stream' }
  expect(requiresLocalContextUser('context.resource')).toBe(true)
  expect(parseUserContextParams('context.resource',params)).toEqual(params)
  expect(() => parseUserContextParams('context.resource',{...params,path:'./out'})).toThrow()
  expect(parseUserContextResult('context.resource',file,params)).toEqual(file)
  for (const patch of [{sequence:6},{source:{...source,channelId:'wrong'}},{resourceId:'wrong'},{base64:'no'},{mimeType:'image/svg+xml'}])
    expect(() => parseUserContextResult('context.resource',{...file,...patch},params)).toThrow()
})

const savedPost = { id:'row', at:7, senderId:'sender', kind:'post' as const, text:'original' }
const table = { kind:'table' as const, header:['A','B'], rows:[['a\tb',''],['1','2']] }
it('only admits bounded, nested read-only sections on detailed headings', () => {
  const heading = (size:number) => ({kind:'text',text:'Details',style:{role:'title'},disclosure:{size,expanded:false}})
  const text = {kind:'text',text:'Inside'}
  const parts = [heading(3),heading(1),text,text]
  expect(() => checkParts(parts,savedPost,'detailed')).not.toThrow()
  expect(() => checkParts(parts,savedPost,'styled')).toThrow()
  expect(() => checkParts(parts,savedPost,true)).toThrow()
  for (const malformed of [[heading(0)],[heading(2),text],[heading(2),heading(2),text,text],
    [{...heading(1),format:'code'},text],[{...heading(1),style:{role:'action'}},text],
    [{...heading(1),disclosure:{size:1,expanded:'true'}},text]]) {
    expect(() => checkParts(malformed,savedPost,'detailed')).toThrow()
  }
})

it('counts every text and link in a detailed title before the nested body and preserves each original part', () => {
  const title = {role:'title'} as const
  const markdown = {kind:'text',text:'**Summary**',format:'markdown',style:title} as const
  const link = {kind:'link',text:'Report',href:'https://example.org/',style:title} as const
  const text = {kind:'text',text:' today'} as const
  const parts: ContextMessagePart[] = [
    {...markdown,disclosure:{titleSize:3,size:3,expanded:true}},link,text,
    {...link,disclosure:{titleSize:2,size:1,expanded:false}},markdown,text,
    {...link,disclosure:{size:1,expanded:true}},text
  ]
  const detail = {...item,event,parts}
  const page = {...result,events:[{...row,parts}]}
  const input = parseUserContextParams('context.item',{...item,rich:'detailed'})
  expect(input).toEqual({...item,rich:'detailed'})
  expect(parseUserContextResult('context.item',detail,input)).toEqual(detail)
  expect(parseUserContextResult('context.history',page,{...request,rich:'detailed'})).toEqual(page)
  for (const rich of [true,'styled'] as const) {
    expect(() => parseUserContextResult('context.item',detail,{...item,rich})).toThrow()
    expect(() => parseUserContextResult('context.history',page,{...request,rich})).toThrow()
    expect(() => checkParts(parts.slice(-2),savedPost,rich)).toThrow()
  }
  const plainLink = {kind:'link',text:link.text,href:link.href}
  const plainText = {kind:'text',text:markdown.text}
  expect(legacyContextParts(parts)).toEqual([plainText,plainLink,text,plainLink,plainText,text,plainLink,text])
  expect(parts[3]).toHaveProperty('disclosure.titleSize',2)
})

it('rejects an invalid title span, a second disclosure in a title and a body crossing its enclosing section', () => {
  const link = {kind:'link',text:'Report',href:'https://example.org/',style:{role:'title'}}
  const heading = (titleSize:unknown, size:unknown = 1) => ({...link,disclosure:{titleSize,size,expanded:true}})
  const text = {kind:'text',text:'Details'}
  for (const titleSize of [undefined,null,0,1,-1,1.5,'2',Number.MAX_SAFE_INTEGER+1]) {
    expect(() => checkParts([heading(titleSize),text,text],savedPost,'detailed')).toThrow()
  }
  for (const size of [undefined,null,0,-1,1.5,'1',Number.MAX_SAFE_INTEGER+1]) {
    const first = {...link,disclosure:{titleSize:2,size,expanded:true}}
    expect(() => checkParts([first,text,text],savedPost,'detailed')).toThrow()
  }
  for (const parts of [[heading(2),text], [heading(3),text,text], [heading(2),image,text],
    [heading(2),table,text], [heading(2,3),heading(2),text,text,text],
    [heading(2,2),text,heading(2),text,text], [{...heading(2),text:' '},text,text],
    [{...heading(2),style:{role:'action'}},text,text], [heading(2),{...link,href:'file:///invalid'},text]]) {
    expect(() => checkParts(parts,{...savedPost,resources:event.resources},'detailed')).toThrow()
  }
})

it.each(['styled','detailed'] as const)('preserves literal captions and exactly the declared Markdown columns across %s item and history reads', rich => {
  const literal = {kind:'text', format:'literal', text:'https://example.org'}
  const parts = [literal, {...table, markdownColumns:[1]}]
  const detail = {...item,event,parts}
  const page = {...result,events:[{...row,parts}]}
  expect(parseUserContextResult('context.item',detail,{...item,rich})).toEqual(detail)
  expect(parseUserContextResult('context.history',page,{...request,rich})).toEqual(page)
  expect(() => checkParts(parts,savedPost,true)).toThrow()
  expect(() => checkParts([literal],savedPost,true)).not.toThrow()
  expect(() => checkParts([literal],savedPost)).toThrow()
  for (const markdownColumns of [null,[],[1,1],[1,0],[2],[-1],['0'],[0.5]]) {
    expect(() => checkParts([{...table,markdownColumns}],savedPost,rich)).toThrow()
  }
})

it.each(['styled','detailed'] as const)('accepts projected captions on %s directory previews', rich => {
  const latest = {...savedPost,sequence:7,truncated:false,projected:true,text:'[OK] Project'}
  const saved = {source,revision:'r',enabled:true,retention:'full',collectedAt:null,issue:null,more:false,range:null,coverage:'unknown'}
  const directory = {sources:[{...saved,latest}],next:null}
  const query = {previews:true,rich} as const
  expect(parseUserContextResult('context.sources',directory,query)).toEqual(directory)
  expect(() => parseUserContextResult('context.sources',directory,{previews:true})).toThrow()
  expect(() => parseUserContextResult('context.sources',directory,{previews:true,rich:true})).toThrow()
  for (const patch of [{projected:false},{text:''},{deleted:true},{retained:'metadata'},{kind:'document'}]) {
    expect(() => parseUserContextResult('context.sources',{...directory,sources:[{...saved,latest:{...latest,...patch}}]},query)).toThrow()
  }
  expect(() => parseUserContextResult('context.history',{...result,events:[latest]},request)).toThrow()
})

it('projects literal data to clients that did not request formatting, preserving the original version', () => {
  const parts: ContextMessagePart[] = [
    {kind:'text',format:'markdown',text:'**Review**'},
    table, {kind:'text',format:'code',text:'1 < 2'}, {kind:'link',text:'Open',href:'https://example.org'}
  ]
  checkParts(parts, savedPost)
  const plain = legacyContextParts(parts)
  checkParts(plain, savedPost)
  expect(plain).toEqual([
    {kind:'text',text:'**Review**'}, {kind:'text',text:'A\tB\na\tb\t\n1\t2'},
    {kind:'text',text:'1 < 2'}, {kind:'link',text:'Open',href:'https://example.org'}
  ])
  expect(parts[0]).toHaveProperty('format','markdown')
  expect(parts[1]).toEqual(table)
})

it('rejects malformed or actionable formatting and only permits readable current versions', () => {
  for (const part of [
    {kind:'text',format:'html',text:'<img>'}, {kind:'text',format:'code',text:'code',action:'run'},
    {...table,rows:[['narrow']]}, {...table,rows:[['ok',{}]]}, {...table,header:[],rows:[]},
    {...table,rows:Array(1025).fill(['',''])}, {...table,rows:[['x'.repeat(65537),'b']]},
    {...table,hidden:true}, {...table,header:[1,2]}
  ]) expect(() => checkParts([part], savedPost)).toThrow()
  expect(() => checkParts([table], {...savedPost, deleted:true})).toThrow()
  expect(() => checkParts([table], {...savedPost, retained:'metadata'})).toThrow()
})

it('requires explicit styled output for connector-selected text and link roles', () => {
  const parts: ContextMessagePart[] = [{kind:'text', text:'Status', style:{role:'mention', tone:'success'}},
    {kind:'link', text:'Read', href:'https://example.org/', style:{role:'action', marks:['bold']}}]
  const page = {...result, events:[{...row, parts}]}
  const detail = {...item,event,parts}
  expect(legacyContextParts(parts)).toEqual([
    {kind:'text',text:'Status'}, {kind:'link',text:'Read',href:'https://example.org/'}
  ])
  const styled = { ...request, rich:'styled' } as const
  expect(parseUserContextParams('context.history',styled)).toEqual(styled)
  expect(parseUserContextResult('context.history',page,styled)).toEqual(page)
  expect(parseUserContextResult('context.item',detail,{...item,rich:'styled'})).toEqual(detail)
  expect(() => parseUserContextResult('context.history',page,{...request,rich:true})).toThrow()
  expect(() => parseUserContextResult('context.item',detail,item)).toThrow()
  for (const style of [{}, {tone:'red'}, {role:'submit'}, {marks:['bold','bold']}, {marks:['script']},
    {css:'color:red'}, {role:'action', callback:'anything'}])
    expect(() => checkParts([{kind:'text',text:'Review',style}], savedPost, 'styled')).toThrow()
  expect(() => parseUserContextParams('context.history',{source,rich:'styled',recent:true})).toThrow()
  expect(() => parseUserContextParams('context.item',{...item,rich:'html'})).toThrow()
})
