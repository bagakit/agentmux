import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { publication, verifySite, readerFor } from './index.mjs'

const plan = JSON.parse(await readFile(process.argv[2], 'utf8'))
const core = await readerFor(plan)
const snapshot = await publication(core, plan)
const { GatewayMobileSite } = await import(join(core, 'dist/gateway-mobile.js'))
const root = await mkdtemp(join(tmpdir(), 'gateway-mobile-'))
const config = { stateDirectory: root, domain: 'test', runtimeId: 'fixture' }
const site = new GatewayMobileSite(root, config.runtimeId, config.domain)
const server = createServer((req, res) => void site.serve(req, res))
try {
  const child = spawn('python3', ['-I', fileURLToPath(new URL('publish.py', import.meta.url))],
    { stdio: ['pipe', 'ignore', 'inherit'] })
  const [code] = await Promise.all([new Promise((resolve, reject) => child.once('close', resolve).once('error', reject)),
    pipeline([JSON.stringify({ ...snapshot, config, expected: null, kind: 'gateway', apply: true })], child.stdin)])
  assert.equal(code, 0)
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const get = async (_, path) => {
    const response = await fetch(base + path)
    assert.equal(response.status, 200, path)
    assert.equal(response.headers.get('x-agentmux-mobile-build'), snapshot.release.buildId)
    return { bytes: Buffer.from(await response.arrayBuffer()), headers: response.headers }
  }
  await verifySite('localhost', snapshot, get)
  const items = Object.entries(snapshot.files).filter(([name]) => !/\.(gz|br)$/.test(name))
  for (let offset = 0; offset < items.length; offset += 24) {
    await Promise.all(items.slice(offset, offset + 24).map(async ([name, encoded]) => {
      const result = await get(null, '/' + name)
      assert.ok(result.bytes.equals(Buffer.from(encoded, 'base64')), name)
      if (!name.includes('agentmux-offline-')) assert.equal(result.headers.get('service-worker-allowed'), null)
    }))
  }
  assert.equal((await fetch(base + '/current.json')).status, 404)
  console.log(JSON.stringify({ verified: snapshot.release.buildId, entries: items.length }))
} finally {
  server.close()
  await rm(root, { recursive: true, force: true })
}
