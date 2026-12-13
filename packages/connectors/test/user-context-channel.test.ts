import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createFeishuContextChannel, createUserContextChannels } from '../src/human/index.js'

const syncSecond = 20_000 * 86_400
const agentModules = vi.hoisted(() => vi.fn())
vi.mock('../src/agent/feishu.js', async importOriginal => {
  agentModules('bot')
  return importOriginal()
})
vi.mock('../src/adapters/slack/client.js', async importOriginal => {
  agentModules('slack-bot')
  return importOriginal()
})
vi.mock('../src/connection-secrets.js', async importOriginal => {
  agentModules('secrets')
  return importOriginal()
})

const source = { adapterId: 'feishu', accountId: 'ou_self', channelId: 'oc_original' }
const approved = { operationId: 'action-1', text: '按原文发送 "test"\n第二行' }
const sender = { id: 'ou_self', id_type: 'open_id', sender_type: 'user' }
const receipt = { sender, chat_id: source.channelId, message_id: 'om_receipt' }
const identity = { open_id: 'ou_self' }
const message = (msg_type = 'text', content: unknown = { text: 'external' }, index = 0) => ({
  chat_id: source.channelId, sender, msg_type, create_time: String(Date.now() - 2000 + index),
  message_id: 'om_' + index, body: { content: JSON.stringify(content) }
})
const ok = (data: unknown) => Response.json({ code: 0, data })
const transport = vi.fn<typeof fetch>()
let directory: string, file: string
const channel = createUserContextChannels().find(item => item.adapterId === source.adapterId)!
const current = async () => {}
const collect = (cursor: string | null = null) => channel.collect(source, cursor, current)

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'context-channel-'))
  file = join(directory, 'user')
  writeFileSync(file, 'first-demo\n', { mode: 0o600 })
  vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', file)
  vi.stubGlobal('fetch', transport.mockReset())
  vi.spyOn(Date, 'now').mockReturnValue(syncSecond * 1000)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  rmSync(directory, { recursive: true })
})

it('verifies only the current user account and never substitutes a Bot or an old credential', async () => {
  expect(transport).not.toHaveBeenCalled()
  transport.mockResolvedValueOnce(ok({ ...identity, name: 'private' })).mockResolvedValueOnce(ok({ open_id: 'ou_next' }))
  await expect(channel.account()).resolves.toBe('ou_self')
  writeFileSync(file, 'rotated-token')
  await expect(channel.account()).resolves.toBe('ou_next')
  expect(transport).toHaveBeenCalledTimes(2)
  for (const [i, token] of ['first-demo', 'rotated-token'].entries()) {
    expect(transport).toHaveBeenNthCalledWith(i + 1, 'https://open.feishu.cn/open-apis/authen/v1/user_info',
      expect.objectContaining({ method: 'GET', redirect: 'error', headers: expect.objectContaining({ authorization: 'Bearer ' + token }) }))
  }
  expect(agentModules).not.toHaveBeenCalled()
  transport.mockResolvedValueOnce(ok({ open_id: 'cli_application' }))
  await expect(channel.account()).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_ACCOUNT_UNCONFIRMED' })
  transport.mockResolvedValueOnce(Response.json({ code: 1, msg: 'rotated-token' }))
  await expect(channel.account()).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_READ_UNCONFIRMED', message: expect.not.stringContaining('rotated-token') })
  chmodSync(file, 0o644)
  await expect(channel.account()).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_CREDENTIAL_UNAVAILABLE' })
  expect(transport).toHaveBeenCalledTimes(4)
})

it('reads one native page with the same user token and retains exact references without attachment requests', async () => {
  const post = { content: [[{ tag: 'img', image_key: 'img_inline' }]] }
  const items = [
    { ...message(), parent_id: 'om_parent', thread_id: 'omt_thread', root_id: 'om_root', mentions: [{ id: 'ou_target' }] },
    message('post', post, 1), message('image', { image_key: 'img_image' }, 2),
    message('file', { file_key: 'file_shared' }, 3), message('audio', { file_key: 'audio_key' }, 4),
    message('media', { file_key: 'video', image_key: 'cover' }, 5), message('interactive', { title: 'Card' }, 6),
    message('new_kind', { native: true }, 7), { ...message('text', { text: 'removed' }, 8), deleted: true }
  ]
  transport.mockImplementationOnce(async () => {
    writeFileSync(file, 'rotated-token')
    return ok(identity)
  }).mockResolvedValueOnce(ok({ items, has_more: false }))
  const page = await collect()
  expect(page.more).toBe(false)
  expect(page.events.map(event => event.kind)).toEqual(['text', 'post', 'image', 'file', 'audio', 'video', 'card', 'other', 'other'])
  expect(page.events[0]).toEqual({ id: 'om_0', senderId: 'ou_self', kind: 'text', at: Date.now() - 2000, text: 'external', parentId: 'om_parent', threadId: 'omt_thread', mentions: ['ou_target'] })
  expect(page.events[1]?.text).toBe(JSON.stringify(post))
  expect(page.events.slice(1,6).map(event => event.resources)).toEqual([['img_inline'], ['img_image'], ['file_shared'], ['audio_key'], ['video','cover']])
  expect(page.events.at(-1)?.text).toBe('')
  expect(transport).toHaveBeenCalledTimes(2)
  expect(transport.mock.calls[0]?.[0]).toBe('https://open.feishu.cn/open-apis/authen/v1/user_info')
  for (const [, init] of transport.mock.calls) expect(init).toMatchObject({ method: 'GET', redirect: 'error', headers: { authorization: 'Bearer first-demo' } })
  expect(JSON.stringify(page)).not.toContain('first-demo')
  expect(agentModules).not.toHaveBeenCalled()
})

