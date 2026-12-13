import { AgentMuxError } from './errors.js'
import { deriveObjectId } from './object-id.js'
import { pendingCapture, providerSource, recoveryDigest, sessionSource, type ProviderBindingEvidence } from './storage-snapshot.js'
import { type RecoveryManifest, type RecoveryMember, type RecoveryRetentionSource, type RecoveryRetentionReason } from './storage-recovery.js'

const partialCoverage = { sourceId: 'recovery.coverage', code: 'RECOVERY_RETAINED_PARTIAL_COVERAGE' }

export type RetainedProviderCoverageOrigin = { generationId: string; manifestHash: string }
type Entry = { manifest: RecoveryManifest; hash: string }

function supplementalGenerationId(manifestHash: string): string {
  return deriveObjectId('storage-recovery-provider-coverage', manifestHash)
}

export function retainedProviderCoverageGap(gap: RecoveryManifest['gaps'][number]): boolean {
  return gap.sourceId === partialCoverage.sourceId && gap.code === partialCoverage.code
}

export function validRetainedProviderCoverage(manifest: RecoveryManifest): boolean {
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
  const groups = new Map<string, string[]>()
  for (const { id, target } of members) {
    let owner = owners.get(id)
    if (!owner) {
      let key: unknown
      try { key = JSON.parse(id) } catch { return null }
      if (!Array.isArray(key) || key.length !== 2 || typeof key[0] !== 'string' || !key[0] ||
          typeof key[1] !== 'string' || !key[1]) return null
      owner = key[0]
      owners.set(id, owner)
    }
    // A Provider can reuse a file ID after switching transcripts. The
    // validated JSON ID cannot contain a literal NUL.
    const file = id + '\0' + target
    const group = groups.get(owner)
    if (group) group.push(file)
    else groups.set(owner, [file])
  }
  return groups
}

type ProviderGroup = { files: Set<string>; digest: string | undefined }

/** A Session import, for example, says nothing about any other source.
 * Replay ordinary observations oldest first so a gap survives omissions and
 * only a later confirmed capture of that source can clear it. */
function latestSourceGaps(ordinary: readonly Entry[]) {
  // Provider supplements may outlive every ordinary observation of that source.
  const incomplete = new Set<string>([providerSource])
  for (let i = ordinary.length - 1; i >= 0; i--) {
    const { manifest } = ordinary[i]!
    for (const source of manifest.sources) incomplete.delete(source.id)
    for (const gap of manifest.gaps) incomplete.add(gap.sourceId)
  }
  return incomplete
}

