import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createFeishuContextChannel } from '../src/human/feishu.js'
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
      { ...base, mentions: [{ key: '@_all', id: '' }, { id: 'ou_me', id_type: 'open_id' }] },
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
    expect(events.map(event => event.automationEvent)).toEqual([undefined, undefined, undefined, 'group', 'mention', 'group'])
    expect(events[5]?.senderName).toBe('きみ')
    expect(channel.messageParts!(events[5]!)).toEqual([{ kind: 'text', text: 'テスト' }])
    expect(events.slice(0, 2).map(event => event.senderId)).toEqual(['system', 'system'])
    expect(events[2]).not.toHaveProperty('updatedAt')
    expect(events[4]?.mentions).toEqual(['ou_me'])
    expect(transport).toHaveBeenCalledTimes(3)
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    rmSync(root, { recursive: true })
  }
})
