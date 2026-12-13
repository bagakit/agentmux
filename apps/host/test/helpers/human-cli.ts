import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi } from 'vitest'
import { ContextMux } from '../../src/context/amux/index.js'

export function humanCliFixture() {
  const root = mkdtempSync(join(tmpdir(), 'collection-retry-'))
  let owner: ContextMux | undefined
  onTestFinished(() => {
    owner?.close()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    rmSync(root, { recursive: true, force: true })
  })
  vi.stubEnv('HOME', root)
  vi.stubEnv('PATH', root)
  vi.stubEnv('LARKSUITE_CLI_CONFIG_DIR', root)
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('No external access') }))
  const write = (name: string, data: object) => writeFileSync(join(root, name), JSON.stringify(data))
  write('config.json', {})
  writeFileSync(join(root, 'lark-cli'), `#!${process.execPath}
const fs = require('node:fs')
const [command, method, route, ...args] = process.argv.slice(2)
const reply = data => console.log(JSON.stringify({ ok: true, identity: 'user', data }))
if (command === 'whoami') {
  console.log(JSON.stringify({ brand: 'feishu', profile: 'work', appId: 'cli_app', identity: 'user',
    identitySource: 'flag', available: true, onBehalfOf: { openId: 'ou_self' } }))
} else if (command === 'api' && method === 'GET' && args[args.indexOf('--as')+1] === 'user') {
  const input = fs.readFileSync(0, 'utf8')
  if (route === '/open-apis/authen/v1/user_info') reply({ open_id: 'ou_self' })
  else if (route === '/open-apis/im/v1/messages') {
    fs.appendFileSync('requests', input + '\\n')
    const data = JSON.parse(fs.readFileSync('response', 'utf8'))
    if (data.exit) { console.error('private-error'); process.exit(data.exit) }
    reply(data)
  } else process.exit(1)
} else process.exit(1)
`, { mode: 0o700 })
  const open = () => {
    owner?.close()
    owner = new ContextMux({ path: join(root, 'context.sqlite'), profile: vi.fn(), authorize: vi.fn() })
    return owner
  }
  return {
    open,
    respond: (data: object) => write('response', data),
    requests: () => readFileSync(join(root, 'requests'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  }
}
