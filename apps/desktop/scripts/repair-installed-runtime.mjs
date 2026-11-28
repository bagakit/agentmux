import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, mkdtemp, open, readFile, realpath, rm, rmdir, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { canonicalInstallPath, knownApplicationPaths } from './package-identity.mjs'
import { installApplication } from './package-macos.mjs'

const receiptSchema = 'agentmux.cold-runtime-repair.v1'
const recoveryContext = {
  'relaunch-original-app': 'Reopening the original App could not be confirmed.',
  'observe-original-workbench': 'The reopened workbench could not be verified.'
}

async function operationPath(reviewFile, operationId) {
  assert(typeof operationId === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/u.test(operationId),
    'Choose an original Runtime repair operation ID.')
  const path = resolve(reviewFile)
  const reviewPath = join(await realpath(dirname(path)), basename(path))
  const operations = join(dirname(reviewPath), '.agentmux-runtime-repairs')
  return { reviewPath, operations, directory: join(operations, operationId) }
}

async function confirmPrivateDirectory(path) {
  const stat = await lstat(path)
  assert(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077),
    'The original Runtime repair directory is unavailable to its owner.')
}

async function syncDirectory(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try { await handle.sync() } finally { await handle.close() }
}

// Publish only a complete entry; linking grants one caller the original claim.
async function publish(path, receipt) {
  const directory = dirname(path)
  const staging = await mkdtemp(join(directory, '.receipt-'))
  try {
    const temporary = join(staging, 'entry')
    const handle = await open(temporary, 'wx', 0o600)
    try {
      await handle.writeFile(JSON.stringify(receipt) + '\n')
      await handle.sync()
    } finally { await handle.close() }
    await link(temporary, path)
    await syncDirectory(directory)
  } finally { await rm(staging, { recursive: true }) }
}

async function readReceipt(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try { return JSON.parse(await handle.readFile('utf8')) } finally { await handle.close() }
}

/** Query the original operation without reading the review again or accessing Native. */
export async function inspectInstalledRuntimeRepair(reviewFile, operationId) {
  const { reviewPath, operations, directory } = await operationPath(reviewFile, operationId)
  try { await confirmPrivateDirectory(operations); await confirmPrivateDirectory(directory) }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
  let original
  try { original = await readReceipt(join(directory, 'original.json')) }
  catch (error) {
    if (error.code === 'ENOENT') {
      const hasResult = await lstat(join(directory, 'result.json')).then(() => true, cause => {
        if (cause.code === 'ENOENT') return false
        throw cause
      })
      if (!hasResult) return null
    }
    return { operationId, reviewPath, status: 'unknown', issue: 'The original Runtime repair intent could not be confirmed.' }
  }
  assert(original?.schema === receiptSchema && original.operationId === operationId && original.reviewPath === reviewPath,
    'This receipt belongs to a different original Runtime repair.')
  try {
    const result = await readReceipt(join(directory, 'result.json'))
    assert(result.operationId === operationId && result.reviewDigest === original.reviewDigest && result.status === 'settled' &&
      ['committed', 'unchanged', 'unknown'].includes(result.native?.status) &&
      ['committed', 'restored', 'not-started', 'unknown'].includes(result.ui?.status),
      'The result does not match the original Runtime repair.')
    return { ...original, ...result }
  } catch (error) {
    return { ...original, status: 'unknown', issue: error.code === 'ENOENT'
      ? 'The original Runtime repair has no confirmed result yet.' : 'The original Runtime repair result could not be confirmed.' }
  }
}

export async function readInstalledRuntimeReview(reviewFile) {
  const path = await realpath(resolve(reviewFile))
  const text = await readFile(path, 'utf8')
  const { outgoingArtifact, coldConversion } = JSON.parse(text)
  const nativeSource = coldConversion?.source?.verifier === 'ctxmux.convert-state'
  assert((nativeSource ? outgoingArtifact === undefined : typeof outgoingArtifact === 'string' && outgoingArtifact.length > 0) &&
    coldConversion?.schema === 'agentmux.cold-runtime-conversion.v1',
    'Choose an original cold Runtime conversion review with its outgoing artifact.')
  return { path, text, digest: createHash('sha256').update(text).digest('hex'),
    ...(!nativeSource && { outgoingArtifact: resolve(dirname(path), outgoingArtifact) }),
    conversion: { ...coldConversion, target: { ...coldConversion.target,
      stateDirectory: resolve(dirname(path), coldConversion.target.stateDirectory) } } }
}

function confirmInstallationPath(path, homeDirectory = homedir()) {
  assert(knownApplicationPaths({ homeDirectory }).some(candidate => candidate.path === path),
    'Select the currently installed AgentMux application.')
}

