import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, vi } from 'vitest'

// A private executable has complete ownership of this test's PATH. Model only
// the CLI identity and exact requested message window, without a platform login.
export function isolatePersonalChannel(directory: string, appId = 'cli_app') {
  const source = { adapterId: 'feishu-cli', accountId: 'feishu:local:' + appId + ':ou_self', channelId: 'oc_direct' }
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
if (cmd === 'whoami') console.log(JSON.stringify({brand: 'feishu', profile: 'local', appId: ${JSON.stringify(appId)},
  identity: 'user', identitySource: 'flag', available: true, onBehalfOf: {openId: 'ou_self'}}))
else if (cmd !== 'api' || method !== 'GET') process.exit(1)
else if (path === '/open-apis/authen/v1/user_info') out({open_id: 'ou_self'})
else if (path === '/open-apis/im/v1/messages') {
  const p = JSON.parse(fs.readFileSync(0, 'utf8'))
  fs.appendFileSync('reads', JSON.stringify(p) + '\\n')
  const items = JSON.parse(fs.readFileSync('items', 'utf8')).filter(row =>
    row.chat_id === p.container_id && row.create_time >= 1000 * p.start_time && row.create_time < 1000 * p.end_time)
  out({items: p.sort_type === 'ByCreateTimeDesc' ? items.reverse() : items, has_more: false})
} else process.exit(1)
`, { mode: 0o700 })
  const events: {text:string;at:number;deleted?:true}[] = []
  const persist = () => writeFileSync(join(directory, 'items'), JSON.stringify(events.map(({text,at,deleted}) => ({
    chat_id: source.channelId, message_id: 'om_' + at, create_time: String(at), sender: { id: 'ou_peer' }, msg_type: 'text',
    body: { content: JSON.stringify({ text }) }, ...(deleted && {deleted})
  }))))
  const windows = () => readFileSync(join(directory, 'reads'), 'utf8').split('\n').filter(Boolean)
    .map(line => JSON.parse(line) as { start_time: string; end_time: string; container_id: string; sort_type:string })
  return {
    source,
    reads: () => windows().length,
    save(text: string, at: number) {
      events.push({text,at})
      persist()
    },
    withdraw(at:number) {
      events.find(event=>event.at===at)!.deleted=true
      persist()
    },
    expectIncremental() {
      const reads = windows()
      expect(reads.length).toBeGreaterThan(1)
      for (const [index, current] of reads.entries()) {
        expect(current.container_id).toBe(source.channelId)
        expect(current.sort_type).toBe(index ? 'ByCreateTimeDesc' : 'ByCreateTimeAsc')
        if (index) {
          const priorEnd=Number(reads[index-1]!.end_time)
          expect(Number(current.start_time)).toBeGreaterThanOrEqual(priorEnd-120)
          expect(Number(current.start_time)).toBeLessThanOrEqual(priorEnd-1)
          expect(Number(current.end_time)).toBeGreaterThan(priorEnd)
        }
      }
      expect(fetch).not.toHaveBeenCalled()
    }
  }
}