/** Several partial captures cannot replace one coherent set of files. */
function uncoveredGroups(groups: Map<string, string[]>, newer: Map<string, ProviderGroup[]>, bindings?: Record<string, string>) {
  const sessions = new Set<string>()
  let memberCount = 0
  for (const [session, group] of groups) {
    // Only compare against cuts containing the least common file in this group.
    let candidates = newer.get(group[0]!)
    for (const id of group) {
      if (!candidates) break
      const cuts = newer.get(id)
      if (!cuts || cuts.length < candidates.length) candidates = cuts
    }
    // A newer capture can observe a different native binding at the same path.
    const digest = bindings?.[session]
    if (candidates?.some(cut => (digest === undefined || digest === cut.digest) && group.every(id => cut.files.has(id)))) continue
    const cut = { digest, files: new Set(group) }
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
  confirm?: (original: ProviderBindingEvidence<RecoveryMember>, newer: RecoveryMember, sessionIds: readonly string[]) => Promise<boolean>) {
  const ordinary = entries.filter(({ manifest }) => !manifest.retainedProviderCoverage)
  const incompleteSources = latestSourceGaps(ordinary)
  let sessionWitness: { createdAt: number; database: RecoveryMember } | undefined
  const byId = new Map(entries.map(entry => [entry.manifest.generationId, entry]))
  // Process an interrupted publication after its exact parent, even when both
  // are supplements. Their shared timestamp denotes just one capture.
  const replacements = new Set<RecoveryManifest>(), dateCounts = new Map<number, number>()
  for (const { manifest } of entries) {
    const origin = manifest.retainedProviderCoverage
    const parent = origin && byId.get(origin.generationId)
    if (parent && parent.hash === origin.manifestHash && parent.manifest.createdAt === manifest.createdAt) replacements.add(manifest)
    else dateCounts.set(manifest.createdAt, (dateCounts.get(manifest.createdAt) ?? 0) + 1)
  }
  const owners = new Map<string, string>(), newerGroups = new Map<string, ProviderGroup[]>()
  const covered = new Set<string>(), coveredMembers = new Map<string, Set<string>>(), publications: RecoveryManifest[] = []
  const reasonsByGeneration = new Map<string, Set<RecoveryRetentionReason>>()
  const sourcesByGeneration = new Map<string, RecoveryRetentionSource[]>()
  const ordered = [...entries].sort((a, b) => b.manifest.createdAt - a.manifest.createdAt ||
    Number(replacements.has(a.manifest)) - Number(replacements.has(b.manifest)) ||
    Number(Boolean(a.manifest.retainedProviderCoverage)) - Number(Boolean(b.manifest.retainedProviderCoverage)))
  for (const { manifest, hash } of ordered) {
    const sources: RecoveryRetentionSource[] = []
    const reasons = new Set<RecoveryRetentionReason>()
    let groups: Map<string, string[]> | null = null
    let needed: ReturnType<typeof uncoveredGroups> | undefined
    for (const source of manifest.sources) {
      // Reused bytes in a pending cut cannot supersede a real capture.
      if (manifest.gaps.some(gap => gap.sourceId === source.id && gap.code === pendingCapture)) continue
      const latestComplete = source.members.length > 0 && !covered.has(source.id) && !manifest.gaps.some(gap => gap.sourceId === source.id)
      const incomplete = incompleteSources.has(source.id)
      if (source.id === providerSource && (incomplete || latestComplete)) groups = providerFileGroups(source.members, owners)
      let memberCount = 0
      if (incomplete && source.id === providerSource && groups) {
        needed = uncoveredGroups(groups, newerGroups, source.bindingDigests)
        memberCount = needed.memberCount
      } else if (incomplete) {
        const seen = coveredMembers.get(source.id) ?? new Set<string>()
        const before = seen.size
        for (const member of source.members) seen.add(member.id)
        coveredMembers.set(source.id, seen)
        memberCount = seen.size - before
      }
      if (latestComplete) { covered.add(source.id); reasons.add('source-coverage') }
      if (memberCount) reasons.add('member-coverage')
      if (latestComplete || memberCount) sources.push({ sourceId: source.id, latestComplete, memberCount })
    }
    // A cut kept for ordinary retention, a restore pin, or another required source
    // survives independently of whether any Provider-only cut can be reduced.
    if (!sessionWitness && (retained.has(manifest.generationId) || sources.some(source => source.sourceId !== providerSource))) {
      const database = sessionDatabase(manifest, 'witness')
      if (database) sessionWitness = { createdAt: manifest.createdAt, database }
    }
    if (!sources.length) continue
    sourcesByGeneration.set(manifest.generationId, sources)
    const keep = () => {
      retained.add(manifest.generationId)
      reasonsByGeneration.set(manifest.generationId, reasons)
    }
    const providerCuts = manifest.sources.filter(source => source.id === providerSource)
    const provider = providerCuts.length === 1 ? providerCuts[0] : undefined
    // Old v1 readers order ties by generation ID. Replacing a tied point could move its cut.
    if (retained.has(manifest.generationId) || !confirm || !provider || !groups?.size ||
        sources.length !== 1 || sources[0]!.sourceId !== providerSource ||
        dateCounts.get(manifest.createdAt) !== 1 || replacements.has(manifest)) { keep(); continue }
    // A Provider-only cut with no superseded group has nothing to release.
    if (manifest.sources.length === 1 && (sources[0]!.latestComplete || !needed || needed.memberCount === provider.members.length)) {
      keep(); continue
    }
    if (!manifest.retainedProviderCoverage) {
      // Check every original binding, including superseded peers.
      const original = originalBindings(manifest, provider.bindingDigests)
      const newerDatabase = sessionWitness && sessionWitness.createdAt > manifest.createdAt ? sessionWitness.database : undefined
      const ids = [...groups.keys()]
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
    if (existing) {
      if (existing.hash !== recoveryDigest(JSON.stringify(supplemental) + '\n')) {
        throw new AgentMuxError('The retained Provider coverage point conflicts with its original cut.', 'RECOVERY_RETAINED_GENERATION_UNAVAILABLE')
      }
      retained.add(generationId)
    }
    sourcesByGeneration.set(generationId, sources)
    reasonsByGeneration.set(generationId, reasons)
    publications.push(supplemental)
  }
  return { publications, reasonsByGeneration, sourcesByGeneration }
}
