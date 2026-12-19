import { AgentMuxError } from './errors.js'
import { deriveObjectId } from './object-id.js'
import { pendingCapture, providerSource, recoveryDigest, sessionSource, type ProviderBindingEvidence } from './storage-snapshot.js'
import { type RecoveryManifest, type RecoveryMember, type RecoveryRetentionSource, type RecoveryRetentionReason } from './storage-recovery.js'

const partialCoverage = { sourceId: 'recovery.coverage', code: 'RECOVERY_RETAINED_PARTIAL_COVERAGE' }

export type RetainedCoverageOrigin = { generationId: string; manifestHash: string }
type Entry = { manifest: RecoveryManifest; hash: string }

function supplementalGenerationId(manifestHash: string): string {
  return deriveObjectId('storage-recovery-provider-coverage', manifestHash)
}

export function retainedProviderCoverageGap(gap: RecoveryManifest['gaps'][number]): boolean {
  return gap.sourceId === partialCoverage.sourceId && gap.code === partialCoverage.code
}

export function coverageOrigin(manifest: RecoveryManifest) {
  return manifest.retainedProviderCoverage ?? manifest.retainedSourceCoverage
}

function sourceGenerationId(hash: string) {
  return deriveObjectId('storage-recovery-source-coverage', hash)
}

export function validRetainedCoverage(manifest: RecoveryManifest): boolean {
  if (manifest.retainedSourceCoverage !== undefined) {
    const origin = manifest.retainedSourceCoverage, [source] = manifest.sources
    return !!origin && manifest.retainedProviderCoverage === undefined &&
      typeof origin.generationId === 'string' && /^[A-Za-z0-9_-]{1,100}$/u.test(origin.generationId) &&
      typeof origin.manifestHash === 'string' && /^[a-f0-9]{64}$/u.test(origin.manifestHash) &&
      manifest.generationId === sourceGenerationId(origin.manifestHash) && manifest.generationId !== origin.generationId &&
      manifest.sources.length === 1 && !!source?.id && source.id !== providerSource && source.id !== sessionSource &&
      source.members.length > 0 && source.members.every(member => member.kind === 'file') &&
      manifest.gaps.length > 0 && !manifest.gaps.some(retainedProviderCoverageGap)
  }
  const origin = manifest.retainedProviderCoverage
  if (origin === undefined) return !manifest.gaps.some(retainedProviderCoverageGap)
  return !!origin && typeof origin.generationId === 'string' && /^[A-Za-z0-9_-]{1,100}$/u.test(origin.generationId) &&
    typeof origin.manifestHash === 'string' && /^[a-f0-9]{64}$/u.test(origin.manifestHash) &&
    manifest.generationId === supplementalGenerationId(origin.manifestHash) && manifest.generationId !== origin.generationId &&
    manifest.sources.length === 1 && manifest.sources[0]?.id === providerSource && manifest.sources[0].members.length > 0 &&
    manifest.gaps.some(retainedProviderCoverageGap)
}

function sessionDatabase(manifest: RecoveryManifest, role: 'original' | 'witness'): RecoveryMember | undefined {
  const gaps = manifest.gaps.filter(gap => gap.sourceId === sessionSource)
  // A verified cut can identify its own bindings even if the live database
  // changed during capture. It cannot attest coverage for another cut.
  if (gaps.length) {
    const [gap] = gaps
    if (role === 'witness' || gaps.length !== 1 || gap?.code !== 'RECOVERY_SOURCE_CHANGED' || gap.memberId !== undefined) return
  }
  const cuts = manifest.sources.filter(source => source.id === sessionSource)
  if (cuts.length === 1) return cuts[0]?.members.find(member => member.id === 'database' && member.kind === 'session-database')
}

