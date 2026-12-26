import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { remote } from './remote.mjs'
import { upgradeHost } from './host.mjs'
import { requestPackage } from './request.mjs'

const exec = promisify(execFile)
const json = async path => JSON.parse(await readFile(path, 'utf8'))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
function requireFact(condition, message) { if (!condition) throw new Error(message) }

async function readMac(cli, domain) {
  const call = async (...args) => {
    const invocation = exec(cli, args, { maxBuffer: 16 * 1024 * 1024 })
    if (args.at(-1) === '-') invocation.child.stdin.end(JSON.stringify({ hostId: 'local' }))
    const result = JSON.parse((await invocation).stdout)
    requireFact(result.ok, result.error?.code ?? 'Inspection unavailable')
    return result.result
  }
  const main = (await call('app', 'inspect')).observation.main
  const mobile = await call('app', 'mobile', 'assets', 'inspect', '--input', '-')
  const mesh = await call('mesh', 'inspect', '--domain', domain)
  return { sourceCommit: main.package.sourceCommit, web: mobile.active.buildId,
    peers: mesh.network?.peers.filter(peer => peer.state === 'connected').map(peer => peer.peerId) ?? [], reports: mobile.clients.length }
}

// Before Mac activation use the packager's locked tree. The temporary Linux
// assembly can already have been reclaimed while the portable archive is retained.
export async function readerFor(plan) {
  const installed = join(plan.app, 'Contents/Resources/app/node_modules/@agentmux/core')
  const release = await json(join(installed, 'release.json'))
  if (release.sourceCommit === plan.sourceCommit) return installed
  const lock = await json(join(plan.batch, 'lock.json'))
  const workspace = lock.worktree
  const head = await exec('git', ['-C', workspace, 'rev-parse', 'HEAD'])
  requireFact(lock.sourceCommit === plan.sourceCommit && head.stdout.trim() === plan.sourceCommit,
    'Expected the locked candidate or installed App')
  const core = join(workspace, 'packages/core')
  const proof = await json(join(plan.batch, 'portable-proof.json'))
  const artifact = await json(proof.fullArtifact)
  requireFact(proof.sourceCommit === plan.sourceCommit && artifact.sourceCommit === plan.sourceCommit &&
    hash(JSON.stringify(artifact.files)) === artifact.digest, 'Missing portable verification')
  for (const name of ['mobile-assets', 'gateway-mobile', 'remote-core-upgrade-programs']) {
    const path = 'dist/' + name + '.js'
    requireFact(artifact.files.find(file => file.path === path)?.sha256 === hash(await readFile(join(core, path))),
      'Candidate program changed')
  }
  return core
}

export async function publication(core, plan) {
  const { loadStandaloneMobileSnapshot, loadMobileEncodings } = await import(join(core, 'dist/mobile-assets.js'))
  const { directory, audit: proof, sourceCommit } = await json(join(plan.batch, 'standalone.json'))
  const snapshot = await loadStandaloneMobileSnapshot(directory)
  const { buildId, digest } = snapshot.release
  requireFact(sourceCommit === plan.sourceCommit && proof.buildId === buildId && proof.digest === digest &&
    proof.items['mobile-release.json'] === hash(snapshot.manifestBytes), 'Standalone release has no matching packager receipt')
  await loadMobileEncodings(directory, snapshot)
  const files = { 'mobile-release.json': snapshot.manifestBytes.toString('base64') }
  for (const [path, asset] of snapshot.files) {
    files[path] = asset.bytes.toString('base64')
    if (asset.br) files[path + '.br'] = asset.br.toString('base64')
    if (asset.gzip) files[path + '.gz'] = asset.gzip.toString('base64')
  }
  for (const [name, encoded] of Object.entries(files))
    requireFact(proof.items[name] === hash(Buffer.from(encoded, 'base64')), 'Unexpected standalone bytes: ' + name)
  return { files, release: { buildId, digest } }
}

