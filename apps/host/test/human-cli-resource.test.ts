import { downloadContextResource } from '@agentmux/core'
import { existsSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { humanCliFixture } from './helpers/human-cli.js'

const person = { assertCurrent: async () => {} }
const source = { adapterId: 'feishu-cli', accountId: 'feishu:work:cli_app:ou_self', channelId: 'oc_room' }
const bytes = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRwoAAAAASUVORK5CYII='

async function conversation() {
  const f = humanCliFixture()
  const owner = f.open()
  await owner.call('context.source', { source, enabled: true, retention: 'full' }, person)
  const at = Date.now() - 5000
  f.respond({ items: [{
    chat_id: source.channelId, message_id: 'om_fake', create_time: String(at), msg_type: 'image',
    sender: { sender_type: 'user', id_type: 'open_id', id: 'ou_peer', sender_name: 'Alex' },
    body: { content: '{"image_key":"img_fake"}' }
  }], has_more: false })
  const receipt = await owner.call('context.collect', { source }, person)
  expect(receipt.page).toEqual({ received: 1, written: 1 })
  const page = await owner.call('context.history', { source, recent: true, bodies: true }, person)
  const [event] = page.events
  expect(event).toMatchObject({ id: 'om_fake', senderName: 'Alex', parts: [{ kind: 'image', resourceId: 'img_fake' }] })
  expect(f.downloads()).toEqual([])
  return { ...f, owner, input: { source, sequence: event!.sequence, resourceId: 'img_fake' } }
}

it('downloads only the selected retained message resource in a private CLI working directory', async () => {
  const f = await conversation()
  f.respond({ bytes })
  await expect(f.owner.call('context.resource', { ...f.input, resourceId: 'img_other' }, person))
    .rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(f.downloads()).toEqual([])
  expect(await f.owner.call('context.resource', f.input, person)).toEqual({
    ...f.input, mimeType: 'image/png', base64: bytes
  })
  const downloads = f.downloads()
  expect(downloads).toHaveLength(1)
  expect(downloads[0]!.args).toEqual([
    '--as', 'user', '--profile', 'work', '--json', '--message-id', 'om_fake',
    '--file-key', 'img_fake', '--type', 'image', '--output', 'resource.bin'
  ])
  expect(existsSync(downloads[0]!.cwd)).toBe(false)
  expect(fetch).not.toHaveBeenCalled()
})

it.each([
  { reason: 'account changed after download', data: { bytes, change: true }, code: 'FEISHU_CLI_ACCOUNT_MISMATCH' },
  { reason: 'unspecified access failure', data: { exit: 3 }, code: 'FEISHU_CLI_ACCESS_UNCONFIRMED' },
  { reason: 'success without a file', data: {}, code: 'CONTROL_UNAVAILABLE' }
])('withholds attachment content, paths and CLI details on $reason', async ({ data, code }) => {
  const f = await conversation()
  f.respond(data)
  const request = f.owner.call('context.resource', f.input, person)
  await expect(request).rejects.toMatchObject({ code })
  const failure = await request.catch((error: Error) => error)
  expect(String(failure) + JSON.stringify(failure)).not.toMatch(/private-error|resource\.bin|amux-message-|iVBORw0|ou_other/)
  const downloads = f.downloads()
  expect(downloads).toHaveLength(1)
  expect(existsSync(downloads[0]!.cwd)).toBe(false)
  expect(fetch).not.toHaveBeenCalled()
})

it.skipIf(process.platform === 'win32')('bounds the CLI file during writing and removes the incomplete download',async () => {
  const f = await conversation()
  f.respond({oversize:true})
  await expect(f.owner.call('context.resource',f.input,person)).rejects.toMatchObject({code:'FEISHU_CLI_READ_UNCONFIRMED'})
  expect(f.downloads()).toHaveLength(1)
  expect(existsSync(f.downloads()[0]!.cwd)).toBe(false)
})

it('reopens the saved native image without a second CLI download and still checks before accessing the original', async () => {
  const f = await conversation()
  const {sources} = await f.owner.call('context.sources', {source,rich:true}, person)
  expect(sources[0]?.canPreviewImages).toBe(true)
  const preview = {...f.input, purpose:'preview' as const}
  f.respond({ bytes })
  expect(await f.owner.call('context.resource',preview,person)).toMatchObject({purpose:'preview',base64:bytes})
  const reader = f.open()
  f.respond({exit:1})
  expect(await reader.call('context.resource',preview,person)).toMatchObject({purpose:'preview',base64:bytes})
  expect(f.downloads()).toHaveLength(1)
  await expect(reader.call('context.resource',f.input,person)).rejects.toThrow()
  expect(f.downloads()).toHaveLength(2)
})

it('streams a 9 MiB attachment through the CLI reader and Host exactly once, then removes its staged file', async () => {
  const f = await conversation()
  f.respond({ large: true })
  let position = 0
  const size = await downloadContextResource(f.input, request => f.owner.call('context.resource', request, person), async data => {
    expect(data.byteLength).toBeLessThanOrEqual(256 * 1024)
    expect(data.every((value, index) => value === Math.floor((position + index) / 1048576))).toBe(true)
    position += data.byteLength
  })
  expect(position).toBe(9 * 1024 * 1024)
  expect(size).toBe(position)
  const downloads = f.downloads()
  expect(downloads).toHaveLength(1)
  expect(existsSync(downloads[0]!.cwd)).toBe(false)
  expect(fetch).not.toHaveBeenCalled()
})

it('backfills a saved CLI image and reuses the original while offline', async () => {
  const f = await conversation()
  const before = await f.owner.call('context.sources', {source}, person)
  f.respond({ bytes })
  await f.owner.call('context.media-archive',{source,update:{enabled:true,expectedRevision:0,quotaBytes:1048576}},person)
  await vi.waitFor(async()=>expect(await f.owner.call('context.media-archive',{source},person))
    .toMatchObject({state:'idle',count:1}),{timeout:10000})
  f.respond({exit:3})
  expect((await f.owner.call('context.resource',f.input,person)).base64).toBe(bytes)
  expect(f.downloads()).toHaveLength(1)
  expect(existsSync(f.downloads()[0]!.cwd)).toBe(false)
  expect(await f.owner.call('context.sources', {source}, person)).toEqual(before)
},15000)
