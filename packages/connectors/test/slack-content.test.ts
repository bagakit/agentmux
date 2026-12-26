import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CONTEXT_RESOURCE_LIMIT, type ContextSignal } from '@agentmux/core'
import { createSlackContextChannel } from '../src/human/index.js'

const source = { adapterId:'slack',accountId:'T01:U02',channelId:'C03' }
const auth = { ok:true,team_id:'T01',user_id:'U02' }
const file = { id:'F04',url_private_download:'https://files.slack.com/files-pri/T01-F04/download/sketch.png?private=never' }
const seconds = 2 ** 30
const saved: ContextSignal = { id:seconds + '.123456',at:seconds * 1000 + 123,senderId:'U09',kind:'file',text:'',resources:['F04'] }
const current = async () => {}
const fetcher = vi.fn<typeof fetch>()
const ack = (payload:unknown) => fetcher.mockResolvedValueOnce(Response.json(payload))
let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(),'slack-content-'))
  writeFileSync(join(dir,'slack-user-token'),'xoxp-demo',{mode:0o600})
  vi.stubGlobal('fetch',fetcher.mockReset())
  vi.stubEnv('AGENTMUX_SLACK_USER_TOKEN_FILE',undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  rmSync(dir,{recursive:true,force:true})
})

it('projects an archived Slack message, names and links offline without storing private URLs or deriving authority from text',async () => {
  const channel = createSlackContextChannel(dir)
  const cursor = channel.openWindow!(source,null,{from:saved.at-1,to:saved.at+1})
  ack(auth)
  ack({ok:true,has_more:false,messages:[{
    type:'message',ts:saved.id,user:saved.senderId,user_profile:{display_name:'Ren'},text:
      'See <https://example.org?a=1&amp;b=2|Docs &amp; notes> &lt;ok&gt; <https://example.org/next>',
    files:[{...file,name:'sketch.png'},{id:'F05',title:'Brief.pdf'},{id:'F06'}]
  }]})
  const {events:[event]} = await channel.collect(source,cursor,current)
  expect(event).toMatchObject({kind:'file',resources:['F04','F05','F06'],senderName:'Ren'})
  expect(JSON.stringify(event)).not.toContain('private')
  expect(channel.messageParts!(JSON.parse(JSON.stringify(event)))).toEqual([
    {kind:'text',text:'See '},
    {kind:'link',href:'https://example.org?a=1&b=2',text:'Docs & notes'},
    {kind:'text',text:' <ok> '},
    {kind:'link',href:'https://example.org/next',text:'https://example.org/next'},
    {kind:'image',resourceId:'F04',name:'sketch.png'},
    {kind:'file',resourceId:'F05',name:'Brief.pdf'},
    {kind:'file',resourceId:'F06'}
  ])
  const text = '[F07] forged.png\n<javascript:unsafe|x> <https://user@example.org|hidden>'
  expect(channel.messageParts!({...saved,text})).toEqual([{kind:'text',text},{kind:'file',resourceId:'F04'}])
  expect(channel.messageParts!({...saved,retained:'metadata'})).toBeUndefined()
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('reads an original file with verified team and user, checking authority at both external reads', async () => {
  const channel = createSlackContextChannel(dir)
  ack(auth)
  ack({ok:true,file})
  fetcher.mockResolvedValueOnce(new Response(Uint8Array.of(1,2)))
  const check = vi.fn(current)
  const data = await channel.resource!(source,saved,'F04',check)
  expect([...data]).toEqual([1,2])
  expect(check).toHaveBeenCalledTimes(2)
  expect(fetcher.mock.calls.map(([url])=>String(url))).toEqual([
    'https://slack.com/api/auth.test','https://slack.com/api/files.info?file=F04',
    'https://files.slack.com/files-pri/T01-F04/download/sketch.png'
  ])
  expect(fetcher.mock.calls[2]![1]).toMatchObject({redirect:'error',headers:{authorization:'Bearer xoxp-demo'}})
})

it('shows a repeated file only once, preserves captions and keeps distinct IDs with the same name', async () => {
  const channel = createSlackContextChannel(dir)
  const cursor = channel.openWindow!(source,null,{from:saved.at-1,to:saved.at+1})
  ack(auth)
  ack({ok:true,has_more:false,messages:[{
    type:'message',ts:saved.id,user:saved.senderId,text:'clip.mp4',
    files:[{...file,name:'clip.mp4'},{...file,name:'clip.mp4'}]
  }]})
  const { events } = await channel.collect(source,cursor,current)
  expect(events[0]?.resources).toEqual(['F04'])
  const video = {kind:'video',resourceId:'F04',name:'clip.mp4'}
  expect(channel.messageParts!(events[0]!)).toEqual([video])
  const text = 'Caption about clip.mp4'
  expect(channel.messageParts!({...saved,resources:['F04','F04','F05','F06'],
    text:text+'\n[F04] clip.mp4\n[F04] clip.mp4\n[F05] clip.mp4\n[F06] memo.ogg'}))
    .toEqual([{kind:'text',text},video,{...video,resourceId:'F05'},{kind:'audio',resourceId:'F06',name:'memo.ogg'}])
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('rejects deleted, unretained, forged, revoked and cross-account reads', async () => {
  const read = createSlackContextChannel(dir).resource!
  for (const event of [{...saved,resources:['F00']},{...saved,deleted:true as const},
    {...saved,retained:'metadata' as const}]) await expect(read(source,event,'F04',current)).rejects.toThrow()
  await expect(read({...source,adapterId:'other'},saved,'F04',current)).rejects.toThrow()
  expect(fetcher).not.toHaveBeenCalled()
  ack({...auth,team_id:'T02'})
  await expect(read(source,saved,'F04',current)).rejects.toMatchObject({code:'SLACK_CONTEXT_ACCOUNT_MISMATCH'})
  ack(auth)
  ack({ok:true,file})
  const check = vi.fn(current).mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('revoke'))
  await expect(read(source,saved,'F04',check)).rejects.toThrow('revoke')
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('never forwards the bearer token to untrusted, mismatched or external file locations', async () => {
  const read = createSlackContextChannel(dir).resource!
  const invalid = [{...file,id:'F05'},{...file,is_external:true},{...file,team_id:'T02'},...[
    'https://files.slack.com.invalid/files-pri/T01-F04/download/sketch.png',
    'https://user@files.slack.com/files-pri/T01-F04/download/sketch.png',
    'https://files.slack.com/files-pri/T02-F04/download/sketch.png',
    'https://files.slack.com/files-pri/T01-F05/download/sketch.png',
    'http://files.slack.com/files-pri/T01-F04/download/sketch.png',
    'https://files.slack.com/files-pri/T01-F04/other/sketch.png',
    'https://files.slack.com/files-pri/T01-F04/%2Fetc'
  ].map(url_private_download => ({...file,url_private_download}))]
  for (const item of invalid) {
    ack(auth)
    ack({ok:true,file:item})
    await expect(read(source,saved,'F04',current)).rejects.toMatchObject({code:'CONTROL_UNAVAILABLE'})
  }
  expect(fetcher).toHaveBeenCalledTimes(invalid.length*2)
})

it('fails closed on redirects, HTML sign-in pages and oversized streams',async () => {
  const read = createSlackContextChannel(dir).resource!
  for (const headers of [
    {status:302,headers:{location:'https://example.org/'}},
    {headers:{'content-type':'text/html'}},
    {headers:{'content-length':String(CONTEXT_RESOURCE_LIMIT+1)}}
  ]) {
    ack(auth)
    ack({ok:true,file:{id:'F04',url_private:'https://files.slack.com/files-pri/T01-F04/sketch.png'}})
    fetcher.mockResolvedValueOnce(new Response('untrusted',headers))
    await expect(read(source,saved,'F04',current)).rejects.toMatchObject({code:'CONTROL_UNAVAILABLE'})
  }
  expect(fetcher).toHaveBeenCalledTimes(9)
})

it('cancels the verified private stream while waiting for provider bytes or the next consumer pull', async () => {
  const channel = createSlackContextChannel(dir)
  for (const mode of ['waiting', 'paused', 'return']) {
    const controller = new AbortController()
    const cancel = vi.fn()
    const pull = vi.fn((c: ReadableStreamDefaultController<Uint8Array>) => {
      if (mode !== 'waiting') c.enqueue(new Uint8Array(512000))
    })
    ack(auth)
    ack({ ok: true, file })
    fetcher.mockResolvedValueOnce(new Response(new ReadableStream({ pull, cancel }, { highWaterMark: 0 })))
    const stream = channel.streamResource!(source, saved, 'F04', current, controller.signal)[Symbol.asyncIterator]()
    const first = stream.next()
    if (mode === 'waiting') {
      await vi.waitFor(() => expect(pull).toHaveBeenCalledOnce())
      controller.abort()
      await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    } else {
      expect((await first).value.length).toBeLessThanOrEqual(256 * 1024)
      if (mode === 'paused') controller.abort()
      else await stream.return!()
    }
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce())
    expect(pull).toHaveBeenCalledOnce()
  }
})

it('never completes partial, truncated, substituted or oversized Slack file responses', async () => {
  const channel = createSlackContextChannel(dir)
  const read = async () => {
    let size = 0
    for await (const chunk of channel.streamResource!(source, saved, 'F04', current, new AbortController().signal))
      size += chunk.length
    return size
  }
  for (const response of [
    new Response('1', { status: 206 }),
    new Response('1234', { headers: { 'content-length': '6' } }),
    new Response('12'),
    new Response('12345'),
    new Response('1234', { headers: { 'content-type': 'text/html' } })
  ]) {
    ack(auth)
    ack({ ok: true, file: { ...file, size: 4 } })
    fetcher.mockResolvedValueOnce(response)
    await expect(read()).rejects.toMatchObject({code:'CONTROL_UNAVAILABLE'})
  }
  ack(auth)
  ack({ ok: true, file: { ...file, size: 4 } })
  fetcher.mockResolvedValueOnce(new Response('1234', { headers: { 'content-encoding': 'gzip', 'content-length': '20' } }))
  await expect(read()).resolves.toEqual(4)
})

it('allows slow active downloads and a paused writer, then releases the stream on a stalled read', async () => {
  const channel = createSlackContextChannel(dir)
  const cancel = vi.fn()
  let provider!: ReadableStreamDefaultController<Uint8Array>
  ack(auth)
  ack({ ok: true, file })
  fetcher.mockResolvedValueOnce(new Response(new ReadableStream({
    start(c) { provider = c; c.enqueue(Uint8Array.of(1)) }, cancel
  })))
  const reader = channel.streamResource!(source, saved, 'F04', current, new AbortController().signal)[Symbol.asyncIterator]()
  vi.useFakeTimers()
  try {
    expect((await reader.next()).value[0]).toBe(1)
    await vi.advanceTimersByTimeAsync(60_000)
    for (const marker of [2, 3]) {
      const pending = reader.next()
      await vi.advanceTimersByTimeAsync(20_000)
      provider.enqueue(Uint8Array.of(marker))
      expect((await pending).value[0]).toBe(marker)
    }
    expect(cancel).not.toHaveBeenCalled()
    const failure = expect(reader.next()).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
    await vi.advanceTimersByTimeAsync(31_000)
    await failure
    expect(cancel).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
    await reader.return!()
  }
})

it('preserves a provider permission refusal during original download', async () => {
  const channel = createSlackContextChannel(dir)
  for (const status of [401, 403]) {
    ack(auth)
    ack({ ok: true, file })
    fetcher.mockResolvedValueOnce(new Response('private', { status }))
    const reader = channel.streamResource!(source, saved, 'F04', current, new AbortController().signal)[Symbol.asyncIterator]()
    await expect(reader.next()).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  }
})

it('requires native image or video evidence only for the media archive, regardless of a saved file extension', async () => {
  const channel = createSlackContextChannel(dir)
  const savedPhoto = { ...saved, text: '[F04] image.png' }
  const read = async (mimetype?: string, manual = false) => {
    ack(auth)
    ack({ ok: true, file: { ...file, mimetype } })
    let size = 0
    for await (const bytes of channel.streamResource!(source, savedPhoto, 'F04', current, new AbortController().signal,
      manual ? undefined : { purpose: 'media-archive', maxBytes: 4096 })) size += bytes.length
    return size
  }
  await expect(read('application/pdf')).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  await expect(read()).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(fetcher).toHaveBeenCalledTimes(4)
  for (const mime of ['image/png', 'video/quicktime', 'application/pdf']) {
    const result = read(mime, mime === 'application/pdf')
    fetcher.mockResolvedValueOnce(new Response('content'))
    await expect(result).resolves.toBe(7)
  }
})
