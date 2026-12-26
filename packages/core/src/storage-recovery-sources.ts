import { parseOriginalCreationIdentity } from './agent-creation-authority.js'
import { readProtectedIdentityFile } from './immutable-identity-file.js'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { watch } from 'node:fs'
import { lstat, mkdir, readFile, readdir } from 'node:fs/promises'
import { AgentMuxFileAgentSessionStore } from './agent-session-store.js'
import { inlineSnapshotRevision } from './session-tier-recovery.js'
import { canonicalSessionFile, readCurrentSessionDatabase, sessionDatabaseFile, sessionRuntimeAddress } from './agent-session-database.js'
import { isDeepStrictEqual } from 'node:util'
import { AgentMuxError } from './errors.js'
import type { RecoveryInputSelector, RecoveryRestoreMember } from './storage-snapshot.js'
import { sessionSource, snapshotRecoveryFile, snapshotRecoverySqlite, hashRecoveryFile, directoryRevision, recoveryDirectorySource, watchRecoveryPaths, recoveryDigest, recoveryFileRevision, recoverySourceCapture, stamp, type RecoveryCaptureMember, type RecoveryGap, type RecoverySource, type RecoverySourceMember } from './storage-snapshot.js'

/** Exact file contribution from its composing owner, without a second business parser. */
export function recoveryFileSource(id: string, path: string, format: 'file' | 'sqlite' = 'file'): RecoverySource {
  return { id, ownedPaths: [path], async capture(directory) {
    const file = join(directory, 'original')
    try { if (format === 'sqlite') await snapshotRecoverySqlite(path, file); else await snapshotRecoveryFile(path, file); const attributes = await lstat(file)
      return { revision: String(attributes.size) + ':' + attributes.mtimeMs, members: [{ id: 'original', file, target: path, kind: 'file', capturedAt: Date.now() }], gaps: [] }
    } catch (error) { return { revision: 'unavailable', members: [], gaps: [{ sourceId: id, code: (error as NodeJS.ErrnoException).code ?? 'RECOVERY_SOURCE_UNAVAILABLE' }] } }
  }, subscribe(changed, unavailable) {
    const watcher = watch(dirname(path), (_event, name) => { if (name && String(name) === basename(path)) changed() })
    watcher.on('error', error => { unavailable?.({ sourceId: id, code: (error as NodeJS.ErrnoException).code ?? 'RECOVERY_WATCH_UNAVAILABLE' }); changed() })
    return () => watcher.close()
  } }
}

/** The semantic owner contributes only its own state namespace, excluding ctxmux and recovery storage. */
export function semanticRecoverySource(directory: string, recoveryDirectory: string, ownedPaths: readonly string[],
  runtimeId: string, expectedSignerPublicKey?: string | (() => string | undefined)): RecoverySource {
  const authorityRoots = ['agent-creation-trusted-sources', 'agent-message-trusted-sources'].map(name => resolve(directory, name))
  const authorityFile = (target: string) => authorityRoots.some(root => resolve(target) === root || resolve(target).startsWith(root + '/'))
  const signerFile = (target: string) => /^agent-creation-identity\.json(?:\.original)?$/u.test(basename(target))
  const matchesSigner = async (file: string) => {
    const bytes = await readProtectedIdentityFile(file, 16_384)
    const signer = bytes === null ? null : parseOriginalCreationIdentity(bytes)
    const expected = typeof expectedSignerPublicKey === 'function' ? expectedSignerPublicKey() : expectedSignerPublicKey
    return signer?.runtimeId === runtimeId && (!expected || signer.publicKey === expected)
  }
  const owns = (path: string) => ownedPaths.some(target => path === target || path.startsWith(target + '/'))
  const source = recoveryDirectorySource('core.semantic', directory, { restoreInertFiles: true, watchPaths: ownedPaths, exclude: path => {
    const selected = ownedPaths.some(target => path === target || path.startsWith(target + '/') || target.startsWith(path + '/'))
    return path !== directory && !selected || path === recoveryDirectory || path.startsWith(recoveryDirectory + '/') ||
      /(?:\.lock|\.identity-candidate|\.recovery-candidate)$/u.test(path)
  } })
  return { ...source, async prepareRestore(members, output) {
    const unavailable = members.filter(member => authorityFile(member.target))
    if (unavailable.length) return { state: 'unavailable', selectors: unavailable.map(member => ({ memberId: member.id, reason: 'RECOVERY_AUTHORITY_REAPPROVAL_REQUIRED' })) }
    const retired = members.filter(member => !owns(member.target))
    if (retired.length) return { state: 'unavailable', selectors: retired.map(member => ({ memberId: member.id, reason: 'RECOVERY_OWNER_RETIRED' })) }
    for (const member of members) if (signerFile(member.target)) {
      if (!await matchesSigner(member.file))
        throw new AgentMuxError('The backing signer belongs to another original Runtime.', 'STORAGE_RECOVERY_INVALID')
    }
    await mkdir(output, { mode: 0o700 })
    const prepared = []
    for (const member of members) {
      const file = join(output, recoveryDigest(member.id)); await snapshotRecoveryFile(member.file, file)
      prepared.push({ ...member, file, sha256: (await hashRecoveryFile(file)).sha256 })
    }
    return { state: 'prepared', members: prepared }
  }, async restoreMissing(member) {
    // A backup proves historical approval, never a current permission grant.
    // Missing pins may have been deliberately revoked by their original owner.
    if (authorityFile(member.target)) throw new AgentMuxError('The original source permission needs explicit approval through its existing trust owner. The backup and healthy Agents were retained.', 'RECOVERY_AUTHORITY_REAPPROVAL_REQUIRED')
    if (!owns(member.target)) return 'conflict'
    if (signerFile(member.target)) {
      if (!await matchesSigner(member.file)) return 'conflict'
      const counterpart = member.target.endsWith('.original') ? member.target.slice(0, -9) : member.target + '.original'
      try { if ((await hashRecoveryFile(counterpart)).sha256 !== member.sha256) return 'conflict' }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    }
    return await source.restoreMissing!(member)
  } }
}

