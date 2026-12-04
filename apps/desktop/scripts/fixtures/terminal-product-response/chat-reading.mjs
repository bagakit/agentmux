import { realpath } from 'node:fs/promises'
import { join } from 'node:path'

// An unqualified client.incident query is served by the Host's mobile archive.
// Use the existing read-only namespace reader on this probe's verified profile.
export async function privatePaneAuthority(userData) {
  const directory = join(userData, 'client-incidents')
  const index = join(directory, 'index.json')
  if (await realpath(index) !== index) throw new Error('Unexpected private archive location')
  const { readOriginalIncidentArchiveAuthority } = await import('@agentmux/host/client-incident-archive')
  return readOriginalIncidentArchiveAuthority(directory)
}

// A pane commit is not proof of a particular reply. Use the original observer
// for the visible text and source key. These are independently observed stages
// of the last committed pane frame up to that observation, on the Renderer clock.
function readingAt(visit, records, opened, document) {
  const { clickAt, result } = visit
  const until = result.bodyMs ?? result.readableMs
  if (!Number.isInteger(result.renderer?.focus?.windowId) || !opened.regionId) return null
  const paneCommit = event => event.phase === 'dom-committed' && event.windowId &&
    Number.isInteger(event.windowRevision) && event.regionId === opened.regionId &&
    event.document?.windowId === document.windowId && event.document.documentGeneration === document.documentGeneration
  const commits = []
  for (const { producer, report } of records) {
    const reading = report.reading, scope = reading?.scope
    if (scope?.owner !== 'renderer' || scope.consumerKind !== 'conversation-pane' ||
        scope.hostId !== opened.hostId || scope.agentSessionId !== opened.sessionId || scope.runId !== opened.runId ||
        producer.kind !== 'renderer' || producer.windowId !== String(result.renderer?.focus?.windowId)) continue
    const dom = reading.events.findLast(event => paneCommit(event) &&
      event.monoMs >= clickAt && event.monoMs - clickAt <= until)
    if (dom) commits.push({ dom, reading })
  }
  if (!commits.length) return null
  const { dom, reading } = commits.sort((a, b) => b.dom.monoMs - a.dom.monoMs)[0]
  const { events, coverage } = reading
  const accepted = events.findLast(event => event.phase === 'admission-accepted' && event.sequence < dom.sequence &&
    event.windowId === dom.windowId && event.windowRevision === dom.windowRevision)
  const attempt = accepted?.attemptId && events.filter(event => event.attemptId === accepted.attemptId &&
    event.sequence < accepted.sequence)
  const offset = event => event && event.monoMs >= clickAt && event.monoMs <= dom.monoMs ? event.monoMs - clickAt : null
  // The accepted attempt may be a follow-up. Keep this consumer's bounded ring
  // in recorded order, including ties, without assigning causes or filling gaps.
  const timeline = []
  for (const event of events) {
    if (event.sequence > dom.sequence) break
    const atMs = offset(event)
    if (atMs === null || (event.phase === 'dom-committed' && !paneCommit(event))) continue
    const step = { atMs, phase: event.phase }
    for (const key of ['attemptId', 'watchId', 'reason']) if (event[key] !== undefined) step[key] = event[key]
    if (event.operation && (event.phase === 'read-started' || event.phase === 'read-deferred')) step.operation = event.operation
    if (event.windowId && event.windowId !== dom.windowId) step.otherWindow = true
    if (event.windowRevision !== undefined) step.revision = event.windowRevision
    if (event.itemCount !== undefined && (event.phase === 'read-page' || event.phase === 'dom-committed')) step.itemCount = event.itemCount
    timeline.push(step)
  }
  return {
    logId: reading.logId, consumerId: reading.scope.consumerId, windowId: dom.windowId, revision: dom.windowRevision,
    itemCount: dom.itemCount, through: result.bodyMs === null ? 'preview' : 'body',
    operation: accepted?.operation ?? null, attemptId: accepted?.attemptId ?? null,
    clickToReadStartMs: offset(attempt?.find(event => event.phase === 'read-started')),
    clickToFirstPageMs: offset(attempt?.find(event => event.phase === 'read-page')),
    clickToAssemblyMs: offset(attempt?.findLast(event => event.phase === 'assembly-complete' &&
      event.windowId === dom.windowId && event.windowRevision === dom.windowRevision)),
    clickToAdmissionMs: offset(accepted), clickToCommitMs: offset(dom),
    commitToVisibleMs: until - (dom.monoMs - clickAt),
    overwritten: coverage.overwritten, rejected: coverage.rejected, timeline,
  }
}

// After all clicks only. One bounded metadata page from the isolated Desktop,
// then the published rings through release per consumer. A delayed progress
// report can reach the archive after the final release of the same reader.
// An absent commit is unknown, including when retained text was visible first.
export async function attachPaneReadings(control, opened, visits, readAuthority) {
  for (const { result } of visits) result.paneReading = null
  const summary = { available: false, truncated: null, requested: 0, received: 0, matched: 0 }
  let stage = 'archive-authority'
  try {
    const { kind, id } = await readAuthority()
    if (kind !== 'client-incident-archive' || !id) return { ...summary, missing: stage }
    const sameArchive = value => value?.kind === kind && value.id === id
    stage = 'document'
    const { windows } = await control.call('app.window.ls', {})
    const documents = windows.filter(window => window.target === null)
    const [document] = documents
    if (documents.length !== 1 || !document.windowId || !document.documentGeneration) return { ...summary, missing: stage }
    const inspect = async input => {
      const result = await control.call('system.diagnostics.inspect', {
        target: { domain: 'client.incident', hostId: opened.hostId, authority: { kind, id }, ...input }, includeRelated: false, includeRaw: false,
      })
      const read = result.reads[0]
      return read?.authorityStatus === 'verified' && sameArchive(read.readAuthority) ? read : null
    }
    stage = 'incident-page'
    const page = await inspect({ recent: { agentSessionId: opened.sessionId, runId: opened.runId,
      kind: 'conversation-reading-progress', limit: 16 } })
    if (page?.data?.kind !== 'client-incident-page') return { ...summary, missing: stage }
    summary.available = true
    summary.archiveId = id
    const { startup, pendingWrites, dropped, invalid, writeFailures } = page.data.coverage
    summary.coverage = { startup, pendingWrites, dropped, invalid, writeFailures }
    summary.truncated = Boolean(page.data.nextCursor) || page.completeness !== 'complete'
    const consumers = new Set(), records = []
    stage = 'incident-record'
    for (const { recordRef, attemptId } of page.data.items) {
      if (consumers.has(attemptId)) continue
      if (!sameArchive(recordRef.authority)) continue
      const { logId } = recordRef
      summary.requested++
      const read = await inspect({ logId }).catch(() => null)
      if (read?.data?.kind !== 'client-incident' || read.data.logId !== logId ||
          !sameArchive(read.data.authority) || read.data.report.reading?.logId !== logId ||
          read.data.report.reading?.scope.consumerId !== attemptId) continue
      records.push(read.data)
      if (read.data.report.reading.trigger === 'release') consumers.add(attemptId)
      summary.received++
    }
    stage = 'reading-events'
    for (const visit of visits) {
      visit.result.paneReading = readingAt(visit, records, opened, document)
      if (visit.result.paneReading) summary.matched++
    }
  } catch { return { ...summary, available: false, missing: stage } }
  return summary
}
