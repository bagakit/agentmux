import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { canonicalInstallPath } from './package-identity.mjs'

const receiptSchema = 'agentmux.cold-runtime-repair.v1'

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

// Both entries are immutable. A partial result is distinguishable from the
// previously synced original intent and never authorizes another cutover.
async function publish(path, receipt) {
  const handle = await open(path, 'wx', 0o600)
  try {
    await handle.writeFile(JSON.stringify(receipt) + '\n')
    await handle.sync()
  } finally { await handle.close() }
  await syncDirectory(dirname(path))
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
  catch { return { operationId, reviewPath, status: 'unknown', issue: 'The original Runtime repair intent could not be confirmed.' } }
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

/** Same-App cold repair through the original installer and reviewed state exchange. */
export async function repairInstalledRuntime(reviewFile, operationId, { homeDirectory = homedir(), install } = {}) {
  const { reviewPath, operations, directory } = await operationPath(reviewFile, operationId)
  const text = await readFile(reviewPath, 'utf8')
  const { outgoingArtifact, coldConversion } = JSON.parse(text)
  assert(typeof outgoingArtifact === 'string' && outgoingArtifact.length > 0 &&
    coldConversion?.schema === 'agentmux.cold-runtime-conversion.v1',
    'Choose an original cold Runtime conversion review with its outgoing artifact.')
  const original = {
    schema: receiptSchema, operationId, reviewPath, reviewDigest: createHash('sha256').update(text).digest('hex'),
    sourceManifest: coldConversion.source?.manifestSha256, candidateManifest: coldConversion.target?.manifestSha256
  }
  await mkdir(operations, { recursive: true, mode: 0o700 })
  await confirmPrivateDirectory(operations)
  try { await mkdir(directory, { mode: 0o700 }) }
  catch (error) {
    if (error.code === 'EEXIST') throw Error('This Runtime repair operation already exists. Inspect its original receipt.')
    throw error
  }
  await syncDirectory(dirname(operations))
  await syncDirectory(operations)
  await publish(join(directory, 'original.json'), original)

  let transaction, failure
  try {
    const apply = install ?? (await import('./package-macos.mjs')).installApplication
    transaction = await apply(canonicalInstallPath(homeDirectory), {
      homeDirectory, intent: 'full', coldRuntime: false, reviewedRuntime: { path: reviewPath, text }
    })
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error))
    transaction = error?.transaction
  }
  const result = {
    operationId, reviewDigest: original.reviewDigest, status: 'settled',
    native: transaction?.native ?? { status: 'unknown' },
    ui: { status: transaction?.ui?.status ?? 'unknown' },
    ...(failure ? { issue: failure.message } : {})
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

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [action, operationId, reviewFile, ...rest] = process.argv.slice(2)
    assert(reviewFile && rest.length === 0 && (action === 'apply' || action === 'inspect'),
      'Usage: repair-installed-runtime.mjs apply|inspect OPERATION_ID REVIEW_FILE')
    const result = await (action === 'apply' ? repairInstalledRuntime : inspectInstalledRuntimeRepair)(reviewFile, operationId)
    process.stdout.write(JSON.stringify({ ok: true, result }) + '\n')
  } catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: error.message, receipt: error.receipt }) + '\n')
    process.exitCode = 1
  }
}