it('groups Feishu root-only replies without fabricating their direct parent', async () => {
  const items = [{ ...message(), root_id: 'om_root', thread_id: '' }]
  transport.mockResolvedValueOnce(ok(identity)).mockResolvedValueOnce(ok({ items, has_more: false }))
  const { events } = await collect()
  expect(events[0]?.threadId).toBe('om_root')
  expect(events[0]?.parentId).toBeUndefined()
})

it('bounds work to one 50-row page, preserves the window across restart and only advances at exhaustion', async () => {
  const items = Array.from({ length: 50 }, (_, i) => message('text', { text: 'a'.repeat(2048) }, i))
  for (const page of [{ items, has_more: true, page_token: 'next=+&' }, { items: [], has_more: false }, { items: [], has_more: false }])
    transport.mockResolvedValueOnce(ok(identity)).mockResolvedValueOnce(ok(page))
  const first = await collect()
  expect(first.events).toHaveLength(50)
  expect(first.more).toBe(true)
  expect(transport).toHaveBeenCalledTimes(2)
  const query = (n: number) => Object.fromEntries(new URL(String(transport.mock.calls[n]?.[0])).searchParams)
  expect(query(1)).toMatchObject({ container_id_type: 'chat', container_id: 'oc_original', page_size: '50', sort_type: 'ByCreateTimeAsc', start_time: String(syncSecond - 7 * 86_400), end_time: String(syncSecond) })
  vi.mocked(Date.now).mockReturnValue(Date.now() + 60000)
  const second = await createFeishuContextChannel().collect(source, first.cursor, current)
  expect(query(3)).toEqual({ ...query(1), page_token: 'next=+&' })
  expect(second.more).toBe(false)
  await collect(second.cursor)
  expect(query(5)).toEqual({ ...query(1), start_time: String(syncSecond - 1), end_time: String(syncSecond + 60) })
  await expect(channel.collect({ ...source, channelId: 'oc_another' }, first.cursor, current)).rejects.toThrow()
  await expect(channel.collect({ ...source, accountId: 'ou_another' }, first.cursor, current)).rejects.toThrow()
  expect(transport).toHaveBeenCalledTimes(6)
})

it('resumes an existing one-day page without expanding it to the new initial window', async () => {
  const start = syncSecond - 86_400
  const cursor = JSON.stringify({ accountId: source.accountId, channelId: source.channelId, start, end: syncSecond, page: 'prior' })
  vi.mocked(Date.now).mockReturnValue((syncSecond + 600) * 1000)
  transport.mockResolvedValueOnce(ok(identity)).mockResolvedValueOnce(ok({ items: [], has_more: false }))
  await collect(cursor)
  const query = new URL(String(transport.mock.calls[1]?.[0])).searchParams
  expect(Object.fromEntries(query)).toMatchObject({ start_time: String(start), end_time: String(syncSecond), page_token: 'prior' })
})

it('rejects a repeating page token and does not consume the next page in the background', async () => {
  for (let i = 0; i < 2; i++)
    transport.mockResolvedValueOnce(ok(identity)).mockResolvedValueOnce(ok({ items: [message()], has_more: true, page_token: 'repeat' }))
  const first = await collect()
  await expect(collect(first.cursor)).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_PAGE_INVALID' })
  expect(transport).toHaveBeenCalledTimes(4)
})

it('cancels an oversized input stream before buffering the rest, keeping other sources readable', async () => {
  const cancel = vi.fn()
  let remaining = 16
  const stream = new ReadableStream({
    pull(controller) {
      if (remaining-- > 0) controller.enqueue(new Uint8Array(1024 * 1024))
      else controller.close()
    }, cancel
  })
  transport.mockResolvedValueOnce(ok(identity)).mockResolvedValueOnce(new Response(stream))
    .mockResolvedValueOnce(ok(identity)).mockResolvedValueOnce(ok({ items: [], has_more: false }))
  await expect(collect()).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_READ_UNCONFIRMED' })
  expect(cancel).toHaveBeenCalledOnce()
  await expect(channel.collect({ ...source, channelId: 'oc_other' }, null, current)).resolves.toMatchObject({ events: [], more: false })
})

