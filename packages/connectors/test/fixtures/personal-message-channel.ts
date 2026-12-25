import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, vi } from 'vitest'

const source = { adapterId: 'feishu-cli', accountId: 'feishu:local:cli_app:ou_self', channelId: 'oc_direct' }

// A private executable has complete ownership of this test's PATH. Model only
// the CLI identity and exact requested message window, without a platform login.
export function isolatePersonalChannel(directory: string) {
  vi.stubEnv('PATH', directory)
  vi.stubEnv('LARKSUITE_CLI_CONFIG_DIR', directory)
  vi.stubGlobal('fetch', vi.fn(async () => { throw Error('Unexpected network request') }))
  writeFileSync(join(directory, 'config.json'), '{}')
  writeFileSync(join(directory, 'reads'), '')
  writeFileSync(join(directory, 'lark-cli'), `#!${process.execPath}
const fs = require('node:fs')
process.chdir(process.env.LARKSUITE_CLI_CONFIG_DIR)
const [cmd, method, path] = process.argv.slice(2)
const out = data => console.log(JSON.stringify({ok: true, identity: 'user', data}))
if (cmd === 'whoami') console.log(JSON.stringify({brand: 'feishu', profile: 'local', appId: 'cli_app',
  identity: 'user', identitySource: 'flag', available: true, onBehalfOf: {openId: 'ou_self'}}))
else if (cmd !== 'api' || method !== 'GET') process.exit(1)
else if (path === '/open-apis/authen/v1/user_info') out({open_id: 'ou_self'})
else if (path === '/open-apis/im/v1/messages') {
  const p = JSON.parse(fs.readFileSync(0, 'utf8'))
  fs.appendFileSync('reads', JSON.stringify(p) + '\\n')
  const items = JSON.parse(fs.readFileSync('items', 'utf8')).filter(row =>
    row.chat_id === p.container_id && row.create_time >= 1000 * p.start_time && row.create_time < 1000 * p.end_time)
  out({items, has_more: false})
} else process.exit(1)
`, { mode: 0o700 })
  const events: [string, number][] = []
  const windows = () => readFileSync(join(directory, 'reads'), 'utf8').split('\n').filter(Boolean)
    .map(line => JSON.parse(line) as { start_time: string; end_time: string; container_id: string })
  return {
    source,
    reads: () => windows().length,
    save(text: string, at: number) {
      events.push([text, at])
      writeFileSync(join(directory, 'items'), JSON.stringify(events.map(([text, at]) => ({
        chat_id: source.channelId, message_id: 'om_' + at, create_time: String(at), sender: { id: 'ou_peer' }, msg_type: 'text',
        body: { content: JSON.stringify({ text }) }
      }))))
    },
    expectIncremental() {
      const reads = windows()
      expect(reads.length).toBeGreaterThan(1)
      for (const [index, current] of reads.entries()) {
        expect(current.container_id).toBe(source.channelId)
        if (index) expect(current.start_time).toBe(String(Number(reads[index - 1]!.end_time) - 1))
      }
      expect(fetch).not.toHaveBeenCalled()
    }
  }
}
