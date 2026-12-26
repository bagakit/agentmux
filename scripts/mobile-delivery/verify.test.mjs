import test from 'node:test'
import assert from 'node:assert/strict'
import { verifySite, compare } from './index.mjs'

const buildId = '1'.repeat(64)
const worker = 'assets/agentmux-offline-hash.js'
const bytes = new Map([['/mobile-release.json', Buffer.from(JSON.stringify({ buildId }))], ['/', Buffer.from('html')],
  ['/' + worker + '?build=' + buildId, Buffer.from('worker')]])
const snapshot = { release: { buildId }, files: Object.fromEntries([...bytes].map(([url, data]) => [
  url === '/' ? 'index.html' : url.slice(1).split('?')[0], data.toString('base64')])) }
const get = async (_, path) => ({ bytes: bytes.get(path), headers: new Headers({ 'service-worker-allowed': '/' }) })

test('matches actual public entry and registered worker, not only a build label', async () => {
  assert.equal(await verifySite('example.test', snapshot, get), buildId)
  for (const path of bytes.keys()) {
    const stale = async (host, url) => url === path
      ? { bytes: Buffer.concat([bytes.get(path), Buffer.from(' ')]) } : get(host, url)
    await assert.rejects(verifySite('example.test', snapshot, stale), /manifest mismatch|bytes differ/)
  }
  await assert.rejects(verifySite('example.test', snapshot,
    async (_, path) => ({ bytes: bytes.get(path), headers: new Headers() })), /scope unavailable/)
})

test('a live Peer, selected build, or new web by itself does not confirm a complete deployment', () => {
  const plan = { sourceCommit: 'next', web: { buildId }, embeddedBuild: 'embedded' }
  const report = {
    mac: { connected: true, sourceCommit: 'next', web: 'embedded' },
    gateway: { sourceCommit: 'next', selected: 'current', digest: 'current', web: buildId },
    selectedWeb: buildId, edge: { buildId }, online: buildId
  }
  assert.equal(compare(report, plan).state, 'current')
  assert.equal(compare(report, {}).state, 'observed')
  report.mac.connected = false
  report.gateway.pending = true
  report.selectedWeb = 'wrong'
  report.online = 'stale'
  assert.deepEqual(compare(report, plan).drift, ['mesh', 'gateway', 'gateway-web', 'edge'])
  report.gateway.pending = false
  report.gateway.selected = 'pending'
  assert.ok(compare(report, plan).drift.includes('gateway'))
})