it.each([
  { items: [{ ...message(), chat_id: 'oc_other' }], has_more: false },
  { items: [message()], has_more: true },
  { items: Array(51).fill(message()), has_more: false },
  { items: [{ ...message(), create_time: 'unknown' }], has_more: false },
  { items: [] }
])('rejects an unconfirmed page without a continuation (%#)', async page => {
  transport.mockResolvedValueOnce(ok(identity)).mockResolvedValueOnce(ok(page))
  await expect(collect()).rejects.toThrow()
})

it('does not use a Bot or another account when a credential is absent, shared, rejected or belongs to a different user', async () => {
  chmodSync(file, 0o644)
  await expect(collect()).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_CREDENTIAL_UNAVAILABLE' })
  vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', '')
  await expect(collect()).rejects.toThrow()
  expect(transport).not.toHaveBeenCalled()
  vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', file)
  chmodSync(file, 0o600)
  transport.mockResolvedValueOnce(Response.json({ code: 999, msg: 'first-demo', data: identity }))
    .mockResolvedValueOnce(ok({ open_id: 'ou_other' })).mockResolvedValueOnce(ok({ open_id: 'ou_other' }))
  await expect(collect()).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_READ_UNCONFIRMED', message: expect.not.stringContaining('first-demo') })
  await expect(collect()).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_ACCOUNT_MISMATCH' })
  await expect(channel.send!(source, approved, async () => {})).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_ACCOUNT_MISMATCH' })
  expect(transport.mock.calls.map(([, init]) => init?.method)).toEqual(['GET','GET','GET'])
})

it('checks the grant immediately before the user write, preserving the approved cut and original token', async () => {
  const target = { ...source }, action = { ...approved }
  transport.mockResolvedValueOnce(ok(identity)).mockResolvedValueOnce(ok({ ...receipt, msg_type: 'text', body: { content: JSON.stringify({ text: approved.text }) } }))
  const check = vi.fn(async () => {
    expect(transport).toHaveBeenCalledTimes(1)
    target.channelId = 'oc_other'
    action.text = 'changed'
    writeFileSync(file, 'another-token')
  })
  await expect(channel.send!(target, action, check)).resolves.toEqual({ messageId: 'om_receipt' })
  expect(check).toHaveBeenCalledOnce()
  expect(transport).toHaveBeenCalledTimes(2)
  const [url, init] = transport.mock.calls[1]!
  expect(url).toBe('https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id')
  expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { authorization: 'Bearer first-demo' } })
  expect(JSON.parse(String(init?.body))).toEqual({ receive_id: 'oc_original', msg_type: 'text', content: JSON.stringify({ text: approved.text }), uuid: expect.stringMatching(/^[\w-]{43}$/u) })
})

it('rechecks the grant after user authentication and before requesting any messages', async () => {
  transport.mockResolvedValueOnce(ok(identity))
  const revoked = new Error('revoked')
  await expect(channel.collect(source, null, async () => { throw revoked })).rejects.toBe(revoked)
  expect(transport.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/open-apis/authen/v1/user_info'])
})

it('stops only the revoked or cancelled write before dispatch', async () => {
  const abort = new AbortController()
  transport.mockResolvedValueOnce(ok(identity)).mockResolvedValueOnce(ok(identity))
  await expect(channel.send!(source, approved, async () => { throw Error('revoked') })).rejects.toThrow('revoked')
  await expect(channel.send!(source, approved, async () => abort.abort(), abort.signal)).rejects.toThrow()
  expect(transport.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'GET'])
})

it.each([
  { ...receipt, sender: { ...sender, sender_type: 'app' } }, { ...receipt, sender: { ...sender, id: 'ou_other' } },
  { ...receipt, msg_type: 'post' }, { ...receipt, body: { content: JSON.stringify({ text: 'different' }) } },
  { ...receipt, chat_id: 'oc_other' }, { ...receipt, message_id: '' }, null
])('leaves a missing or mismatched receipt unconfirmed without replay (%#)', async reply => {
  transport.mockResolvedValueOnce(ok(identity))
  if (reply) transport.mockResolvedValueOnce(ok(reply))
  else transport.mockRejectedValueOnce(Error('unknown after dispatch'))
  await expect(channel.send!(source, approved, async () => {})).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_SEND_UNCONFIRMED' })
  expect(transport).toHaveBeenCalledTimes(2)
})

it('rejects a non-adjacent native token cycle across adapter restarts without retaining every token', async () => {
  let cursor: string | null = null
  for (const token of ['A','B','A','B']) {
    transport.mockResolvedValueOnce(ok(identity)).mockResolvedValueOnce(ok({ items: [], has_more: true, page_token: token }))
  }
  for (let i = 0; i < 3; i++) {
    const page = await createFeishuContextChannel().collect(source, cursor, current)
    cursor = page.cursor
  }
  await expect(collect(cursor)).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_PAGE_INVALID' })
})