async function portable(plan) {
  const proof = await json(join(plan.batch, 'portable-proof.json'))
  const candidate = await json(proof.fullArtifact)
  const archive = await readFile(proof.archive)
  requireFact(proof.sourceCommit === plan.sourceCommit && proof.sha256 === candidate.archiveDigest, 'Unverified archive')
  requireFact(candidate.sourceCommit === plan.sourceCommit && candidate.archiveDigest === hash(archive) &&
    candidate.digest === hash(JSON.stringify(candidate.files)), 'Portable release mismatch')
  return { ...candidate, archive: archive.toString('base64') }
}

async function fetchSite(hostname, path) {
  requireFact(/^[a-z0-9.-]+$/i.test(hostname), 'Expected a TLS hostname')
  const response = await fetch('https://' + hostname + path, {
    redirect: 'error', headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(30000)
  })
  requireFact(response.ok, 'Web check failed at ' + path)
  return { bytes: Buffer.from(await response.arrayBuffer()), headers: response.headers }
}

export async function verifySite(hostname, snapshot, get = fetchSite) {
  const manifest = await get(hostname, '/mobile-release.json')
  const id = JSON.parse(manifest.bytes).buildId
  if (!snapshot) return id
  const { files, release } = snapshot
  requireFact(id === release.buildId && manifest.bytes.equals(Buffer.from(files['mobile-release.json'], 'base64')),
    'Published manifest mismatch')
  const worker = Object.keys(files).find(path => /^assets\/agentmux-offline-[\w-]+\.js$/.test(path))
  requireFact(worker, 'Expected the offline worker')
  for (const path of ['index.html', worker]) {
    const response = await get(hostname, path === 'index.html' ? '/' : '/' + path + '?build=' + id)
    requireFact(response.bytes.equals(Buffer.from(files[path], 'base64')), 'Published bytes differ for ' + path)
    if (path === worker) requireFact(response.headers.get('service-worker-allowed') === '/', 'Offline scope unavailable')
  }
  return id
}

export function compare(report, { sourceCommit, web, embeddedBuild }) {
  const wanted = web?.buildId
  if (!sourceCommit || !wanted || !embeddedBuild) return { state: 'observed' }
  const { mac, gateway, selectedWeb, edge, online } = report
  const drift = []
  if (mac.sourceCommit !== sourceCommit || mac.web !== embeddedBuild) drift.push('mac')
  if (!mac.connected) drift.push('mesh')
  if (gateway.pending || gateway.sourceCommit !== sourceCommit || gateway.selected !== gateway.digest) drift.push('gateway')
  if (gateway.web !== wanted || selectedWeb !== wanted) drift.push('gateway-web')
  if (edge.buildId !== wanted || online !== wanted) drift.push('edge')
  return { state: drift.length ? 'mismatch' : 'current', drift }
}

async function edgeOnly(mode, plan, core) {
  const { edge } = plan
  const apply = mode === 'edge-apply'
  const inspect = payload => remote(edge, 'publish.py', { kind: 'edge', config: edge, apply, ...payload })
  const [expected, online] = await Promise.all([inspect(), verifySite(edge.hostname)])
  const snapshot = await publication(core, plan)
  const desired = snapshot.release.buildId
  requireFact(expected.buildId === online && (online === edge.expectedBuild || online === desired), 'Public release changed')
  if (online !== desired) await inspect({ ...snapshot, expected })
  if (!apply) return { staged: desired, online }
  return { online: await verifySite(edge.hostname, snapshot), scope: 'edge' }
}

