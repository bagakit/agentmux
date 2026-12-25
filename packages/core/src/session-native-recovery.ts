import { createHash } from 'node:crypto'
import { lstat, realpath, statfs, type FileHandle } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { BUILT_IN_AGENT_PROVIDERS, type AgentProvider } from './agent-provider.js'
import { writeNewCliFile, type CliByteWriter } from './cli-atomic-file.js'
import { AgentMuxError } from './errors.js'
import { openPrivateFile } from './session-archive.js'
import { syncDatabasePath } from './sqlite-commit-confirmation.js'

function invalid(reason: string): never {
  throw new AgentMuxError(reason, 'STORAGE_RECOVERY_INVALID')
}
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
function decode(data: Buffer) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)) as unknown }
  catch { invalid('Invalid UTF-8 or JSON in the original history.') }
}
async function stable<T>(path: string, read: (file: FileHandle) => Promise<T>) {
  const file = await openPrivateFile(path)
  try {
    const before = await file.stat({ bigint: true })
    if (before.nlink !== 1n) invalid('Use an original file without aliases.')
    const result = await read(file)
    const after = await lstat(path, { bigint: true })
    if (before.dev !== after.dev || before.ino !== after.ino || before.ctimeNs !== after.ctimeNs)
      invalid('The original file changed. Repeat the preview.')
    return result
  } finally { await file.close() }
}

// Extract only the historical locator. Never deserialize old credentials into
// a live store, construct an executable Session or infer a missing Run.
async function legacy(original: string, session: string, run?: string) {
  if (!isAbsolute(original) || !session || run === '' || run === 'self') invalid('Specify the absolute original path and exact identifiers.')
  return stable(original, async file => {
    if ((await file.stat()).size > 64 * 1024 ** 2) invalid('Legacy index exceeds 64 MiB.')
    const data = await file.readFile(), indexSha256 = sha(data)
    if (basename(original) !== 'agent-sessions.json.original-' + indexSha256) invalid('Original index digest mismatch.')
    const index = decode(data)
    if (!object(index) || index.version !== 5 || !Array.isArray(index.sessions) || !Array.isArray(index.retiredAgentSessions))
      invalid('Unsupported legacy Session index.')
    const matching = (v: unknown) => object(v) && v.agentSessionId === session
    const active = index.sessions.filter(matching), retired = index.retiredAgentSessions.filter(matching)
    const row: unknown = active[0] ?? retired[0]
    if (active.length + retired.length !== 1 || !object(row) || row.hostId !== 'local' ||
        !object(row.run) || typeof row.run.runId !== 'string' || !row.run.runId ||
        run !== undefined && row.run.runId !== run || active.length && row.kind !== 'agent')
      invalid('Select exactly one original local Agent Session and its recorded Run.')
    const origin = { session, run: row.run.runId, indexSha256, state: active.length ? 'active' : 'retired' }
    const history = active.length ? row : row.history
    if (run === undefined) return { origin }
    if (!object(history) || !object(history.nativeHandle) || typeof history.workspacePath !== 'string')
      invalid('No original native history locator was saved.')
    const { kind, providerId, sessionId, transcriptPath } = history.nativeHandle
    const provider = BUILT_IN_AGENT_PROVIDERS.find(p => p.id === providerId)
    if (kind !== 'provider' || !provider?.archivedHistory || !provider.checkOriginalSession || providerId !== history.providerId ||
        typeof sessionId !== 'string' || !sessionId || typeof transcriptPath !== 'string')
      invalid('Unsupported or incomplete original native history locator.')
    const probe = await provider.checkOriginalSession({ source: { providerId: provider.id, nativeSessionId: sessionId },
      workspacePath: history.workspacePath, env: process.env, signal: new AbortController().signal, transcriptPath })
    if (probe !== 'not-found-with-gzip-sibling') invalid('Original native history check returned ' + probe + '. Keep the original files.')
    const path = join(await realpath(dirname(transcriptPath)), basename(transcriptPath) + '.gz')
    return { origin, source: { path, archive: provider.archivedHistory, sessionId, providerId: provider.id } }
  })
}