// The desktop worker inherits the approved running App's namespace. Reopen
// with that namespace, without inheriting its Node mode or unrelated secrets.
function desktopRuntimeEnvironment() {
  return Object.fromEntries(['HOME', 'AGENTMUX_RUNTIME_DIRECTORY', 'AGENTMUX_STATE_DIRECTORY',
    'AGENTMUX_AGENT_SESSION_STORE', 'AGENTMUX_MESSAGE_QUEUE_PATH', 'AGENTMUX_SPATIAL_STATE_STORE', 'AGENTMUX_DESKTOP_USER_DATA']
    .filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]]))
}

async function inspectRepairEligibility(installationPath) {
  confirmInstallationPath(installationPath)
  const { inspectColdRuntimeRepair } = await import('./package-runtime-upgrade.mjs')
  const result = await inspectColdRuntimeRepair(installationPath, desktopRuntimeEnvironment())
  return result ? { state: result.state, sourceSchema: result.sourceSchema, targetSchema: result.targetSchema,
    runtimeId: result.source?.runtimeId, detail: result.detail } : null
}

async function prepareRepairReview(operationId, installationPath) {
  confirmInstallationPath(installationPath)
  const { prepareColdRuntimeRepair } = await import('./package-runtime-upgrade.mjs')
  return prepareColdRuntimeRepair(installationPath, homedir(), desktopRuntimeEnvironment(), operationId)
}

async function discardPreparedReview(operationId, reviewFile, expectedDigest) {
  const { directory } = await operationPath(reviewFile, operationId)
  const { path, digest, conversion } = await readInstalledRuntimeReview(reviewFile)
  const parent = dirname(dirname(path)), review = dirname(path)
  const staged = join(parent, 'converted-' + operationId)
  assert(path === join(parent, 'repair-' + operationId, 'review.json') && digest === expectedDigest &&
    staged === conversion.target.stateDirectory, 'The cancelled review no longer identifies its private conversion.')
  await confirmPrivateDirectory(review)
  await confirmPrivateDirectory(staged)
  const operation = await lstat(directory).catch(error => { if (error.code !== 'ENOENT') throw error })
  assert(!operation, 'Inspect the original Runtime repair before discarding its conversion.')
  const { discardColdRuntimeCopy } = await import('./package-cold-runtime-conversion.mjs')
  await discardColdRuntimeCopy(staged, conversion.target.stateSha256)
  await unlink(path)
  await rmdir(review)
}

async function reviewInstalledRuntimeRepair(reviewFile, installationPath) {
  confirmInstallationPath(installationPath)
  const { digest, outgoingArtifact, conversion } = await readInstalledRuntimeReview(reviewFile)
  const { prepareRuntimeUpgrade, closeRuntimeUpgrade } = await import('./package-runtime-upgrade.mjs')
  const plan = await prepareRuntimeUpgrade(installationPath, installationPath, {
    runtimeEnvironment: desktopRuntimeEnvironment(),
    reviewedOutgoingArtifact: outgoingArtifact, coldConversion: conversion
  })
  await closeRuntimeUpgrade(plan)
  return { digest, sourceSchema: conversion.conversion.source_schema, targetSchema: conversion.conversion.destination_schema,
    runtimeId: conversion.conversion.runtime_id, originalRuns: conversion.conversion.runs }
}