function originalBindings(manifest: RecoveryManifest, bindingDigests?: Record<string, string>): ProviderBindingEvidence<RecoveryMember> | undefined {
  // A capture proof cannot authorize discarding a database with unresolved gaps.
  if (manifest.sources.some(source => source.id === sessionSource && source.members.length)) {
    const database = sessionDatabase(manifest, 'original')
    if (database) return { database, ...(bindingDigests !== undefined && { bindingDigests }) }
    return
  }
  if (bindingDigests && manifest.gaps.some(gap => gap.sourceId === sessionSource && gap.code !== pendingCapture)) return { bindingDigests }
}

/** File IDs can recur across many manifests. Parse the original [Session, Provider file] once. */
function providerFileGroups(members: RecoveryMember[], owners: Map<string, string>) {
  const groups = new Map<string, RecoveryMember[]>()
  for (const member of members) {
    const { id } = member
    let owner = owners.get(id)
    if (!owner) {
      let key: unknown
      try { key = JSON.parse(id) } catch { return null }
      if (!Array.isArray(key) || key.length !== 2 || typeof key[0] !== 'string' || !key[0] ||
          typeof key[1] !== 'string' || !key[1]) return null
      owner = key[0]
      owners.set(id, owner)
    }
    const group = groups.get(owner)
    if (group) group.push(member)
    else groups.set(owner, [member])
  }
  return groups
}

// A Provider can reuse a file ID after switching transcripts. A validated
// JSON ID cannot contain a literal NUL.
const fileKey = ({ id, target }: RecoveryMember) => id + '\0' + target
type ProviderGroup = { files: Set<string>; digest: string | undefined; members: RecoveryMember[] }

/** A Session import, for example, says nothing about any other source.
 * Replay ordinary observations oldest first so a gap survives omissions and
 * only a later confirmed capture of that source can clear it. */
function latestSourceGaps(ordered: readonly Pick<Entry, 'manifest'>[]) {
  // Provider supplements may outlive every ordinary observation of that source.
  const incomplete = new Map<string, RecoveryManifest | undefined>([[providerSource, undefined]])
  for (let i = ordered.length - 1; i >= 0;) {
    const end = i, timestamp = ordered[i]!.manifest.createdAt
    // Random generation IDs cannot prove that a complete capture happened
    // after a failed or deferred capture at the same instant.
    do {
      const cut = ordered[i]!.manifest
      // A supplement preserves the original gaps, never a fresh success.
      if (!cut.retainedProviderCoverage) for (const source of cut.sources) incomplete.delete(source.id)
      i--
    } while (i >= 0 && ordered[i]!.manifest.createdAt === timestamp)
    for (let j = end; j > i; j--) {
      const cut = ordered[j]!.manifest
      for (const gap of cut.gaps) if (!retainedProviderCoverageGap(gap)) incomplete.set(gap.sourceId, cut)
    }
  }
  return incomplete
}

/** Several partial captures cannot replace one coherent set of files. */
function uncoveredGroups(groups: Map<string, RecoveryMember[]>, newer: Map<string, ProviderGroup[]>,
  replacements: Map<RecoveryMember[], string>, bindings?: Record<string, string>) {
  const sessions = new Set<string>()
  let memberCount = 0
  for (const [session, members] of groups) {
    const group = members.map(fileKey)
    // Only compare against cuts containing the least common file in this group.
    let candidates = newer.get(group[0]!)
    for (const id of group) {
      if (!candidates) break
      const cuts = newer.get(id)
      if (!cuts || cuts.length < candidates.length) candidates = cuts
    }
    // A newer capture can observe a different native binding at the same path.
    const digest = bindings?.[session]
    const replacement = candidates?.find(cut => (digest === undefined || digest === cut.digest) && group.every(id => cut.files.has(id)))
    if (replacement) {
      replacements.set(replacement.members, providerSource)
      continue
    }
    const cut = { digest, files: new Set(group), members }
    for (const id of group) {
      const cuts = newer.get(id)
      if (cuts) cuts.push(cut)
      else newer.set(id, [cut])
    }
    sessions.add(session)
    memberCount += group.length
  }
  return { sessions, memberCount }
}

