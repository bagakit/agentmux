import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { hostStartupFiles } from './host-startup.mjs'

const run = promisify(execFile)
const put = async (path, data) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, data) }
async function fixture(t, portable = false, size = 40) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'amux-host-graph-')))
  t.after(() => rm(home, { recursive: true, force: true }))
  const root = join(home, 'original')
  const host = portable ? 'node_modules/@agentmux/host' : '.'
  const coreTarget = join(host, 'node_modules/@agentmux/core/dist')
  const target = portable ? join(host, 'dist/index.js') : 'out/main/agentmux-host.js'
  const coreDist = join(root, coreTarget)
  await put(join(root, host, 'package.json'), '{"type":"module"}')
  await put(join(coreDist, '../package.json'), JSON.stringify({ type: 'module', exports: {
    '.': './dist/index.js', './identity': './dist/a b.js'
  }}))
  await put(join(coreDist, 'a b.js'), 'export const identity = {}; export const url = import.meta.url')
  await put(join(coreDist, 'nested/later.js'), 'export default "late"')
  const nested = join(dirname(coreTarget), 'node_modules/@fixture/shared')
  await put(join(root, nested, 'package.json'), '{"type":"module","exports":"./selected.js"}')
  const selected = join(nested, 'selected.js')
  await put(join(root, selected), 'export default "nested"')
  const graph = []
  for (let i = 0; i < size; i++) {
    await put(join(coreDist, 'nested', i + '.js'), 'export const n = ' + i)
    graph.push('export { n as n' + i + ' } from "./nested/' + i + '.js"')
  }
  await put(join(coreDist, 'index.js'), 'export * from "./a b.js"\nexport {default as selected} from "@fixture/shared"\n' + graph.join('\n'))
  const program = portable ? target : 'out/main/host-program.mjs'
  if (!portable) {
    await put(join(root, target), "import './host-program.mjs'")
    await put(join(root, 'out/main/chunks/consumer.js'), `
      import { original, advance } from '../host-program.mjs'
      export function read() { advance(); return original }
    `)
  }
  await put(join(root, program), `
    export let original = 0
    export function advance() { original++ }
    import * as core from '@agentmux/core'
    import { identity } from '@agentmux/core/identity'
    import { fileURLToPath } from 'node:url'
    if (process.argv[2] === 'fail') throw new Error('Original Host failure')
    setImmediate(async () => {
      const later = await import(new URL('./nested/later.js', core.url))
      ${portable ? '' : `const consumer = await import('./chunks/consumer.js')
      if (consumer.read() !== 1 || original !== 1) throw Error('Lost live Host binding')`}
      console.log(JSON.stringify({same:core.identity === identity, url:fileURLToPath(core.url),
        selected:core.selected, count:Object.keys(core).length, reads:globalThis.reads, entry:process.argv[1], arg:process.argv[2], later:later.default}))
    })`)
  await put(join(root, 'count.mjs'), `
    import { registerHooks } from 'node:module'
    globalThis.reads = []
    registerHooks({ load(url, context, next) {
      if (url.includes('/core/') && url.endsWith('.js')) globalThis.reads.push(url)
      return next(url, context)
    } })`)
  const entry = portable ? join(root, target) : undefined
  const copies = portable ? undefined : [{ target: selected, source: join(root, selected) }]
  const files = await hostStartupFiles({ entry, target, coreTarget, coreDist, copies })
  for (const f of files) await put(join(root, f.target), f.contents)
  const moved = join(home, 'relocated #1')
  await rename(root, moved)
  const execute = async (arg = 'original arg') => JSON.parse((await run(process.execPath,
    ['--import', './count.mjs', target, arg], { cwd: moved, env: { PATH: process.env.PATH } })).stdout)
  return { moved, execute, archive: join(moved, dirname(target), 'host-modules.deflate'),
    url: join(moved, coreTarget, 'a b.js'), entry: join(moved, target) }
}

for (const portable of [false, true]) test('delivered ' + (portable ? 'portable' : 'desktop') + ' Host preserves original ESM identity without opening each Core file', async t => {
  const f = await fixture(t, portable)
  const data = await f.execute()
  assert.deepEqual({ ...data, reads: undefined }, { same:true, url:f.url, selected:'nested', count:43, reads:undefined, entry:f.entry, arg:'original arg', later:'late' })
  assert.equal(data.reads.length, 1)
  assert.ok(data.reads[0].endsWith('/nested/later.js'), 'load hook must be removed after startup')
})
test('optional startup data can be lost or replaced without suppressing original sources or retrying Host execution', async t => {
  const f = await fixture(t)
  const other = await fixture(t, false, 7)
  await put(f.archive, await readFile(other.archive))
  const data = await f.execute()
  assert.equal(data.count, 43)
  assert.ok(data.reads.length >= 43)
  await rm(f.archive)
  assert.ok((await f.execute()).reads.length >= 43)
  await assert.rejects(f.execute('fail'), /Original Host failure/)
})