async function* retainedSessionGenerations(stateDirectory: string, storePath: string) {
  const directory = join(stateDirectory, 'recovery', 'generations')
  let names: string[]
  try { names = await readdir(directory) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error }
  for (const name of names.filter(name => /^[A-Za-z0-9_-]{1,100}\.json$/u.test(name))) {
    const path = join(directory, name), attributes = await lstat(path)
    if (!attributes.isFile() || (attributes.mode & 0o077) !== 0 || process.getuid && attributes.uid !== process.getuid())
      throw new AgentMuxError('The retained original recovery namespace is unconfirmed.', 'AGENT_SESSION_STORE_UNAVAILABLE')
    let manifest: { schema?: unknown; namespace?: unknown; sources?: Array<{ id?: string; revision?: unknown; members?: Array<{ id?: string; target?: string }> }> }
    try { manifest = JSON.parse(await readFile(path, 'utf8')) } catch { throw new AgentMuxError('The retained original recovery namespace is unreadable.', 'AGENT_SESSION_STORE_UNAVAILABLE') }
    if (manifest.schema !== 'agentmux.recovery-generation.v1' || !Array.isArray(manifest.sources)) throw new AgentMuxError('The retained original recovery namespace is unconfirmed.', 'AGENT_SESSION_STORE_UNAVAILABLE')
    const source = manifest.sources.find(source => source.id === sessionSource && source.members?.some(member => member.id === 'database' && member.target === storePath))
    if (source) yield { generationId: name.slice(0, -5), namespace: manifest.namespace, incarnation: source.revision }
  }
}

export async function retainedSessionRecovery(stateDirectory: string, storePath: string): Promise<boolean> {
  for await (const _ of retainedSessionGenerations(stateDirectory, storePath)) return true
  return false
}

export async function retainedSessionRuntimeAddress(stateDirectory: string, storePath: string, incarnation: string) {
  const addresses = new Map<string, string[]>()
  for await (const generation of retainedSessionGenerations(stateDirectory, storePath)) {
    if (generation.incarnation === incarnation && typeof generation.namespace === 'string' && /^[A-Za-z0-9_-]{1,256}$/u.test(generation.namespace)) {
      const matching = addresses.get(generation.namespace) ?? []
      matching.push(generation.generationId)
      addresses.set(generation.namespace, matching)
    }
  }
  if (addresses.size !== 1) return null
  const [runtimeId, generationIds] = addresses.entries().next().value!
  return { runtimeId, generationIds }
}

function sessionSidecars(path: string): string[] {
  const canonical = canonicalSessionFile(path)
  return (canonical ? [path, canonical] : [path]).flatMap(database => [database + '-wal', database + '-journal'])
}

