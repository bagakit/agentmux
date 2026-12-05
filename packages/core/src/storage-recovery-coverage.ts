import { AgentMuxError } from './errors.js'
import { deriveObjectId } from './object-id.js'
import { pendingCapture, providerSource, recoveryDigest } from './storage-snapshot.js'
import { type RecoveryManifest, type RecoveryMember, type RecoveryRetentionSource, type RecoveryRetentionReason } from './storage-recovery.js'

const sessionSource = 'core.sessions'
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

function sessionDatabase(manifest: RecoveryManifest): RecoveryMember | undefined {
  if (manifest.gaps.some(gap => gap.sourceId === sessionSource)) return undefined
  const cuts = manifest.sources.filter(source => source.id === sessionSource)
  if (cuts.length === 1) return cuts[0]?.members.find(member => member.id === 'database' && member.kind === 'session-database')
}

function providerSessionIds(members: readonly RecoveryMember[]): string[] | null {
  const ids = new Set<string>()
  for (const { id } of members) {
    let key: unknown
    try { key = JSON.parse(id) } catch { return null }
    // The producing Core identifies each original native file by [Session, Provider file].
    if (!Array.isArray(key) || key.length !== 2 || key.some(part => typeof part !== 'string' || !part)) return null
    ids.add(key[0])
  }
  return [...ids]
}

/** Preserve the original source cut and its full file cohort without copying content objects. */
export async function planRecoveryCoverage(entries: readonly Entry[], retained: Set<string>,
  confirm?: (original: RecoveryMember, newer: RecoveryMember, sessionIds: readonly string[]) => Promise<boolean>) {
  const ordinary = entries.filter(({ manifest }) => !manifest.retainedProviderCoverage)
  const latest = ordinary[0]?.manifest
  const incompleteSources = new Set(latest?.gaps.map(gap => gap.sourceId))
  let sessionWitness: { createdAt: number; database: RecoveryMember } | undefined
  const dateCounts = new Map<number, number>()
  for (const { manifest } of ordinary) dateCounts.set(manifest.createdAt, (dateCounts.get(manifest.createdAt) ?? 0) + 1)
  const byId = new Map(entries.map(entry => [entry.manifest.generationId, entry]))
  const covered = new Set<string>(), coveredMembers = new Set<string>(), publications: RecoveryManifest[] = []
  const reasonsByGeneration = new Map<string, Set<RecoveryRetentionReason>>()
  const sourcesByGeneration = new Map<string, RecoveryRetentionSource[]>()
  // A visible replacement from an interrupted attempt needs its own durability confirmation before the original can leave.
  const ordered = [...entries].sort((a, b) => b.manifest.createdAt - a.manifest.createdAt ||
    Number(Boolean(a.manifest.retainedProviderCoverage)) - Number(Boolean(b.manifest.retainedProviderCoverage)))
  for (const { manifest, hash } of ordered) {
    const sources: RecoveryRetentionSource[] = []
    const reasons = new Set<RecoveryRetentionReason>()
    for (const source of manifest.sources) {
      // Reused bytes in a pending cut cannot witness the original Session binding.
      if (source.id === providerSource && manifest.gaps.some(gap => gap.sourceId === source.id && gap.code === pendingCapture)) continue
      let memberCount = 0
      if (incompleteSources.has(source.id)) for (const member of source.members) {
        const key = JSON.stringify([source.id, member.id])
        if (!coveredMembers.has(key)) { coveredMembers.add(key); memberCount++ }
      }
      const latestComplete = source.members.length > 0 && !covered.has(source.id) && !manifest.gaps.some(gap => gap.sourceId === source.id)
      if (latestComplete) { covered.add(source.id); reasons.add('source-coverage') }
      if (memberCount) reasons.add('member-coverage')
      if (latestComplete || memberCount) sources.push({ sourceId: source.id, latestComplete, memberCount })
    }
    // A cut kept for ordinary retention, a restore pin, or another required source
    // survives independently of whether any Provider-only cut can be reduced.
    if (!sessionWitness && (retained.has(manifest.generationId) || sources.some(source => source.sourceId !== providerSource))) {
      const database = sessionDatabase(manifest)
      if (database) sessionWitness = { createdAt: manifest.createdAt, database }
    }
    if (!sources.length) continue
    sourcesByGeneration.set(manifest.generationId, sources)
    if (retained.has(manifest.generationId)) { reasonsByGeneration.set(manifest.generationId, reasons); continue }
    const providerCuts = manifest.sources.filter(source => source.id === providerSource)
    const provider = providerCuts.length === 1 ? providerCuts[0] : undefined
    // Old v1 readers order ties by generation ID. Replacing a tied point could move its cut.
    const originalDatabase = sources.length === 1 && sources[0]!.sourceId === providerSource && !manifest.retainedProviderCoverage &&
      dateCounts.get(manifest.createdAt) === 1 ? sessionDatabase(manifest) : undefined
    const ids = originalDatabase && provider && providerSessionIds(provider.members)
    const newerDatabase = sessionWitness && sessionWitness.createdAt > manifest.createdAt ? sessionWitness.database : undefined
    if (!confirm || !provider || !ids?.length || !originalDatabase || !newerDatabase || originalDatabase.target !== newerDatabase.target ||
        !await confirm(originalDatabase, newerDatabase, ids)) {
      retained.add(manifest.generationId)
      reasonsByGeneration.set(manifest.generationId, reasons)
      continue
    }
    const generationId = supplementalGenerationId(hash)
    const supplemental: RecoveryManifest = { schema: manifest.schema, namespace: manifest.namespace, generationId, createdAt: manifest.createdAt,
      sources: [provider], gaps: [...manifest.gaps, partialCoverage], retainedProviderCoverage: { generationId: manifest.generationId, manifestHash: hash } }
    const existing = byId.get(generationId)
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
