import { defineConfig } from 'vitest/config'
import { appendFileSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

const core = resolve(import.meta.dirname, '..'), mutation = process.env.AGENTMUX_BACKUP_MUTATION ?? ''
type Edits = { file: string; edits: [string, string][] }
const changes: Record<string, Edits | Edits[]> = {
  'renew-unbound-consent': { file: 'storage-recovery-coverage.ts', edits: [['!manifest.retainedProviderCoverage || unproven', '!manifest.retainedProviderCoverage']] },
  'lose-gap-carrier': { file: 'storage-recovery-coverage.ts', edits: [['for (const source of gapDependents)', 'for (const source of [])']] },
  'trust-retiring-cohort': { file: 'storage-recovery.ts', edits: [['for (const [members, sourceId] of replacementGroups)', 'for (const [members, sourceId] of [])']] },
  'rehash-unrelated-groups': { file: 'storage-recovery.ts', edits: [
    ['if (incompleteSources.has(source.id) && manifest.gaps.some', 'if (false && manifest.gaps.some'],
    ['if (!contribution?.latestComplete) continue', 'if (!contribution) continue']
  ] },
  'trust-joint-coverage': { file: 'storage-recovery.ts', edits: [['if (complete && fullCuts.some', 'if (false && fullCuts.some']] },
  'drop-legacy-selection': { file: 'storage-recovery-coverage.ts', edits: [['const legacy = unbound.has(manifest.generationId)', 'const legacy = false']] },
  'ignore-legacy-intent': { file: 'storage-recovery-coverage.ts', edits: [['const legacy = unbound.has(manifest.generationId)', 'const legacy = true']] },
  'no-independent-coverage': { file: 'storage-recovery-coverage.ts', edits: [['&& independent.has(id)', '&& false']] },
  'split-coupled-source': { file: 'storage-recovery-coverage.ts', edits: [['&& independent.has(id)', '']] },
  'rehash-cold-inventory': { file: 'storage-recovery.ts', edits: [['automatic && !this.objectChecks.has(member.sha256)', 'false']] },
  'trust-cold-replacement': { file: 'storage-recovery.ts', edits: [
    ['if (!contribution?.latestComplete) continue', 'if (true) continue'],
    ['for (const [members, sourceId] of replacementGroups)', 'for (const [members, sourceId] of [])']
  ] },
  'lose-cold-history': { file: 'storage-recovery.ts', edits: [['if (archives) collectArchive(archives, source.id, member)', '']] },
  'ignore-older-database': { file: 'storage-recovery.ts', edits: [['if (history || olderDatabase)', 'if (history)']] },
  'starve-history': { file: 'storage-backup-scheduler.ts', edits: [['captureDelay / 2', 'captureDelay']] },
  'forget-overdue-history': { file: 'storage-backup-scheduler.ts', edits: [['this.maintenanceDue ? 0 :', '']] },
  'skip-archived-prefix': { file: 'storage-recovery.ts', edits: [['work.longer && { path:', 'false && { path:']] },
  'trust-archive-growth': { file: 'storage-recovery-compression.ts', edits: [
    ['if (digest.bytes !== expected.bytes || digest.sha256 !== expected.sha256)', 'if (!prefix && (digest.bytes !== expected.bytes || digest.sha256 !== expected.sha256))']
  ] },
  'trust-unproven-sharing': { file: 'storage-recovery-compression.ts', edits: [
    ['!sharesFirstDarwinBlock(file, live.handle)', 'false']
  ] },
  'freeze-prefix-miss': { file: 'storage-recovery.ts', edits: [
    ['check?.prefixMiss === work.longer.sha256', 'check?.prefixMiss']
  ] },
  'unbounded-failed-prefix': { file: 'storage-recovery.ts', edits: [
    ['cost.hashedBytes !== initialHashed || ', '']
  ] },
  'lose-fallback-retry': { file: 'storage-recovery.ts', edits: [
    ['if (automatic && selected && !this.scheduler?.pendingSource(source.id)) selected.add(source.id)', '']
  ] },
  'move-pending-retry': { file: 'storage-recovery.ts', edits: [
    ['if (automatic && selected && !this.scheduler?.pendingSource(source.id)) selected.add(source.id)', 'if (automatic && selected) selected.add(source.id)']
  ] },
  'permanent-cooldown': { file: 'storage-backup-scheduler.ts', edits: [
    ['this.pendingSource(id) || this.sourceDue(id) > performance.now()', 'this.sourceSchedule.has(id)']
  ] },
  'skip-carry-cost': { file: 'storage-recovery.ts', edits: [
    ['await this.verifyObject(member, false, carried)', 'await this.verifyObject(member)']
  ] },
  'skip-publication-cost': { file: 'storage-recovery.ts', edits: [
    ["this.describe(generationId, 'published', automaticCosts)", "this.describe(generationId, 'published')"]
  ] },
  'misattribute-retirement': { file: 'storage-recovery.ts', edits: [
    ['await verify(sourceId, member)', 'await verify(providerSource + "-foreign", member)']
  ] },
  'skip-verification-delay': { file: 'storage-backup-scheduler.ts', edits: [
    ['if (verification) for (const [id, cost]', 'if (false) for (const [id, cost]']
  ] },
  'slide-verification-delay': { file: 'storage-backup-scheduler.ts', edits: [
    ['this.dirtySources.has(id) || previous.due >= due', 'previous.due >= due']
  ] },
  'wake-unselected': { file: 'storage-backup-scheduler.ts', edits: [
    ['const due = performance.now() + cooldown', 'this.dirtySources.add(id); const due = performance.now() + cooldown']
  ] },
  'freeze-sharing-status': { file: 'storage-recovery.ts', edits: [
    ["if (result === 'compressed' || result === 'no-gain') checked.storage = result", "if (result === 'skip') checked.storage = 'compressed'; else if (result === 'compressed' || result === 'no-gain') checked.storage = result"]
  ] },
  'retry-useless-compression': { file: 'storage-recovery-compression.ts', edits: [
    ["if (noCompressionGain) return 'no-gain'", "if (false) return 'no-gain'"]
  ] },
  'rescan-optimization-catalog': { file: 'storage-recovery.ts', edits: [['cursor === undefined ? undefined : this.optimizationPlan', 'undefined']] },
  'skip-optimization-donor': { file: 'storage-recovery.ts', edits: [['if (donor && donor.bytes > member.bytes)', 'if (false && donor && donor.bytes > member.bytes)']] },
  'skip-history-sharing': { file: 'storage-recovery.ts', edits: [['work.original, cost, signal, work.longer', 'undefined, cost, signal, work.longer']] },
  'trust-cached-history-path': { file: 'storage-recovery.ts', edits: [['reused?.has(prior) && member.revision', 'reused && member.revision']] },
  'leave-history-backlog': { file: 'storage-recovery.ts', edits: [['this.scheduleNativeWork((nativeCost?.hashedBytes ?? 0) + (nativeCost?.archiveReadBytes ?? 0))', '']] },
  'reject-replaced-object': { file: 'storage-recovery.ts', edits: [['retry && before.ino !== after.ino', 'false']] },
  'capture-after-disposal': { file: 'storage-recovery.ts', edits: [["if (this.disposed) throw new AgentMuxError('The recovery owner has closed.", "if (false) throw new AgentMuxError('The recovery owner has closed."]] },
  'reread-native-identities': { file: 'providers/native-session-catalog-files.ts', edits: [['const scope = context[nativeIdentityObservation]', 'const scope = undefined']] },
  'accept-unqualified-native-cut': { file: 'providers/native-session-catalog-files.ts', edits: [['staged && metadata.value &&', 'false &&']] },
  'reuse-rewritten-native-identity': { file: 'providers/native-session-catalog-files.ts', edits: [['saved && await recoveryFileRevision(path).catch(() => undefined) === saved.version', 'saved']] },
  'reorder-original-receipt': { file: 'agent-session-store.ts', edits: [["const bytes = JSON.stringify(nativeResult === undefined ? stored : { ...stored, nativeResult })", 'const bytes = JSON.stringify(value)']] },
  'restore-trust-preflight': { file: 'storage-recovery-sources.ts', edits: [['if (unavailable.length) return', 'if (false) return']] },
  'restore-trust-publication': { file: 'storage-recovery-sources.ts', edits: [['if (authorityFile(member.target)) throw', 'if (false) throw']] },
  'republish-lost-point': { file: 'storage-restore.ts', edits: [['if (item.publicationAttempted && !current.present)', 'if (false)']] },
  'spatial-default-after-loss': { file: 'spatial-state.ts', edits: [["throw new AgentMuxError('The original topology document is missing and its retained original remains available. Restore that owner; no empty topology was initialized.', 'SPATIAL_STATE_READ_UNCONFIRMED')", 'return null']] },
  'spatial-ignore-newer-point': { file: 'spatial-state.ts', edits: [['if (previous.revision > point.revision)', 'if (false)']] },
  'spatial-owner-unenrolled': { file: 'storage-recovery-maintenance.ts', edits: [["if (source.id === 'core.spatial') enrolled.set", "if (false) enrolled.set"]] },
  'headless-empty-after-recovery': { file: 'runtime-address-initialization.ts', edits: [['if (await retainedSessionRecovery(stateDirectory, storePath)) throw', 'if (false) throw']] },
  'read-unrelated-artifacts': { file: 'storage-recovery.ts', edits: [['if (selected === undefined || selected.has(key)) {', '{']] },
  'rehash-shared-references': { file: 'storage-recovery.ts', edits: [['forced !== undefined && !forced.has(member.sha256)', 'force']] },
  'ignore-object-size': { file: 'storage-recovery.ts', edits: [['!Number.isSafeInteger(member.bytes) || before.size !== BigInt(member.bytes)', 'false']] },
  'operation-without-lock': { file: 'storage-recovery.ts', edits: [["return await this.withOwnerLock('write', () => this.restoreOperations.preflight(request))", 'return await this.restoreOperations.preflight(request)']] },
  'lose-registration-cleanup': { file: 'storage-backup-scheduler.ts', edits: [['if (this.disposed) subscription.stop()', '']] },
  'default-automatic-capture': { file: 'storage-recovery.ts', edits: [['if (options?.automatic === true)', 'if (options?.automatic !== false)']] },
  'arm-source-change': { file: 'storage-recovery.ts', edits: [['    this.scheduler?.changed(sourceId)', '    this.start({ automatic: true })\n    this.scheduler?.changed(sourceId)']] },
  'arm-manual-capture': { file: 'storage-recovery.ts', edits: [['    const scheduler = this.scheduler\n', '    this.start({ automatic: true })\n    const scheduler = this.scheduler\n']] },
  'republish-on-maintenance-error': { file: 'storage-recovery.ts', edits: [['const same = automatic && previous', 'const same = automatic && !this.maintenanceIssue && previous']] },
  'publish-idle-cut': { file: 'storage-recovery.ts', edits: [['const same = automatic && previous', 'const same = false && previous']] },
  'recopy-idle-journals': { file: 'storage-snapshot.ts', edits: [['if (automatic && before && reuse)', 'if (false)']] },
  'journal-observation-as-version': { file: 'storage-snapshot.ts', edits: [['members.map(member => [member.id, member.revision])', 'members.map(member => [member.id, member.revision ?? member.capturedAt])']] },
  'ignore-journal-sidecars': { file: 'storage-snapshot.ts', edits: [["for (const suffix of ['-wal', '-journal'])", "for (const suffix of [])"]] },
  'lose-first-notification': { file: 'storage-recovery.ts', edits: [['this.scheduler?.finish(', 'scheduler?.finish(']] },
  'repeat-subscription-gap': { file: 'storage-recovery.ts', edits: [['(gap.memberId !== undefined || gap.code !== watchIssue)', 'true']] },
  'hide-member-gap': { file: 'storage-recovery.ts', edits: [['(gap.memberId !== undefined || gap.code !== watchIssue)', 'gap.code !== watchIssue']] },
  'miss-reattached-source': { file: 'storage-backup-scheduler.ts', edits: [['if (this.failedSubscriptions.get(id) !== issue) this.dirtySources.add(id)', '']] },
  'reopen-live-watches': { file: 'storage-backup-scheduler.ts', edits: [['if (subscription?.stop.retry)', 'if (false)']] },
  'repeat-async-watch-failure': { file: 'storage-backup-scheduler.ts', edits: [['if (this.failedSubscriptions.get(id) !== issue) {', 'if (true) {']] },
  'miss-partial-watch-recovery': { file: 'storage-snapshot.ts', edits: [["if (active && results.some(result => result.status === 'fulfilled' && result.value)) changed()", '']] },
  'frequent-stall-retry': { file: 'storage-backup-scheduler.ts', edits: [['stalled ? stalledDatabaseDelay : maximumRetryDelay', 'maximumRetryDelay']] },
  'pending-replaces-native-binding': { file: 'storage-recovery-coverage.ts', edits: [['&& gap.code === pendingCapture', '&& false']] },
  'pending-replaces-session-cut': { file: 'storage-recovery-coverage.ts', edits: [['&& gap.code === pendingCapture', '&& source.id === providerSource && gap.code === pendingCapture']] },
  'alternate-pending-cuts': { file: 'storage-backup-scheduler.ts', edits: [['return Math.min(last.due, first.due - first.cooldown + maximumRetryDelay)', 'return own.due']] },
  'repeat-multigib-cuts': { file: 'storage-backup-scheduler.ts', edits: [['Math.min(largeDelay, maximumDigestDelay)', '0']] },
  'hasten-multigib-join': { file: 'storage-backup-scheduler.ts', edits: [[' || last.cooldown > maximumRetryDelay', '']] },
  'ignore-failed-publication-reads': { file: 'storage-recovery.ts', edits: [['scheduler?.failed(selected, costs, !!this.captureBaseline)', 'scheduler?.failed(selected, new Map(), !!this.captureBaseline)']] },
  'cap-paid-read-at-retry': { file: 'storage-backup-scheduler.ts', edits: [['performance.now() + Math.max(delay, cost)', 'performance.now() + delay']] },
  'delay-unrelated-source': { file: 'storage-backup-scheduler.ts', edits: [['if (!hasBaseline) ownerCost', 'if (true) ownerCost']] },
  'omit-post-check-headroom': { file: 'storage-snapshot.ts', edits: [['await requireRecoverySpace(dirname(file), 0n)', '']] },
  'ignore-automatic-reserve': { file: 'storage-snapshot.ts', edits: [['automaticCapture.getStore() ? backgroundWriteReserveBytes', 'false ? backgroundWriteReserveBytes']] },
  'propagate-automatic-space-error': { file: 'storage-recovery.ts', edits: [['await this.capturing.catch(() => {})\n      return await this.capture()', 'await this.capturing\n      return await this.capture()']] },
  'drop-online-reserve': { file: 'storage-snapshot.ts', edits: [['(consumed > 0n ? consumed : 0n), reserve)', '(consumed > 0n ? consumed : 0n), 64n * 1024n * 1024n)']] },
  'ignore-native-digest-work': { file: 'storage-recovery.ts', edits: [['hashedBytes += hashed.bytes', 'hashedBytes += 0']] },
  'ignore-rechecked-bytes': { file: 'storage-recovery.ts', edits: [['if (cost) cost.hashedBytes += actual.bytes', '']] },
  'drop-racing-cohort': { file: 'storage-backup-scheduler.ts', edits: [[", 'RECOVERY_NATIVE_COHORT_CHANGED'", '']] },
  'ignore-session-digest-work': { file: 'storage-backup-scheduler.ts', edits: [['!digestPacedSources.includes(id)', 'id !== providerSource']] },
  'ignore-message-digest-work': { file: 'storage-backup-scheduler.ts', edits: [['!digestPacedSources.includes(id)', "id === 'core.message-intents' || !digestPacedSources.includes(id)"]] },
  'join-unrelated-journal': { file: 'storage-backup-scheduler.ts', edits: [['(id !== sessionSource && id !== providerSource)', '!digestPacedSources.includes(id)']] },
  'skip-session-pending': { file: 'storage-recovery.ts', edits: [['if (selected.has(sourceId) || !this.scheduler?.pendingSource(sourceId))', 'if (sourceId === sessionSource || selected.has(sourceId) || !this.scheduler?.pendingSource(sourceId))']] },
  'prune-published-receipt': { file: 'storage-recovery.ts', edits: [['if (publishedId) ordinary.add(publishedId)', '']] },
  'ignore-partial-digest-work': { file: 'storage-backup-scheduler.ts', edits: [['resourceGaps.get(id), cost)', 'resourceGaps.get(id), elapsedMs)']] },
  'repeat-slow-source': { file: 'storage-backup-scheduler.ts', edits: [['if (cooldown > captureDelay)', 'if (false)']] },
  'read-manifests-twice': { file: 'storage-recovery.ts', edits: [['const file = await this.readManifestFile(id, false, new Set())', 'await this.readManifest(id, false, new Set()); const file = await this.readManifestFile(id, false, new Set())']] },
  'sqlite-default-steps': { file: 'storage-snapshot.ts', edits: [['{ rate, progress({ totalPages', '{ progress({ totalPages']] },
  'probe-repeated-references': { file: 'storage-recovery.ts', edits: [
    ['if (checked.has(member.sha256)) return', ''],
    ['if (!sizes.has(member.sha256)) {', '{']
  ] },
  'ignore-concurrent-disk-use': { file: 'storage-snapshot.ts', edits: [['remaining + (consumed > 0n ? consumed : 0n)', 'remaining']] },
  'invalidate-verified-session-cut': { file: 'storage-recovery-sources.ts', edits: [['return { ...cut, recapture: true }', "return { ...cut, gaps: [{ sourceId: sessionSource, code: 'RECOVERY_SOURCE_CHANGED' }] }"]] },
  'lose-concurrent-session-write': { file: 'storage-recovery.ts', edits: [['if (capture.recapture) this.scheduler?.changed(source.id)', '']] },
  'check-automatic-as-explicit': { file: 'storage-snapshot.ts', edits: [['automatic: automaticCapture.getStore() === true', 'automatic: false']] },
  'hash-large-on-host': { file: 'storage-snapshot.ts', edits: [['if ((await file.stat()).size >= 8 * 1024 * 1024)', 'if (false)']] },
  'keep-removed-status': { file: 'storage-recovery.ts', edits: [['this.lastGeneration = selection.newestOrdinary', 'void 0']] },
  'reuse-offline-import': { file: 'storage-recovery.ts', edits: [['this.lastGeneration = this.summary(stored.manifest', 'this.lastGeneration = this.captureBaseline = this.summary(stored.manifest']] },
  'hide-import-on-observation': { file: 'storage-recovery.ts', edits: [['if (!same || this.lastGeneration?.generationId === verified.generationId)', 'if (true)']] },
  'backup-default-two': { file: 'storage-recovery.ts', edits: [['const defaultOrdinaryGenerations = 1', 'const defaultOrdinaryGenerations = 2']] },
  'backup-retain-second': { file: 'storage-recovery.ts', edits: [['planRetention(generations, policy.ordinaryGenerations,', 'planRetention(generations, Math.max(2, policy.ordinaryGenerations),']] },
  'backup-shrink-confirmed': { file: 'storage-recovery.ts', edits: [["configuration === 'default' && ordinaryGenerations === v1DefaultWindow", 'ordinaryGenerations === v1DefaultWindow']] },
  'backup-break-rollback': { file: 'storage-recovery.ts', edits: [['? v1DefaultWindow : this.defaultRetention', '? this.defaultRetention : this.defaultRetention']] },
  'backup-settings-reads-history': { file: 'storage-recovery.ts', edits: [[
    "(await this.generationInventoryNames()).names.some(name => name.endsWith('.json'))",
    '(await this.retentionEntries()).length > 0'
  ]] },
  'backup-expire-restore-pin': { file: 'storage-recovery.ts', edits: [['      retained.add(generationId)', '      /* Drop the original pin. */']] },
  'backup-accept-stale-retention': { file: 'storage-recovery.ts', edits: [['if (input.planHash !== plan.planHash)', 'if (false)']] },
  'backup-retention-without-lock': { file: 'storage-recovery.ts', edits: [['if (!native.tryLock(handle.fd))', "if (access !== 'retention' && !native.tryLock(handle.fd))"]] },
  'backup-retention-without-ack': { file: 'storage-recovery.ts', edits: [[
    "{ mode: 0o600, requireDirectorySync: true })\n  }\n\n  private async retentionPolicyAfterPublication",
    "{ mode: 0o600, requireDirectorySync: false })\n  }\n\n  private async retentionPolicyAfterPublication"
  ]] },
  'skip-staging-reclamation': { file: 'storage-recovery.ts', edits: [['await this.reclaimAbandonedCaptures(importSource)', '/* Leave the abandoned captures. */']] },
  'staging-without-lock': { file: 'storage-recovery.ts', edits: [['if (!native.tryLock(handle.fd))', 'if (false)']] },
  'sweep-on-watch-limit': { file: 'storage-recovery.ts', edits: [["code === 'RECOVERY_SPACE_UNAVAILABLE' &&", "(code === 'RECOVERY_SPACE_UNAVAILABLE' || code === 'ENOSPC') &&"]] },
  'ignore-source-space-gap': { file: 'storage-recovery.ts', edits: [['if (!retry) {', 'if (true) {']] },
  'sweep-on-unrelated-retry': { file: 'storage-recovery.ts', edits: [['(!selected || selected.has(sourceId))', 'true']] },
  'backup-consumes-reserve': { file: 'storage-recovery.ts', edits: [['    await this.requireCaptureSpace({ selected })\n    const generationId', '    const generationId']] },
  'defer-interrupted-reclamation': { file: 'storage-recovery.ts', edits: [["if (interrupted) await this.reclaimUnusedStorage('check', importSource)", '/* Wait for publication. */']] },
  'leak-failed-source-links': { file: 'storage-recovery.ts', edits: [['failedSourceLinked ||= publication.linked', 'failedSourceLinked = false']] },
  'sweep-failed-source-collisions': { file: 'storage-recovery.ts', edits: [['failedSourceLinked ||= publication.linked', 'failedSourceLinked = true']] },
  'skip-cold-recovery-maintenance': { file: 'storage-recovery.ts', edits: [['const firstObservation = automatic && this.startupMaintenance', 'const firstObservation = false']] },
  'sweep-every-notification': { file: 'storage-recovery.ts', edits: [['const firstObservation = automatic && this.startupMaintenance', 'const firstObservation = automatic']] },
  'forget-deferred-cleanup': { file: 'storage-recovery.ts', edits: [['firstObservation || (!same && this.restoreCleanupIssue)', 'firstObservation']] },
  'skip-empty-inventory-sync': { file: 'storage-recovery.ts', edits: [['revision === null ? this.directory : directory', 'generations.length ? directory : this.directory']] },
  'skip-unpublished-object-reclamation': { file: 'storage-recovery.ts', edits: [['await this.reclaimUnpublishedObjects(importSource, archives)', '/* Retain unpublished objects. */']] },
  'prune-without-restore-references': { file: 'storage-recovery.ts', edits: [['if (manifests.get(generationId) !== manifestHash) invalid', 'if (false) invalid']] },
  'prune-before-manifest-sync': { file: 'storage-recovery.ts', edits: [['if (!removed) await syncPath(manifestDirectory)', '/* Delete objects before confirming manifest removal. */']] },
  'keep-interrupted-preparation': { file: 'storage-restore.ts', edits: [['await this.reclaimUnusedPreparation(request.operationId)\n    try', '/* Retain the prior unadmitted cut. */\n    try']] },
  'keep-failed-preparation': { file: 'storage-restore.ts', edits: [['await this.reclaimUnusedPreparation(request.operationId).catch(() => {})', '/* Leave the unadmitted cut after failure. */']] },
  'reclaim-preparation-with-receipt': { file: 'storage-restore.ts', edits: [['if (confirmed || await lstat(path).catch(error => { if (absent(error)) return null; throw error })) {', 'if (false) {']] },
  'retain-complete-stage': { file: 'storage-restore.ts', edits: [['await this.reclaimUnusedPreparation(op.operationId, op).catch(this.reportCleanupFailure)', '/* Keep completed preparation. */']] },
  'drop-stage-before-final-save': { file: 'storage-restore.ts', edits: [[
    "await this.save(op)\n    return op.state === 'complete' ? this.completed(op) : observation(op)",
    "if (op.state === 'complete') await this.completed(op)\n    await this.save(op)\n    return observation(op)"
  ]] },
  'drop-stage-before-receipt-sync': { file: 'storage-restore.ts', edits: [['if (!confirmed) await this.confirmReceipt(path)', '/* Skip final receipt confirmation. */']] },
  'drop-unrelated-stage': { file: 'storage-restore.ts', edits: [['cuts = cuts.filter(name => released.has(name))', '/* Discard all private preparations. */']] },
  'clog-backup-with-abandoned-preparation': { file: 'storage-recovery.ts', edits: [['try { await this.restoreOperations.reclaimUnusedPreparations() }', 'try { /* Leave aborted preparation during pressure. */ }']] },
  'forget-capacity-gapped-source': { file: 'storage-backup-scheduler.ts', edits: [['if (resourceGaps.has(id))', 'if (false)']] },
  'skip-online-backup-reserve': { file: 'storage-snapshot.ts', edits: [['checkVolume(pageSize * BigInt(totalPages))', '/* Skip the live target-volume check. */']] },
  'skip-final-backup-reserve': { file: 'storage-snapshot.ts', edits: [['checkDeadline()\n    checkVolume(0n)', 'checkDeadline()']] },
  'keep-failed-online-copy': { file: 'storage-snapshot.ts', edits: [['if (created) await rm(destination, { force: true })', '/* Keep the failed database. */']] },
  'ignore-online-backup-deadline': { file: 'storage-snapshot.ts', edits: [['if (performance.now() >= deadline)', 'if (false)']] },
  'ignore-online-backup-stalls': { file: 'storage-snapshot.ts', edits: [['&& ++stalledBatches >= 8', '&& false']] },
  'keep-stalls-after-net-progress': { file: 'storage-snapshot.ts', edits: [['        stalledBatches = 0', '        /* Keep old stalls after genuine progress. */']] },
  'no-capture-backoff': { file: 'storage-backup-scheduler.ts', edits: [['const delay = Math.min(maximum, Math.max(cost, previous?.delay ? previous.delay * 2 : captureDelay))', 'const delay = captureDelay']] },
  'healthy-source-waits-for-backoff': { file: 'storage-backup-scheduler.ts', edits: [['if (this.timer && this.timerDue <= due) return', 'if (this.timer) return']] },
  'retain-source-staging-until-publication': { file: 'storage-recovery.ts', edits: [['await this.releaseCaptureStage(sourceOutput)', '/* Retain all source cuts until publication. */']] },
  'reclaim-selected-import': { file: 'storage-recovery.ts', edits: [[' || selected.has(entry.name)', '']] },
  'follow-replaced-staging-root': { file: 'storage-recovery.ts', edits: [['if (root && (!root.isDirectory() || (root.mode & 0o077) !== 0))', 'if (false)']] },
  'same-path-no-sync': { file: 'storage-snapshot.ts', edits: [['await syncFile(target); await confirmDirectoryAncestry(dirname(target))', '/* mutation: accept visible equal bytes */']] },
  'operation-rebind': { file: 'storage-restore.ts', edits: [['if (old.requestHash !== requestHash)', 'if (false)']] },
  'discard-input-hold': { file: 'storage-restore.ts', edits: [['if (!actor.prepareRestore)', 'if (true)']] },
  'omit-operation-pin': { file: 'storage-recovery.ts', edits: [['      retained.add(generationId)\n    }', '      /* Retire even an admitted original operation. */\n    }']] },
  'skip-input-settlement': { file: 'storage-recovery-sources.ts', edits: [['await store.settlePromptAdmission(current, next)', '/* mutation: acknowledge without original settlement */']] },
  'accept-changed-manifest': { file: 'storage-restore.ts', edits: [["if ((await this.recovery.readManifest(op.generationId, true, new Set(actionable.map(item => JSON.stringify([item.sourceId, item.member.id]))))).hash !== op.manifestHash)", 'if (false)']] },
  'restore-permission-bypass': { file: 'public-rpc-service.ts', edits: [["if (context.transport !== 'unix' || context.principal?.kind !== 'user' || !context.principal.id || context.caller !== undefined || context.routeDelegation !== undefined)", 'if (false)']] },
  'recopy-automatic-session': { file: 'agent-session-store.ts', edits: [["if (process.platform !== 'darwin') return\n", 'if (true) return\n']] },
  'partial-database': { file: 'agent-session-store.ts', edits: [['await verifyRecoverySqlite(file, async () => {', "{ const { DatabaseSync } = await import('node:sqlite'); const incomplete = new DatabaseSync(file); incomplete.exec('DROP TABLE IF EXISTS preservation_probe'); incomplete.close() } await verifyRecoverySqlite(file, async () => {"]] },
  'hold-save-lock': { file: 'agent-session-store.ts', edits: [
    ['finally { await lock.close() }\n      // Never hold the writer', 'finally {}\n      // Never hold the writer'],
    ['finally { db?.close() }\n    // The marker', 'finally { db?.close(); await lock.close() }\n    // The marker']
  ] },
  'hold-session-clone-lock': { file: 'agent-session-store.ts', edits: [
    ['native.unlock(lock.fd)', '/* Keep the original writer blocked through the clone. */'],
    ['finally { await rejoinWriter(lock.fd) }', 'finally {}']
  ] },
  'abandon-interrupted-session-lock': { file: 'agent-session-store.ts', edits: [["if (issueCode(error) !== 'EINTR') throw error", "if (issueCode(error) !== 'EINTR') throw error; return"]] },
  'race-private-split': { file: 'agent-session-store.ts', edits: [['if (split) await waitForSessionSplit(split, signal)', '/* Commit during a shared extent split. */']] },
  'leave-live-extents-shared': { file: 'agent-session-store.ts', edits: [['isolateSourceWrites: completion => trackSessionSplit(path, completion)', '/* Defer separation to the foreground commit. */']] },
  'rewrite-session-clone': { file: 'native-file-clone.ts', edits: [['Buffer.alloc(Number(current.blksize))', 'Buffer.alloc(Number(current.size))']] },
  'invalidate-separated-cut': { file: 'native-file-clone.ts', edits: [['await prepared', "await prepared; if (nativeDataGeneration(source) !== generation) throw new AgentMuxError('Late write', 'AGENT_SESSION_HISTORY_BUSY')"]] },
  'ignore-session-clone-generation': { file: 'agent-session-store.ts', edits: [['if (cut.dataGeneration === generation) return true', 'return true']] },
  'recopy-unrelated': { file: 'storage-recovery.ts', edits: [['if (selected && !selected.has(source.id) && previous && (retainedSource || this.scheduler?.deferred(source.id)))', 'if (false)']] },
  'recopy-confirmed-members': [{ file: 'storage-snapshot.ts', edits: [
    ["if (reuse && format !== 'sqlite') {", "if (false && reuse && format !== 'sqlite') {"]
  ] }, { file: 'storage-recovery.ts', edits: [
    ['if (checked.published || acknowledged.get(member.sha256) === checked || sourceObjects.get(member.sha256) === checked) continue', 'if (false) continue'],
    ['await syncPath(this.blobPath(member.sha256))', 'await syncFile(this.blobPath(member.sha256))'],
    ['await syncPath(objectDirectory)', '/* Prior capture synchronized each member and its directory. */']
  ] }],
  'skip-capture-object-directory-ack': { file: 'storage-recovery.ts', edits: [['await syncPath(objectDirectory)', '/* Ignore the unpublished object directory entry. */']] },
  'recopy-archive-file': { file: 'storage-snapshot.ts', edits: [['const cloned = await cloneRecoveryFile(source, destination)', 'const cloned = undefined']] },
  'inherit-archive-flags': { file: 'native-file-clone.ts', edits: [
    ['if ((flags & unsafeCloneFlags) !== 0 || (dataOnly && (flags !== 0 || onlyProvenanceXattr(source) === undefined)))', 'if (false)'],
    ['const prepared = validateDarwinClone(destination, dataOnly || !!isolateSourceWrites, isolateSourceWrites ? origin : undefined)', 'const prepared = Promise.resolve()']
  ] },
  'inherit-archive-xattrs': { file: 'storage-snapshot.ts', edits: [['undefined, { dataOnly: true })', 'undefined, { dataOnly: false })']] },
  'expire-only-member': { file: 'storage-recovery-coverage.ts', edits: [['const incomplete = incompleteSources.has(source.id)', 'const incomplete = false']] },
  'latest-point-gaps-only': { file: 'storage-recovery-coverage.ts', edits: [['const incompleteSources = latestSourceGaps(entries)', 'const incompleteSources = new Map(entries[0]?.manifest.gaps.map(gap => [gap.sourceId, entries[0].manifest]))']] },
  'mix-native-cuts': { file: 'storage-recovery-coverage.ts', edits: [['candidates?.find(cut => (digest === undefined || digest === cut.digest) && group.every(id => cut.files.has(id)))', 'group.every(id => newer.has(id)) ? candidates?.[0] : undefined']] },
  'retain-covered-peer': { file: 'storage-recovery-coverage.ts', edits: [['members = provider.members.filter(member => sessions.has(owners.get(member.id)!))', 'members = provider.members']] },
  'rescan-earlier-cohorts': { file: 'client.ts', edits: [['members.length = cohortStart', 'for (let i = members.length - 1; i >= 0; i--) if (JSON.parse(members[i]!.id)[0] === id) members.splice(i, 1)']] },
  'latest-session-witness-only': { file: 'storage-recovery-coverage.ts', edits: [['if (!sessionWitness && (retained.has(manifest.generationId) || sources.some(source => source.sourceId !== providerSource)))', 'if (!sessionWitness && manifest === entries[0]?.manifest)']] },
  'skip-retention-witness-binding': { file: 'storage-recovery-coverage.ts', edits: [['!await confirm(original, newerDatabase, ids)', 'false']] },
  'drop-native-binding-proof': { file: 'client.ts', edits: [['const binding = cut?.bindings.get(id)', 'const binding = undefined']] },
  'ignore-native-cut-rebind': { file: 'storage-recovery-coverage.ts', edits: [['(digest === undefined || digest === cut.digest) && ', '']] },
  'changed-session-as-witness': { file: 'storage-recovery-coverage.ts', edits: [["role === 'witness' || gaps.length", 'gaps.length']] },
  'ignore-native-file-target': { file: 'storage-recovery-coverage.ts', edits: [["=> id + '\\0' + target", '=> id']] },
  'ignore-previous-binding': { file: 'agent-session-store.ts', edits: [[', previous: history.previousNativeHandle', '']] },
  'weak-manifest-ack': { file: 'storage-recovery.ts', edits: [["JSON.stringify(manifest) + '\\n', { mode: 0o600, requireDirectorySync: true })\n        verified = await this.describe(generationId, 'published', automaticCosts)", "JSON.stringify(manifest) + '\\n', { mode: 0o600, requireDirectorySync: false })\n        verified = await this.describe(generationId, 'published', automaticCosts)"]] },
  'accept-corrupt-object': { file: 'storage-recovery.ts', edits: [['actual.sha256 !== member.sha256 || actual.bytes !== member.bytes', 'false']] },
  'format-rebind': { file: 'agent-session-store.ts', edits: [[" || member.kind !== (member.id === 'database' ? 'session-database' : 'file')", '']] },
  'native-subject-rebind': { file: '../../providers/src/claude/native-catalog.ts', edits: [['original.source.nativeHandle.sessionId !== context.source.nativeSessionId', 'false']] },
  'forget-cohort-frontier': { file: '../../providers/src/grok/native-history.ts', edits: [['if (await observe() !== before)', 'if (false)']] },
  'forget-missing-native-stream': { file: '../../providers/src/grok/native-history.ts', edits: [['if (collect && !names.includes(GROK_UPDATES_FILE))', 'if (false)']] },
  'rescan-native-members': { file: '../../providers/src/grok/native-history.ts', edits: [['const before = await observe(true)', 'await observe(); const before = await observe(true)']] },
  'use-ambient-grok-profile': { file: '../../providers/src/grok/home.ts', edits: [["executionEnvironmentValue(env, 'GROK_HOME')", "executionEnvironmentValue(undefined, 'GROK_HOME')"]] },
  'scan-application-data': { file: 'storage-recovery-sources.ts', edits: [['path !== directory && !selected', 'false']] }
}
if (mutation && !changes[mutation]) throw Error('Unknown backup causal mutation')
export default defineConfig({
  cacheDir: resolve(core, '../../.local/cache/recovery-capture-vite'),
  resolve: { alias: {
    '@agentmux/providers/codex/native-catalog': resolve(core, '../providers/src/codex/native-catalog.ts'),
    '@agentmux/providers/claude/native-catalog': resolve(core, '../providers/src/claude/native-catalog.ts'),
    '@agentmux/providers/grok/native-history': resolve(core, '../providers/src/grok/native-history.ts')
  } },
  plugins: [{ name: 'actual-recovery-source', enforce: 'pre', transform(source, id) {
    const path = id.split('?')[0]!
    if (!(path.startsWith(resolve(core, 'src') + '/') || path.startsWith(resolve(core, '../providers/src') + '/')) || !path.endsWith('.ts')) return
    let code = source
    const spec = changes[mutation]
    const change = Array.isArray(spec) ? spec.find(edit => path === resolve(core, 'src', edit.file)) : spec
    if (change && path === resolve(core, 'src', change.file)) for (const [before, after] of change.edits) {
      if (code.split(before).length !== 2) throw Error('Backup mutation anchor changed: ' + mutation)
      code = code.replace(before, after)
    }
    const output = process.env.AGENTMUX_BACKUP_SOURCE_LOADS
    if (output) appendFileSync(output, JSON.stringify({ path, diskSHA256: createHash('sha256').update(readFileSync(path)).digest('hex'),
      mutation: source === code ? null : mutation, executedSHA256: createHash('sha256').update(code).digest('hex') }) + '\n', { mode: 0o600 })
    return source === code ? undefined : { code, map: null }
  } }],
  test: { include: [resolve(core, 'test/storage-recovery-capture.test.ts'), resolve(core, 'test/storage-recovery-idle.test.ts')], environment: 'node', maxWorkers: 1, minWorkers: 1,
    fileParallelism: false, passWithNoTests: false, testTimeout: 20000 }
})