/** A main file and its journals can signal a later write without certifying a reusable version. */
async function sessionRecoveryRevision(store: AgentMuxFileAgentSessionStore, sidecars: readonly string[]) {
  const path = store.path
  try {
    const logical = await lstat(path, { bigint: true }), database = await sessionDatabaseFile(path)
    const alias = database === path ? null : [logical.dev, logical.ino, logical.ctimeNs].join(':')
    if (alias === null ? !logical.isFile() : !logical.isSymbolicLink()) return
    const physical = alias === null ? logical : await lstat(database, { bigint: true })
    if (!physical.isFile()) return
    const primary = path + '.sqlite-identity', original = primary + '.original'
    const companions = await Promise.all(sidecars.map(async target => {
      try { return stamp(await lstat(target, { bigint: true })) }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
    }))
    const [databaseVersion, primaryVersion, originalVersion, incarnation, custody] = await Promise.all([
      companions.some(Boolean) ? undefined : store.recoveryDatabaseRevision().catch(error => {
        if (error?.code !== 'AGENT_SESSION_STORE_BUSY') throw error
        return undefined
      }),
      recoveryFileRevision(primary), recoveryFileRevision(original),
      readProtectedIdentityFile(primary, 256), readProtectedIdentityFile(original, 256)
    ])
    if (!incarnation || incarnation !== custody || !/^[A-Za-z0-9_-]+$/u.test(incarnation)) return
    const owner = { database, alias, dev: physical.dev, ino: physical.ino, primaryVersion, originalVersion, incarnation }
    const version = databaseVersion && primaryVersion && originalVersion
      ? recoveryDigest(JSON.stringify([database, alias, databaseVersion, primaryVersion, originalVersion, incarnation])) : undefined
    return { owner, version, observed: [stamp(physical), ...companions] }
  } catch {
    // Still let the Store take and verify the original SQLite snapshot.
    return undefined
  }
}

