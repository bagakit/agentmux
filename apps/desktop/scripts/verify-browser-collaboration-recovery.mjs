import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { rendererRelease } from './build-renderer-release.mjs'
import { copyRuntimePayload, inspectRuntimeApplicationPayload } from './runtime-application-payload.mjs'

const root = resolve(import.meta.dirname, '../../..')
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const sha = value => createHash('sha256').update(value).digest('hex')
const [option, destination, ...extra] = process.argv.slice(2)
assert.ok(option === '--output' && destination && !extra.length, 'Pass --output with a new evidence directory.')
assert.equal(git('rev-parse', '--show-toplevel'), root)
assert.notEqual(git('rev-parse', '--path-format=absolute', '--git-dir'),
  git('rev-parse', '--path-format=absolute', '--git-common-dir'), 'Use a dedicated verification worktree.')
const candidate = git('rev-parse', 'HEAD')
function assertCurrentSource() {
  assert.equal(git('rev-parse', 'HEAD'), candidate, 'The verification checkout changed.')
  assert.equal(git('status', '--porcelain', '--untracked-files=all'), '', 'Verify a clean checkout.')
}
assertCurrentSource()

const evidence = resolve(destination)
await mkdir(resolve(evidence, '..'), { recursive: true })
await mkdir(evidence)
const receipt = { schema: 'agentmux.browser-collaboration-recovery.v2', candidate,
  tree: git('rev-parse', 'HEAD^{tree}'), passed: false, runs: [] }
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(AGENTMUX_|CTXMUX_|ELECTRON_)/u.test(key) && !['NODE_OPTIONS', 'CODEX_HOME'].includes(key)))

async function run(label, command, args, extraEnv = {}) {
  const log = await open(join(evidence, label + '.log'), 'wx')
  const result = { label }; receipt.runs.push(result)
  try {
    Object.assign(result, await new Promise((accept, reject) => {
      const child = spawn(command, args, { cwd: root, env: { ...env, ...extraEnv }, stdio: ['ignore', log.fd, log.fd] })
      child.once('error', reject)
      child.once('close', (code, signal) => accept({ code, signal }))
    }))
    assert.equal(result.signal, null, label)
    return result.code
  } finally { await log.close() }
}

let canRemovePayload = true
async function restart(label, payload, file, digest, expectedFailure) {
  canRemovePayload = false
  const output = join(evidence, label + '.json')
  const code = await run(label, process.execPath, [join(import.meta.dirname, 'verify-browser-recovery-restart.mjs'), '--case-collaboration'],
    { AGENTMUX_BROWSER_COLLABORATION_RECEIPT: output, AGENTMUX_BROWSER_COLLABORATION_PAYLOAD: payload })
  const result = JSON.parse(await readFile(output, 'utf8'))
  assert.equal(result.sourceCommit, candidate)
  assert.deepEqual(result.cleanup.errors, [], label)
  assert.equal(result.cleanup.privateProcessesReaped, true)
  assert.equal(result.cleanup.temporaryRootRemoved, true)
  canRemovePayload = true
  assert.equal(result.identityBefore['apps/desktop/out/renderer/' + file], digest, 'The real App must load the exact compiled renderer.')

  if (expectedFailure) {
    assert.equal(code, 1, label)
    assert.equal(result.passed, false, label)
    assert.equal(result.failure.phase, 'collaboration-second-process-original-owners')
    assert.match(result.failure.stack, /^AssertionError[\s\S]*browser-collaboration-probe-scenario\.mjs:/u)
    assert.match(result.failure.message, expectedFailure)
  } else {
    assert.equal(code, 0, result.failure?.message)
    assert.equal(result.passed, true, label)
    assert.equal(result.completeGate, true)
    assert.equal(result.collaboration.cases.length, 2)
    assert.ok(result.collaboration.cases.every(value => value.passed))
    assert.equal(result.collaboration.missingCondition.confirmed, true)
  }
}

let payload
try {
  assert.equal(await run('desktop-build', 'pnpm',
    ['--config.enable-pre-post-scripts=true', '--filter', '@agentmux/desktop', 'build'],
    { NODE_OPTIONS: process.env.NODE_OPTIONS }), 0, 'See desktop-build.log.')
  assertCurrentSource()
  payload = await mkdtemp(join(tmpdir(), 'amux-browser-payload-'))
  await copyRuntimePayload(await inspectRuntimeApplicationPayload(root), payload, { commit: candidate, tree: receipt.tree })
  const renderer = join(payload, 'out/renderer'), releasePath = join(renderer, 'release.json')
  const releaseBytes = await readFile(releasePath)
  const release = JSON.parse(releaseBytes)
  const matches = []
  for (const file of Object.keys(release.files).filter(name => name.startsWith('assets/') && name.endsWith('.js'))) {
    const bytes = await readFile(join(renderer, file), 'utf8')
    if (bytes.includes('function partializeAppState')) matches.push({ file, bytes })
  }
  assert.equal(matches.length, 1, 'The normal build must publish one Workbench Renderer bundle.')
  const { file, bytes } = matches[0]
  const bundlePath = join(renderer, file), original = sha(bytes)
  assert.equal(release.files[file], original)
  const anchor = /const state\d* = \{ \.\.\.current\d*, \.\.\.persisted \};/gu
  assert.equal([...bytes.matchAll(anchor)].length, 1, 'The actual Workbench hydration join must occur exactly once.')
  receipt.renderer = { release: release.id, file, original, restored: false, mutations: [] }
  await restart('ordinary-restart', payload, file, original)
  const mutations = [
    { id: 'draft', injection: 'browserOpinionDrafts: {}',
      assertion: /Original draft and exact processed image survive normal quit/u },
    { id: 'input', injection: 'agentSteerQueues: Object.fromEntries(Object.entries(persisted?.agentSteerQueues ?? {}).map(([sid, entries]) => [sid, entries.map(entry => entry.browserInput ? {...entry, operationId: crypto.randomUUID()} : entry)]))',
      assertion: /The second process keeps the exact original queued input identity/u }
  ]
  try {
    for (const { id, injection, assertion } of mutations) {
      const served = bytes.replace(anchor, join => join.replace(' };', ', ' + injection + ' };'))
      const digest = sha(served)
      assert.notEqual(digest, original)
      await writeFile(bundlePath, served)
      const changedRelease = rendererRelease(release.identity, { ...release.files, [file]: digest })
      await writeFile(releasePath, JSON.stringify(changedRelease))
      await restart('join-' + id, payload, file, digest, assertion)
      receipt.renderer.mutations.push({ id, digest, result: 'owning-assertion-red' })
    }
  } finally {
    await writeFile(bundlePath, bytes)
    await writeFile(releasePath, releaseBytes)
    receipt.renderer.restored = true
  }
  await restart('join-restored', payload, file, original)
  assertCurrentSource()
  receipt.passed = true
} catch (error) {
  receipt.failure = error.stack ?? String(error)
} finally {
  receipt.payloadRemoved = false
  if (payload && canRemovePayload) {
    try { await rm(payload, { recursive: true }); receipt.payloadRemoved = true }
    catch (error) { receipt.cleanupFailure = error.message }
  }
  if (payload && !receipt.payloadRemoved) {
    receipt.retainedPayload = payload
    receipt.passed = false
  }
  await writeFile(join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
}
process.stdout.write(JSON.stringify({ passed: receipt.passed, evidence, failure: receipt.failure }) + '\n')
process.exitCode = receipt.passed ? 0 : 1