/** Same-App cold repair through the original installer and reviewed state exchange. */
export async function repairInstalledRuntime(reviewFile, operationId, {
  homeDirectory = homedir(), installationPath = canonicalInstallPath(homeDirectory), expectedReviewDigest,
  runtimeEnvironment, install = installApplication, retireUnstarted = false
} = {}) {
  confirmInstallationPath(installationPath, homeDirectory)
  const { reviewPath, operations, directory } = await operationPath(reviewFile, operationId)
  let review, reviewFailure
  if (!retireUnstarted) {
    try { review = await readInstalledRuntimeReview(reviewPath) }
    catch (error) {
      if (!expectedReviewDigest) throw error
      reviewFailure = error
    }
    if (expectedReviewDigest && review?.digest !== expectedReviewDigest) {
      reviewFailure ??= new Error('The reviewed Runtime request changed after confirmation.')
    }
  }
  const original = {
    schema: receiptSchema, operationId, reviewPath, reviewDigest: expectedReviewDigest ?? review?.digest ?? null,
    ...(review && !reviewFailure ? { sourceManifest: review.conversion.source?.manifestSha256,
      candidateManifest: review.conversion.target?.manifestSha256 } : {})
  }
  await mkdir(operations, { recursive: true, mode: 0o700 })
  await confirmPrivateDirectory(operations)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await confirmPrivateDirectory(directory)
  await syncDirectory(dirname(operations))
  await syncDirectory(operations)
  try { await publish(join(directory, 'original.json'), original) }
  catch (error) {
    if (error.code === 'EEXIST') throw Error('This Runtime repair operation already exists. Inspect its original receipt.')
    throw error
  }

  let transaction, failure = reviewFailure
  if (retireUnstarted || reviewFailure) {
    transaction = { native: { status: 'unchanged' }, ui: { status: 'not-started' } }
  } else {
    try {
      transaction = await install(installationPath, {
        homeDirectory, installationPath, intent: 'full', coldRuntime: false,
        reviewedRuntime: { path: reviewPath, text: review.text }, runtimeEnvironment
      })
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error))
      transaction = error?.transaction
    }
  }
  const recoveryFailure = transaction?.ui?.recoveryFailure
  let issue = retireUnstarted ? 'The original Runtime repair was retired before the installer claimed it.' : failure?.message
  if (recoveryFailure) {
    const context = recoveryContext[recoveryFailure.stage] ?? 'Recovery of the original App could not be confirmed.'
    issue = [issue, context, recoveryFailure.reason].filter(Boolean).join(' ')
  }
  const result = {
    operationId, reviewDigest: original.reviewDigest, status: 'settled',
    native: transaction?.native ?? { status: 'unknown' },
    ui: { status: transaction?.ui?.status ?? 'unknown',
      ...(typeof transaction?.ui?.reason === 'string' ? { reason: transaction.ui.reason } : {}),
      ...(transaction?.ui?.failure ? { failure: transaction.ui.failure } : {}),
      ...(recoveryFailure ? { recoveryFailure } : {}) },
    ...(issue !== undefined ? { issue } : {})
  }
  let receipt
  try {
    await publish(join(directory, 'result.json'), result)
    receipt = { ...original, ...result, publication: 'confirmed' }
  } catch (error) {
    receipt = { ...original, ...result, publication: 'unconfirmed', publicationIssue: error.message }
  }
  if (failure) throw Object.assign(failure, { receipt })
  return receipt
}

const script = fileURLToPath(import.meta.url)

// The installer observes GUI descendants during quit. Launch through a short
// intermediary so the maintenance worker outlives that exact GUI scope.
async function launchWorker(operationId, reviewFile, installationPath, digest) {
  const worker = spawn(process.execPath, [script, 'apply-detached', operationId, reviewFile, installationPath, digest, String(process.pid)],
    { detached: true, stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
  await new Promise((accept, reject) => { worker.once('spawn', accept); worker.once('error', reject) })
  worker.unref()
  return { operationId }
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  try {
    const [action, operationId, reviewFile, ...rest] = process.argv.slice(2)
    assert(reviewFile, 'Usage: repair-installed-runtime.mjs apply|inspect OPERATION_ID REVIEW_FILE')
    let result
    if (action === 'eligibility' && rest.length === 0) result = await inspectRepairEligibility(reviewFile)
    else if (action === 'prepare' && rest.length === 0) result = await prepareRepairReview(operationId, reviewFile)
    else if (action === 'discard' && rest.length === 1) {
      await discardPreparedReview(operationId, reviewFile, rest[0])
      result = { operationId }
    } else if (action === 'retire-unstarted' && (rest.length === 1 || rest.length === 2)) {
      const [installationPath, expectedReviewDigest] = rest
      result = await repairInstalledRuntime(reviewFile, operationId, { installationPath, expectedReviewDigest, retireUnstarted: true })
    } else if (action === 'review' && rest.length === 1) result = await reviewInstalledRuntimeRepair(reviewFile, rest[0])
    else if (action === 'launch' && rest.length === 2) result = await launchWorker(operationId, reviewFile, rest[0], rest[1])
    else if (action === 'apply-detached' && rest.length === 3) {
      const [installationPath, expectedReviewDigest, parent] = rest
      while (process.ppid === Number(parent)) await delay(20)
      result = await repairInstalledRuntime(reviewFile, operationId,
        { installationPath, expectedReviewDigest, runtimeEnvironment: desktopRuntimeEnvironment() })
    } else {
      assert(rest.length === 0 && (action === 'apply' || action === 'inspect'),
        'Usage: repair-installed-runtime.mjs apply|inspect OPERATION_ID REVIEW_FILE')
      result = await (action === 'apply' ? repairInstalledRuntime : inspectInstalledRuntimeRepair)(reviewFile, operationId)
    }
    process.stdout.write(JSON.stringify({ ok: true, result }) + '\n')
  } catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: error.message, receipt: error.receipt }) + '\n')
    process.exitCode = 1
  }
}
