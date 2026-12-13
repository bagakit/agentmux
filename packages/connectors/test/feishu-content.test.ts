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
  const parts = feishuMessageParts({...event,kind:'card',resources:[],text:JSON.stringify(card)})!
  expect(parts.filter(p=>p.kind!=='text')).toEqual([{kind:'link',text:'results',href:'https://example.org/1'}])
  expect(JSON.stringify(parts)).not.toMatch(/private|not-saved/)
  expect(parts.at(-1)).toMatchObject({text:expect.stringContaining('Open')})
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