type Archive = NonNullable<AgentProvider['archivedHistory']>
async function inspect(file: FileHandle, archive: Archive, sessionId: string, write?: CliByteWriter, limit = 8 * 1024 ** 3) {
  const content = createHash('sha256'), compressed = createHash('sha256')
  let records = 0, identified = 0, bytes = 0
  // Keep only one logical line. A chunk may split an arbitrary UTF-8 character.
  const parts: Buffer[] = []
  let length = 0
  function line() {
    const record = decode(Buffer.concat(parts, length))
    if (!object(record)) invalid('Invalid native history record.')
    const id = archive.identity(record)
    if (id !== undefined) {
      if (id !== sessionId) invalid('Native identity mismatch in the compressed history.')
      identified++
    }
    records++
    parts.length = length = 0
  }
  const input = file.createReadStream({ autoClose: false, start: 0 })
  await pipeline(input, async function* (source) {
    for await (const chunk of source) { compressed.update(chunk); yield chunk }
  }, createGunzip(), async source => {
    for await (const chunk of source as AsyncIterable<Buffer>) {
      bytes += chunk.length
      if (bytes > limit) invalid('Native history exceeds the recovery size limit.')
      content.update(chunk)
      for (let start = 0; start < chunk.length;) {
        const at = chunk.indexOf(10, start), end = at < 0 ? chunk.length : at
        length += end - start
        if (length > 32 * 1024 ** 2) invalid('Native record exceeds 32 MiB.')
        parts.push(chunk.subarray(start, end))
        if (at >= 0) line()
        start = end + 1
      }
      if (write) await write(chunk)
    }
  })
  if (length) line()
  if (!identified) invalid('No native identity in the compressed history.')
  return { bytes, records, identified, sha256: content.digest('hex'), gzipSha256: compressed.digest('hex') }
}

async function destination(output: string, roots: readonly string[], bytes: number) {
  if (!isAbsolute(output)) invalid('Use an absolute output directory.')
  const parent = await realpath(output), stat = await lstat(parent)
  if (parent !== output || !stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o077)
    invalid('Use the canonical path of a private directory owned by the local user.')
  for (const root of roots) {
    const child = relative(await realpath(root).catch(error => { if (error.code !== 'ENOENT') throw error; return root }), parent)
    if (child !== '..' && !child.startsWith('..' + sep)) invalid('Choose a directory outside state and native storage.')
  }
  const space = await statfs(parent)
  if (space.bavail * space.bsize < bytes + 64 * 1024 ** 2) invalid('Allow the recovered size plus 64 MiB of free space.')
  return parent
}

export async function recoverSessionHistory(original: string, session: string, run?: string, output?: string, confirm?: string) {
  if ((output === undefined) !== (confirm === undefined)) invalid('Preview first, then supply both --output and --confirm.')
  if (run === undefined && output !== undefined) invalid('Confirm the original Run before recovery.')
  const { origin, source } = await legacy(original, session, run)
  const scope = { scope: 'history-only', completeness: 'unknown', resumable: false }
  if (!source) return { ...origin, ...scope, recovered: false, checked: 'index' }
  const { path, archive, sessionId, providerId } = source
  const facts = await stable(path, file => inspect(file, archive, sessionId))
  const proof = { ...origin, providerId, ...facts }
  const fingerprint = sha(JSON.stringify(proof))
  const receipt = { ...proof, fingerprint, ...scope, checked: 'native' }
  if (output === undefined) return { ...receipt, recovered: false }
  if (confirm !== fingerprint) invalid('The confirmed history differs from this preview. Review the original again.')
  const parent = await destination(output, [dirname(original), ...archive.roots(process.env)], facts.bytes)
  const result = await writeNewCliFile(join(parent, fingerprint + '.recovered.jsonl'), async write => {
    const verified = await stable(path, file => inspect(file, archive, sessionId, write, facts.bytes))
    if (verified.sha256 !== facts.sha256 || verified.gzipSha256 !== facts.gzipSha256 ||
        (await legacy(original, session, run)).origin.indexSha256 !== origin.indexSha256) invalid('The source changed before publication.')
  })
  await syncDatabasePath(parent)
  return { ...receipt, recovered: true, path: result.path }
}
