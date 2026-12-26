import { expect, it, onTestFinished, vi } from 'vitest'
import { humanCliFixture } from './helpers/human-cli.js'

const person = { assertCurrent: async () => {} }
const source = { adapterId: 'feishu-cli', accountId: 'feishu:work:cli_app:ou_self', channelId: 'oc_room' }
const at = 365 * 86_400_000 + 123_456
const range = { from: at, to: at + 7 * 86_400_000 }
const original = {
  chat_id: source.channelId, message_id: 'om_one', create_time: String(at), msg_type: 'text',
  sender: { sender_type: 'user', id_type: 'open_id', id: 'ou_self', sender_name: 'Me' },
  body: { content: JSON.stringify({ text: 'Restored text' }) }
}

it('surfaces the known user without credentials and resumes the original scheduled source on recovery', async () => {
  const first = Date.now()
  const now = vi.spyOn(Date, 'now').mockReturnValue(first)
  onTestFinished(() => { now.mockRestore() })
  const f = humanCliFixture()
  let owner = f.open()
  const status = async () => (await owner.call('context.sources', { source, includeCheckStatus: true }, person)).sources[0]!
  f.respond({ items: [], has_more: false })
  await owner.call('context.source', { source, enabled: true, continuous: true, retention: 'metadata' }, person)
  await vi.waitFor(async () => expect((await status()).checkStatus?.lastSuccessAt).toBe(first), { timeout: 10_000 })
  f.identity({ tokenStatus: 'missing', available: false })
  now.mockReturnValue(first + 120_000)
  owner = f.open()
  await vi.waitFor(async () => expect((await status()).checkStatus?.issue).toMatch(/saved credentials/i), { timeout: 10_000 })
  expect(await status()).toMatchObject({ source, continuous: true, enabled: true, checkStatus: { lastSuccessAt: first } })
  expect(f.requests()).toHaveLength(1)
  f.identity({ tokenStatus: 'needs_refresh', available: true })
  now.mockReturnValue(first + 240_000)
  owner = f.open()
  await vi.waitFor(async () => expect((await status()).checkStatus?.lastSuccessAt).toBe(Date.now()), { timeout: 10_000 })
  expect((await status()).checkStatus?.issue).toBeUndefined()
  expect(f.requests()).toHaveLength(2)
  expect(fetch).not.toHaveBeenCalled()
}, 40_000)

it('retries the exact failed CLI backfill after reopening and restores the same native versions only on commit', async () => {
  const f = humanCliFixture()
  const owner = f.open()
  const mine = [0, 1, 2].map(i => ({ ...original, message_id: 'om_' + i, create_time: String(at + i) }))
  await owner.call('context.source', { source, enabled: true, retention: 'metadata' }, person)
  f.respond({ items: mine, has_more: false })
  const first = await owner.call('context.collect', { source, range }, person)
  expect(first.page).toEqual({ received: 3, written: 3 })
  const full = await owner.call('context.source', { source, enabled: true, retention: 'full' }, person)
  f.respond({ items: [...mine, { ...original, body: { content: 'private-error' } }], has_more: false })
  const failed = await owner.call('context.collect', { source, expectedRevision: full.revision, range }, person)
  expect(failed).toMatchObject({ range, collectedAt: first.collectedAt, coverage: 'partial', issue: expect.stringMatching(/content/i) })
  expect(failed.page).toBeUndefined()
  expect(JSON.stringify(failed)).not.toContain('private-error')

  const reopened = f.open()
  const old = await reopened.call('context.history', { source }, person)
  expect(old.events).toHaveLength(3)
  for (const event of old.events) {
    expect(event).toMatchObject({ retained: 'metadata', text: '', senderId: 'ou_self' })
    expect(event).not.toHaveProperty('senderName')
  }
  const peer = {
    ...original, message_id: 'om_peer', create_time: String(at + 3), root_id: 'om_0',
    sender: { ...original.sender, id: 'ou_peer', sender_name: '小林' },
    mentions: [{ id: '', key: '@_all' }, { id: 'ou_self', id_type: 'open_id' }],
    body: { content: JSON.stringify({ text: 'Peer reply' }) }
  }
  const system = { ...original, message_id: 'om_system', msg_type: 'system', create_time: String(at + 4),
    sender: { id: '', sender_type: 'system' }, body: { content: '{"template":"New member"}' } }
  f.respond({ items: [...mine, peer, system], has_more: true, page_token: 'private-next' })
  const page = await reopened.call('context.collect', { source, expectedRevision: failed.revision }, person)
  expect(page).toMatchObject({ range, more: true, issue: null, page: { received: 5, written: 5 } })
  f.respond({ failure: { type: 'authentication', subtype: 'refresh_token_revoked' } })
  const denied = await reopened.call('context.collect', { source, expectedRevision: page.revision }, person)
  expect(denied).toMatchObject({ range, more: true, issue: expect.stringMatching(/sign in/i) })
  expect(denied.page).toBeUndefined()
  expect(JSON.stringify(denied)).not.toMatch(/private-error|private-next/)
  f.respond({ items: [peer], has_more: false })
  const done = await reopened.call('context.collect', { source, expectedRevision: denied.revision }, person)
  expect(done).toMatchObject({ range, more: false, issue: null, page: { received: 1, written: 0 } })
  const history = await reopened.call('context.history', { source }, person)
  expect(history.events).toHaveLength(5)
  expect(history.events.slice(0, 3).map(event => event.text)).toEqual(Array(3).fill('Restored text'))
  const { sequence } = history.events.find(event => event.id === 'om_peer')!
  expect((await reopened.call('context.item', { source, sequence }, person)).event).toMatchObject({
    senderName: '小林', senderId: 'ou_peer', threadId: 'om_0', mentions: ['ou_self'], text: 'Peer reply'
  })
  const [initial, retry, resumed, next, final] = f.requests()
  expect(initial).toMatchObject({ container_id: source.channelId, page_size: '50', with_sender_name: 'true',
    start_time: String(Math.floor(range.from / 1000)), end_time: String(Math.ceil(range.to / 1000)) })
  expect([retry, resumed]).toEqual([initial, initial])
  expect(next).toEqual({ ...initial, page_token: 'private-next' })
  expect(final).toEqual(next)
  expect(fetch).not.toHaveBeenCalled()
})
