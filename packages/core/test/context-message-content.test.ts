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

it('preserves literal captions and exactly the declared Markdown columns across item and history reads', () => {
  const literal = {kind:'text', format:'literal', text:'https://example.org'}
  const parts = [literal, {...table, markdownColumns:[1]}]
  const detail = {...item,event,parts}
  const page = {...result,events:[{...row,parts}]}
  expect(parseUserContextResult('context.item',detail,{...item,rich:'styled'})).toEqual(detail)
  expect(parseUserContextResult('context.history',page,{...request,rich:'styled'})).toEqual(page)
  expect(() => checkParts(parts,savedPost,true)).toThrow()
  expect(() => checkParts([literal],savedPost,true)).not.toThrow()
  expect(() => checkParts([literal],savedPost)).toThrow()
  for (const markdownColumns of [null,[],[1,1],[1,0],[2],[-1],['0'],[0.5]]) {
    expect(() => checkParts([{...table,markdownColumns}],savedPost,'styled')).toThrow()
  }
})

it('keeps projected captions confined to styled directory previews', () => {
  const latest = {...savedPost,sequence:7,truncated:false,projected:true,text:'[OK] Project'}
  const saved = {source,revision:'r',enabled:true,retention:'full',collectedAt:null,issue:null,more:false,range:null,coverage:'unknown'}
  const directory = {sources:[{...saved,latest}],next:null}
  const query = {previews:true,rich:'styled'} as const
  expect(parseUserContextResult('context.sources',directory,query)).toEqual(directory)
  expect(() => parseUserContextResult('context.sources',directory,{previews:true})).toThrow()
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