/** Explicitly selected original Session owner; SQLite capture is implemented under its stable lock. */
export function sessionRecoverySource(store: AgentMuxFileAgentSessionStore, offlineRuntimeId?: string): RecoverySource {
  const targets = [store.path, store.path + '.sqlite-identity', store.path + '.sqlite-identity.original']
  const sidecars = sessionSidecars(store.path)
  const members = [
    { id: 'database', target: targets[0]!, kind: 'session-database' },
    { id: 'incarnation', target: targets[1]!, kind: 'file' },
    { id: 'incarnation-original', target: targets[2]!, kind: 'file' }
  ] as const
  const previewInput = async (file: string, selector: RecoveryInputSelector) => {
    const original = new AgentMuxFileAgentSessionStore(file)
    const [before, current] = await Promise.all([original.readHistorySource(selector.agentSessionId), store.readHistorySource(selector.agentSessionId)])
    const binding = (value: typeof before) => value && ({ hostId: value.hostId, providerId: value.history?.providerId,
      workspacePath: value.history?.workspacePath, nativeHandle: value.history?.nativeHandle })
    if (!before || !current || !isDeepStrictEqual(binding(before), binding(current)) || await store.readRecordDeletion(selector.agentSessionId)) throw new AgentMuxError('The retained input belongs to another original Session binding or deleted record.', 'STORAGE_RECOVERY_INVALID')
    const input = await original.readPromptAdmission(selector.agentSessionId, { runId: selector.runId }, selector.submissionId)
    if (!input) throw new AgentMuxError('The selected original input evidence is unavailable.', 'STORAGE_RECOVERY_INVALID')
    return await store.previewRecoveryPromptAdmission(input)
  }
  return { id: sessionSource, ownedPaths: targets, async capture(directory) {
    const before = await sessionRecoveryRevision(store, sidecars)
    const cut = await store.captureRecovery(directory)
    const after = await sessionRecoveryRevision(store, sidecars)
    if (before && after && before.owner.incarnation === cut.revision && isDeepStrictEqual(before.owner, after.owner)) {
      if (before.version === after.version && isDeepStrictEqual(before.observed, after.observed)) {
        if (before.version) for (const member of cut.members) member.revision = before.version
        return cut
      }
      // A verified cut remains complete at its own instant. Check the live
      // SQLite identity too: an in-place replacement may keep the same inode.
      const current = await readCurrentSessionDatabase(store.path, { readOnly: true }).catch(() => null)
      try {
        if (current?.prepare('SELECT incarnation FROM identity').get()?.incarnation === cut.revision)
          return { ...cut, recapture: true }
      } finally { current?.close() }
    }
    cut.gaps.push({ sourceId: sessionSource, code: 'RECOVERY_SOURCE_CHANGED' })
    return cut
  }, async captureIncremental(directory, reuseFile, automatic) {
    if (automatic) {
      const before = await sessionRecoveryRevision(store, sidecars)
      if (before?.version) {
        try {
          const reused: RecoveryCaptureMember[] = []
          for (const member of members) {
            const retained = await reuseFile(member, before.version)
            if (!retained) break
            reused.push({ ...member, ...retained, revision: before.version })
          }
          if (reused.length === members.length && before.version === (await sessionRecoveryRevision(store, sidecars))?.version)
            return { revision: before.owner.incarnation, members: reused, gaps: [] }
        } catch {
          // A missing or corrupt Recovery object cannot authorize reuse.
          // Reassess coverage through the original SQLite owner.
        }
      }
    }
    return await this.capture(directory, automatic)
  },
    confirmProviderCoverage: (originalDatabase, retainedDatabase, sessionIds) =>
      store.confirmProviderRecoveryBindings(originalDatabase, retainedDatabase, sessionIds).catch(() => false),
    prepareRestore: async (members, directory) => {
      await mkdir(directory, { mode: 0o700 })
      const database = members.find(member => member.id === 'database')
      let prepared: Awaited<ReturnType<typeof store.prepareRecoveryRestore>> | undefined
      if (database) {
        const { DatabaseSync } = await import('node:sqlite'), db = new DatabaseSync(database.file, { readOnly: true })
        let incarnation: string
        try {
          incarnation = String(db.prepare('SELECT incarnation FROM identity').get()?.incarnation ?? '')
          // An offline import inherits the manifest namespace. Check the
          // database itself even when no live marker or witness survived.
          const origin = offlineRuntimeId && sessionRuntimeAddress(db)
          if (origin && origin.runtimeId !== offlineRuntimeId)
            throw new AgentMuxError('The selected Session backup belongs to a different Runtime.', 'STORAGE_RECOVERY_INVALID')
        } finally { db.close() }
        try {
          prepared = await store.prepareRecoveryRestore({ sourcePath: database.file, stagingPath: join(directory, 'session'), operationId: database.operationId, expectedIncarnation: incarnation })
        } catch (error) {
          if (!(error instanceof AgentMuxError) || error.code !== 'AGENT_CONVERSATION_VERSION_UNAVAILABLE') throw error
          return { state: 'unavailable', selectors: [{ memberId: database.id, reason: 'RECOVERY_SESSION_COLD_SEGMENT_UNAVAILABLE' }] }
        }
        if (prepared.state === 'unavailable') return { state: 'unavailable', selectors: prepared.selectors.map(selector => ({ agentSessionId: selector.agentSessionId, reason: selector.reason })) }
      }
      const result = []
      for (const member of members) {
        const file = member.id === 'database' && prepared?.state === 'prepared' ? prepared.file : join(directory, recoveryDigest(member.id))
        if (member.id !== 'database') await snapshotRecoveryFile(member.file, file)
        const { sha256 } = await hashRecoveryFile(file)
        result.push({ ...member, file, sha256, ...(member.id === 'database' ? { revision: inlineSnapshotRevision(sha256) } : {}) })
      }
      return { state: 'prepared', members: result, ...(prepared?.state === 'prepared' ? { metadata: { heldInitialInputs: prepared.heldInitialInputs, heldFutureIntents: prepared.heldFutureIntents } } : {}) }
    },
    previewInput: async (file, selector) => { const { current, next } = await previewInput(file, selector); return { baselineHash: recoveryDigest(JSON.stringify(current)), resultHash: recoveryDigest(JSON.stringify(next)) } },
    restoreInput: async (file, selector, baselineHash, resultHash) => {
      const { current, next } = await previewInput(file, selector)
      if (recoveryDigest(JSON.stringify(next)) !== resultHash || ![baselineHash, resultHash].includes(recoveryDigest(JSON.stringify(current)))) throw new AgentMuxError('The exact original input changed after preflight. Reinspect this operation.', 'STALE_AGENT_SESSION')
      // Even an equal record reconfirms the original Store transaction and durable ACK.
      await store.settlePromptAdmission(current, next)
    },
    restoreMissing: member => store.restoreRecoveryMember(member), subscribe: (changed, unavailable) => {
      const stop = store.observeDurableChanges(changed)
      let watcher: ReturnType<typeof watch>
      const database = canonicalSessionFile(store.path)
      const names = new Set([...targets, ...sidecars, ...(database ? [database] : [])].map(path => basename(path)))
      const walPaths = new Map(sidecars.filter(path => path.endsWith('-wal')).map(path => [basename(path), path]))
      const walWatches = new Map<string, ReturnType<typeof watch>>()
      const watchIssue = (error: unknown) => {
        unavailable?.({ sourceId: sessionSource, code: (error as NodeJS.ErrnoException).code ?? 'RECOVERY_WATCH_UNAVAILABLE' })
        changed()
      }
      const refreshWalWatch = (path: string) => {
        walWatches.get(path)?.close()
        walWatches.delete(path)
        try {
          const wal = watch(path, (event) => {
            if (walWatches.get(path) !== wal) return
            if (event === 'rename') refreshWalWatch(path)
            changed()
          })
          walWatches.set(path, wal)
          wal.on('error', error => {
            if (walWatches.get(path) !== wal) return
            wal.close()
            walWatches.delete(path)
            watchIssue(error)
          })
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') watchIssue(error) }
      }
      try {
        watcher = watch(dirname(store.path), (event, name) => {
          if (!name || !names.has(String(name))) return
          const wal = walPaths.get(String(name))
          if (wal && (event === 'rename' || !walWatches.has(wal))) refreshWalWatch(wal)
          changed()
        })
        watcher.on('error', watchIssue)
        // macOS directory watchers report WAL creation/removal, but appends
        // to a long-lived WAL require watching that exact file as well.
        for (const path of walPaths.values()) refreshWalWatch(path)
      }
      catch (error) { stop(); throw error }
      return () => { stop(); watcher.close(); for (const wal of walWatches.values()) wal.close(); walWatches.clear() }
    } }
}

/** A source set is composed by the same Client that owns these durable namespaces. */
export function coreJournalRecoverySource(id: string, paths: readonly string[]): RecoverySource {
  const directorySources = paths.map((path, index) => recoveryDirectorySource(id + ':' + index, path))
  return { id, ownedPaths: paths,
    subscribe(changed, unavailable) { return watchRecoveryPaths(id, paths, changed, unavailable) },
    ...recoverySourceCapture(async (directory, reuseFile, automatic) => {
      const members: RecoveryCaptureMember[] = [], gaps: RecoveryGap[] = []
      for (let index = 0; index < directorySources.length; index++) {
        const source = directorySources[index]!, output = join(directory, String(index)), prefix = `${index}/`
        // Missing optional owner namespaces are explicit not-created coverage,
        // rather than empty snapshots masquerading as retained originals.
        try { await lstat(paths[index]!) } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') { gaps.push({ sourceId: id, memberId: String(index), code: 'RECOVERY_OWNER_NOT_CREATED' }); continue }
          throw error
        }
        const capture = reuseFile && source.captureIncremental
          ? await source.captureIncremental(output, (member, revision) => reuseFile({ ...member, id: prefix + member.id }, revision), automatic)
          : await source.capture(output)
        for (const member of capture.members) members.push({ ...member, id: prefix + member.id })
        gaps.push(...capture.gaps.map(gap => ({ ...gap, sourceId: id })))
      }
      return { revision: directoryRevision(members), members, gaps }
    })
  }
}

/** Retained legacy originals are evidence, never a second live catalog. */
export function legacySessionRecoverySource(storePath: string): RecoverySource {
  const id = 'core.session-originals'
  return { id, async capture(directory) {
    const prefix = basename(storePath) + '.original-', members: RecoverySourceMember[] = []
    for (const name of await readdir(dirname(storePath))) if (name.startsWith(prefix) && /^[a-f0-9]{64}$/u.test(name.slice(prefix.length))) {
      const target = join(dirname(storePath), name), file = join(directory, name.slice(prefix.length))
      await snapshotRecoveryFile(target, file)
      if ((await hashRecoveryFile(file)).sha256 !== name.slice(prefix.length)) throw new Error('The original Session import archive changed.')
      members.push({ id: name, target, file, kind: 'file', capturedAt: Date.now() })
    }
    return { revision: recoveryDigest(JSON.stringify(members.map(member => member.id))), members, gaps: [] }
  } }
}