/** Preserve complete file groups from the original cut without copying content objects. */
export async function planRecoveryCoverage(entries: readonly Entry[], retained: Set<string>,
  confirm?: (original: ProviderBindingEvidence<RecoveryMember>, newer: RecoveryMember, sessionIds: readonly string[]) => Promise<boolean>,
  independent: ReadonlySet<string> = new Set(), unbound: ReadonlySet<string> = new Set()) {
  // Keep the original observation of a projected source, including its real gaps.
  const incompleteSources = latestSourceGaps(entries)
  const gapDependents = new Set<string>()
  const replacementsByGeneration = new Map<string, Map<RecoveryMember[], string>>()
  let sessionWitness: { createdAt: number; database: RecoveryMember } | undefined
  const byId = new Map(entries.map(entry => [entry.manifest.generationId, entry]))
  // Process an interrupted publication after its exact parent, even when both
  // are supplements. Their shared timestamp denotes just one capture.
  const replacements = new Set<RecoveryManifest>(), dateCounts = new Map<number, number>()
  for (const { manifest } of entries) {
    const origin = coverageOrigin(manifest)
    const parent = origin && byId.get(origin.generationId)
    if (parent && parent.hash === origin.manifestHash && parent.manifest.createdAt === manifest.createdAt) replacements.add(manifest)
    else dateCounts.set(manifest.createdAt, (dateCounts.get(manifest.createdAt) ?? 0) + 1)
  }
  const owners = new Map<string, string>(), newerGroups = new Map<string, ProviderGroup[]>()
  const covered = new Set<string>(), coveredMembers = new Map<string, Map<string, RecoveryMember[]>>(), publications: RecoveryManifest[] = []
  const reasonsByGeneration = new Map<string, Set<RecoveryRetentionReason>>()
  const sourcesByGeneration = new Map<string, RecoveryRetentionSource[]>()
  const ordered = [...entries].sort((a, b) => b.manifest.createdAt - a.manifest.createdAt ||
    Number(replacements.has(a.manifest)) - Number(replacements.has(b.manifest)) ||
    Number(Boolean(coverageOrigin(a.manifest))) - Number(Boolean(coverageOrigin(b.manifest))))
  for (const { manifest, hash } of ordered) {
    const sources: RecoveryRetentionSource[] = []
    const reasons = new Set<RecoveryRetentionReason>()
    const witnesses = new Map<RecoveryMember[], string>()
    let groups: Map<string, RecoveryMember[]> | null = null
    let needed: ReturnType<typeof uncoveredGroups> | undefined
    for (const source of manifest.sources) {
      // Reused bytes in a pending cut cannot supersede a real capture.
      if (manifest.gaps.some(gap => gap.sourceId === source.id && gap.code === pendingCapture)) continue
      const latestComplete = source.members.length > 0 && !covered.has(source.id) && !manifest.gaps.some(gap => gap.sourceId === source.id)
      const incomplete = incompleteSources.has(source.id)
      if (source.id === providerSource && (incomplete || latestComplete)) groups = providerFileGroups(source.members, owners)
      let memberCount = 0
      if (incomplete && source.id === providerSource && groups) {
        needed = uncoveredGroups(groups, newerGroups, witnesses, source.bindingDigests)
        memberCount = needed.memberCount
      } else if (incomplete) {
        const seen = coveredMembers.get(source.id) ?? new Map<string, RecoveryMember[]>()
        const before = seen.size
        for (const member of source.members) {
          const replacement = seen.get(member.id)
          if (replacement) witnesses.set(replacement, source.id)
          else seen.set(member.id, source.members)
        }
        coveredMembers.set(source.id, seen)
        memberCount = seen.size - before
      }
      if (latestComplete) { covered.add(source.id); reasons.add('source-coverage') }
      if (memberCount) reasons.add('member-coverage')
      if (memberCount && !latestComplete) gapDependents.add(source.id)
      if (latestComplete || memberCount) sources.push({ sourceId: source.id, latestComplete, memberCount })
    }
    if (witnesses.size && !retained.has(manifest.generationId)) replacementsByGeneration.set(manifest.generationId, witnesses)
    if (sources.length) sourcesByGeneration.set(manifest.generationId, sources)
    const keep = () => {
      retained.add(manifest.generationId)
      reasonsByGeneration.set(manifest.generationId, reasons)
    }
    const publish = (supplemental: RecoveryManifest) => {
      const { generationId } = supplemental
      const existing = byId.get(generationId)
      if (existing) {
        if (existing.hash !== recoveryDigest(JSON.stringify(supplemental) + '\n')) {
          throw new AgentMuxError('The retained source coverage point conflicts with its original cut.', 'RECOVERY_RETAINED_GENERATION_UNAVAILABLE')
        }
        retained.add(generationId)
      }
      sourcesByGeneration.set(generationId, sources)
      reasonsByGeneration.set(generationId, reasons)
      publications.push(supplemental)
    }
    const replaceable = !retained.has(manifest.generationId) && sources.length === 1 &&
      dateCounts.get(manifest.createdAt) === 1 && !replacements.has(manifest)
    const id = sources[0]?.sourceId
    // Never split a source or infer independence from the file format. Keep
    // real gaps so v1 readers see a partial cut, without inventing a new owner.
    if (replaceable && !coverageOrigin(manifest) && manifest.gaps.length && manifest.sources.length > 1 &&
        id && id !== providerSource && id !== sessionSource && independent.has(id)) {
      const cuts = manifest.sources.filter(source => source.id === id)
      const cut = cuts[0]
      if (cuts.length === 1 && cut?.members.length && cut.members.every(member => member.kind === 'file')) {
        publish({ schema: manifest.schema, namespace: manifest.namespace, generationId: sourceGenerationId(hash),
          createdAt: manifest.createdAt, sources: [cut], gaps: manifest.gaps,
          retainedSourceCoverage: { generationId: manifest.generationId, manifestHash: hash } })
        continue
      }
    }
    // A cut kept for ordinary retention, a restore pin, or another required source
    // survives independently of whether any Provider-only cut can be reduced.
    if (!sessionWitness && (retained.has(manifest.generationId) || sources.some(source => source.sourceId !== providerSource))) {
      const database = sessionDatabase(manifest, 'witness')
      if (database) sessionWitness = { createdAt: manifest.createdAt, database }
    }
    // If no group is needed at all, a supplement expires on exactly the
    // same coverage as the original. Shrinking a still-needed cut is separate.
    if (!sources.length) continue
    const providerCuts = manifest.sources.filter(source => source.id === providerSource)
    const provider = providerCuts.length === 1 ? providerCuts[0] : undefined
    // Old v1 readers order ties by generation ID. Replacing a tied point could move its cut.
    if (!replaceable || (!confirm && !unbound.has(manifest.generationId)) || !provider || !groups?.size || id !== providerSource) { keep(); continue }
    // A Provider-only cut with no superseded group has nothing to release.
    if (manifest.sources.length === 1 && (sources[0]!.latestComplete || !needed || needed.memberCount === provider.members.length)) {
      keep(); continue
    }
    // Explicit, single-plan retirement of legacy file versions. This never
    // proves a Session binding, removes a database or overrides a failed check.
    const missingSnapshot = manifest.gaps.filter(gap => gap.sourceId === sessionSource)
    const legacy = unbound.has(manifest.generationId) && !coverageOrigin(manifest) && !sources[0]!.latestComplete &&
      !manifest.sources.some(source => source.id === sessionSource || source.members.some(member => member.kind !== 'file')) &&
      provider.bindingDigests === undefined && missingSnapshot.length === 1 && missingSnapshot[0]!.memberId === undefined &&
      ['RECOVERY_SQLITE_STALLED', 'RECOVERY_SPACE_UNAVAILABLE'].includes(missingSnapshot[0]!.code)
    // A failed snapshot without binding digests stays unproven after an
    // explicit reduction. This also covers already published v1 supplements.
    const unproven = !provider.bindingDigests && missingSnapshot.some(gap =>
      gap.code === 'RECOVERY_SQLITE_STALLED' || gap.code === 'RECOVERY_SPACE_UNAVAILABLE')
    if (!legacy && (!manifest.retainedProviderCoverage || unproven)) {
      if (!confirm) { keep(); continue }
      const original = originalBindings(manifest, provider.bindingDigests)
      const newerDatabase = sessionWitness && sessionWitness.createdAt > manifest.createdAt ? sessionWitness.database : undefined
      // A Session can commit between the database snapshot and the native
      // capture. Its absence from that database cannot invalidate an unrelated
      // gap once a later cut covers its entire group under the same binding.
      const ids = [...groups.keys()].filter(id => {
        if (!needed || sources[0]!.latestComplete || needed.sessions.has(id)) return true
        const digest = provider.bindingDigests?.[id]
        return typeof digest !== 'string' || !/^[a-f0-9]{64}$/u.test(digest)
      })
      if (!original || !newerDatabase || (original.database && original.database.target !== newerDatabase.target) ||
          !await confirm(original, newerDatabase, ids)) { keep(); continue }
    }
    const generationId = supplementalGenerationId(hash)
    const existing = byId.get(generationId)
    // A retry must reconstruct the already published selection even if newer cuts now fill more gaps.
    let source = provider
    if (!sources[0]!.latestComplete && needed) {
      const { sessions } = needed
      for (const member of existing?.manifest.sources[0]?.members ?? []) sessions.add(owners.get(member.id)!)
      const members = provider.members.filter(member => sessions.has(owners.get(member.id)!))
      const bindingDigests = provider.bindingDigests && Object.fromEntries(Object.entries(provider.bindingDigests).filter(([id]) => sessions.has(id)))
      source = { ...provider, members, ...(bindingDigests && { bindingDigests }) }
    }
    const supplemental: RecoveryManifest = { schema: manifest.schema, namespace: manifest.namespace, generationId, createdAt: manifest.createdAt,
      sources: [source], gaps: manifest.retainedProviderCoverage ? manifest.gaps : [...manifest.gaps, partialCoverage],
      retainedProviderCoverage: { generationId: manifest.generationId, manifestHash: hash } }
    publish(supplemental)
  }
  // Omitting the last unresolved observation could turn an older or tied
  // success into proof of completeness on the next sweep. A projection
  // already carries that observation, including all its original gaps.
  const projected = new Map(publications.map(cut => [coverageOrigin(cut)!.generationId, cut]))
  const candidates = new Map<string, string>()
  for (const source of gapDependents) {
    const carrier = incompleteSources.get(source)?.generationId
    if (carrier && !retained.has(carrier) && !projected.has(carrier)) candidates.set(source, carrier)
  }
  // An older retained failure can already preserve the gap. In particular,
  // never pin an unrelated database merely because it repeated the failure.
  // Adding one cut can affect several sources, so replay after each addition.
  while (candidates.size) {
    const survivors = entries.flatMap(({ manifest }) => {
      const cut = retained.has(manifest.generationId) ? manifest : projected.get(manifest.generationId)
      return cut ? [{ manifest: cut }] : []
    })
    const gaps = latestSourceGaps(survivors)
    const missing = [...candidates].find(([source, id]) => !retained.has(id) && !gaps.has(source))
    if (!missing) break
    const [source, id] = missing
    candidates.delete(source)
    retained.add(id)
    reasonsByGeneration.set(id, new Set(['source-coverage']))
  }
  // Ordinary sources can have cross-file restore dependencies. Verify the
  // whole contributing source once, even if it replaced many earlier members.
  const replacementGroups = new Map<RecoveryMember[], string>()
  for (const [id, groups] of replacementsByGeneration) {
    if (!retained.has(id)) for (const [members, sourceId] of groups) replacementGroups.set(members, sourceId)
  }
  return { publications, reasonsByGeneration, sourcesByGeneration, replacementGroups, incompleteSources }
}