export async function deliver(mode, plan, cli = process.env.AGENTMUX_CLI) {
  if (mode === 'request') return requestPackage(plan, cli)
  requireFact(['check', 'stage', 'apply', 'edge-stage', 'edge-apply'].includes(mode), 'Expected a delivery action and a local plan')
  const { gateway, edge, sourceCommit } = plan
  if (mode.startsWith('edge-')) return edgeOnly(mode, plan, await readerFor(plan))
  const apply = mode === 'apply'
  const app = join(plan.app, 'Contents/Resources/app')
  const core = mode === 'stage' ? await readerFor(plan) : join(app, 'node_modules/@agentmux/core')
  const { READ_CORE_MAINTENANCE, READ_UPGRADE_AUTHORITY, STAGE_CORE, SELECT_CORE_RELEASE } =
    await import(join(core, 'dist/remote-core-upgrade-programs.js'))
  const programs = { READ_CORE_MAINTENANCE, READ_UPGRADE_AUTHORITY, STAGE_CORE, SELECT_CORE_RELEASE }
  const service = candidate => remote(gateway, 'system_gateway.py', { programs, config: gateway, apply, candidate })
  const web = (kind, config, payload) => remote(config, 'publish.py', { kind, config, apply, ...payload })
  const observations = [readMac(cli, gateway.domain), service(), web('gateway', gateway),
    web('edge', edge), verifySite(edge.hostname)]
  const [mac, origin, pointer, site, online] = await Promise.all(observations.map(
    task => mode === 'check' ? task.catch(() => undefined) : task))
  const report = {
    mac: mac && { sourceCommit: mac.sourceCommit, web: mac.web, reports: mac.reports,
      connected: origin ? mac.peers.includes(origin.peerId) : undefined },
    gateway: origin && { ...origin, peerId: undefined },
    selectedWeb: pointer?.buildId ?? null, edge: site, online
  }
  if (mode === 'check') {
    const unknown = Object.entries({ mac, gateway: origin, pointer, site, online })
      .filter(([, value]) => value === undefined).map(([key]) => key)
    if (unknown.length) return { ...report, state: 'unconfirmed', unknown }
    const web = plan.batch ? (await json(join(plan.batch, 'standalone.json'))).audit : undefined
    const embedded = await json(join(app, 'out/mobile/mobile-release.json'))
    const alignment = compare(report, { sourceCommit, web, embeddedBuild: embedded.buildId })
    if (alignment.state === 'current') await verifySite(edge.hostname, await publication(core, plan))
    return { ...report, alignment }
  }
  console.log(JSON.stringify({ before: report }))
  requireFact(/^[0-9a-f]{40}$/.test(sourceCommit) && (!apply || (await json(join(core, 'release.json'))).sourceCommit === sourceCommit),
    'Use the matching packager App')
  const snapshot = await publication(core, plan)
  const desired = snapshot.release.buildId
  requireFact(site.buildId === online && (online === edge.expectedBuild || online === desired), 'Public release changed')
  if (apply) {
    const embedded = await json(join(app, 'out/mobile/mobile-release.json'))
    requireFact(mac.sourceCommit === sourceCommit && mac.web === embedded.buildId, 'Mac installation pending')
  }
  const candidate = await portable(plan)
  requireFact(!pointer || (pointer.runtimeId === gateway.runtimeId && pointer.domain === gateway.domain),
    'Wrong site owner')
  if (mode === 'stage') {
    if (origin.digest !== candidate.digest) await service(candidate)
    if (pointer?.buildId !== desired) await web('gateway', gateway, { ...snapshot, expected: pointer })
    if (online !== desired) await web('edge', edge, { ...snapshot, expected: site })
    return { staged: sourceCommit, web: desired }
  }
  for (const host of plan.hosts ?? []) {
    const result = await upgradeHost({ ...host, cli, sourceCommit, apply })
    requireFact(result.state === 'current', 'Additional Host: ' + result.reason)
  }
  if (origin.pending || origin.digest !== candidate.digest) await service(candidate)
  if (pointer?.buildId !== desired) await web('gateway', gateway, { ...snapshot, expected: pointer })
  const active = await service()
  requireFact(!active.pending && active.selected === active.digest && active.digest === candidate.digest && active.sourceCommit === sourceCommit && active.web === desired,
    'Original Gateway has not confirmed the new page')
  if (online !== desired) await web('edge', edge, { ...snapshot, expected: site })
  const published = await verifySite(edge.hostname, snapshot)
  const after = await readMac(cli, gateway.domain)
  requireFact(after.peers.includes(origin.peerId) && active.peerId === origin.peerId && after.sourceCommit === sourceCommit && after.web === mac.web,
    'Mac or Mesh reconnection unconfirmed')
  return { mac: { ...after, peers: undefined, connected: true }, gateway: { ...active, peerId: undefined }, online: published }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode, file] = process.argv.slice(2)
    const result = await deliver(mode, await json(file))
    console.log(JSON.stringify({ result }))
    if (result.state === 'unconfirmed' || result.alignment?.state === 'mismatch') process.exitCode = 2
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
