import { it, expect } from 'vitest'
import { parseUserContextParams, parseUserContextResult, requiresLocalContextUser } from '../src/context/amux.js'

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
