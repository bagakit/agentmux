import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
const local = name => require('node:path').join(process.env.HOME, name)
const [command, method, route, ...args] = process.argv.slice(2)
const reply = data => console.log(JSON.stringify({ ok: true, identity: 'user', data }))
if (command === 'whoami') {
  const openId = fs.existsSync(local('changed')) ? 'ou_other' : 'ou_self'
  const status = fs.existsSync(local('status')) ? JSON.parse(fs.readFileSync(local('status'), 'utf8')) : {}
  console.log(JSON.stringify({ brand: 'feishu', profile: 'work', appId: 'cli_app', identity: 'user',
    identitySource: 'flag', available: true, onBehalfOf: { openId }, ...status }))
} else if (command === 'im' && method === '+messages-resources-download') {
  const data = JSON.parse(fs.readFileSync(local('response'), 'utf8'))
  fs.appendFileSync(local('downloads'), JSON.stringify({ args: [route, ...args], cwd: process.cwd() }) + '\\n')
  if (data.exit) { console.error('private-error'); process.exit(data.exit) }
  if (data.oversize || data.large) {
    const out = fs.openSync('resource.bin','w')
    const block = Buffer.alloc(1024 * 1024)
    for (let i=0;i<9;i++) fs.writeSync(out,block.fill(i))
    fs.closeSync(out)
    if (data.oversize) fs.writeFileSync(local('changed'),'oversized')
  }
  if (data.bytes) fs.writeFileSync('resource.bin', Buffer.from(data.bytes, 'base64'))
  if (data.change) fs.writeFileSync(local('changed'), '')
  reply({ output: 'resource.bin' })
} else if (command === 'api' && method === 'GET' && args[args.indexOf('--as')+1] === 'user') {
  const input = fs.readFileSync(0, 'utf8')
  if (route === '/open-apis/authen/v1/user_info') reply({ open_id: 'ou_self' })
  else if (route === '/open-apis/contact/v3/users/batch') {
    const data = JSON.parse(fs.readFileSync('response', 'utf8'))
    if (!data.profiles) process.exit(1)
    reply({items:data.profiles})
  }
  else if (route === '/open-apis/im/v1/messages') {
    fs.appendFileSync('requests', input + '\\n')
    const data = JSON.parse(fs.readFileSync('response', 'utf8'))
    if (data.failure) {
      console.error(JSON.stringify({ok:false,identity:'user',error:{message:'private-error',...data.failure}}))
      process.exit(3)
    }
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
    identity: (status: { tokenStatus: string; available: boolean }) => write('status', status),
    respond: (data: object) => write('response', data),
    downloads: (): { args: string[]; cwd: string }[] => existsSync(join(root, 'downloads')) ?
      readFileSync(join(root, 'downloads'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [],
    requests: () => readFileSync(join(root, 'requests'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  }
}
