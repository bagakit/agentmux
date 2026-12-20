import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createSlackContextChannel } from '../src/human/slack.js'

const source = { adapterId: 'slack', accountId: 'T01:W02', channelId: 'D03' }
const request = vi.fn<typeof fetch>()
const now = 20_000 * 86_400
const key = (n: number) => (now - n) + '.000001'
const item = (n: number, reactions?: unknown) => ({ type: 'message', ts: key(n), user: 'U11', text: 'Hi', reactions })
const group = { name: '+1', count: 42, users: ['U11', 'W02'] }
let directory: string
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'inline-reactions-'))
  writeFileSync(join(directory, 'slack-user-token'), 'xoxp-test\n', { mode: 0o600 })
  vi.stubEnv('AGENTMUX_SLACK_USER_TOKEN_FILE', undefined)
  vi.stubGlobal('fetch', request.mockReset())
  vi.spyOn(Date, 'now').mockReturnValue(now * 1000)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  rmSync(directory, { recursive: true })
})

function read(options?: { automation: boolean; reactions?: true }) {
  request.mockResolvedValueOnce(Response.json({ ok: true, team_id: 'T01', user_id: 'W02' }))
  request.mockResolvedValueOnce(Response.json({ ok: true, messages: [
    item(1, [group, { name: 'team-celebration', count: 2 }]), item(2, []), item(3),
    item(4, [group, group]), item(5, [{ name: 'bad', count: -1 }])
  ], has_more: false }))
  return createSlackContextChannel(directory).collect(source, null, async () => {}, undefined, options)
}

it('attributes inline reactions to the original message even with a partial user sample and reversed history', async () => {
  const page = await read({ automation: false, reactions: true })
  expect(page.events).toHaveLength(5)
  expect(page.reactions).toEqual([
    { messageId: key(2), reactions: [] },
    { messageId: key(1), reactions: [
      { key: '+1', label: '+1', count: 42, emoji: '👍', self: true },
      { key: 'team-celebration', label: 'team-celebration', count: 2 }
    ] }
  ])
  expect(request.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/api/auth.test', '/api/conversations.history'])
  expect(JSON.stringify(page.events)).not.toContain('team-celebration')
})

it('does not attach personal annotations to an ordinary history read', async () => {
  const page = await read()
  expect(page).not.toHaveProperty('reactions')
  expect(page.events.map(event => event.text)).toEqual(Array(5).fill('Hi'))
})
