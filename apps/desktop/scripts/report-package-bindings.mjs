// Explicit, read-only follow-up. No installation phase calls this script or waits for a Host.
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { catalogSessionRun, sessionRunAtSource } from '../../../packages/core/src/session-binding.ts'
import { unconfirmedBindings } from './package-binding-diagnostics.mjs'

const exec = promisify(execFile)
const cli = process.env.AGENTMUX_CLI || join(homedir(), 'Applications/AgentMux.app/Contents/Resources/app/node_modules/@agentmux/core/bin/amux')
async function read(...args) {
  const { stdout } = await exec(cli, args, { maxBuffer: 64 * 1024 * 1024 })
  const response = JSON.parse(stdout)
  if (!response.ok) throw new Error('Observation unavailable')
  return response.result
}

const position = (tab, region) => JSON.stringify([tab, region])
function indexUnique(items, key) {
  const result = new Map()
  for (const item of items) {
    const id = key(item)
    result.set(id, result.has(id) ? null : item)
  }
  return result
}

// A Session ID is unique only within its original route. Share one bounded
// discovery pass between local and remote observations.
const sessionKey = (hostId, id) => JSON.stringify([hostId, id])
async function sessionCatalog(query, wanted) {
  const found = [], seen = new Set(), uncertain = new Set(), incompleteHosts = new Set()
  let complete = true
  if (wanted.size) {
    let cursor
    do {
      const page = await query('agent', 'ls', '--limit', '500', ...(cursor ? ['--cursor=' + cursor] : []))
      // A failure on another route or Session does not erase this Session's facts.
      if (!Array.isArray(page.errors)) complete = false
      else for (const issue of page.errors) {
        if (!issue.hostId) complete = false
        else if (!issue.agentSessionId) incompleteHosts.add(issue.hostId)
        else uncertain.add(sessionKey(issue.hostId, issue.agentSessionId))
      }
      for (const { routeHostId, session } of page.unavailableSessions) {
        const key = sessionKey(routeHostId, session.agentSessionId)
        if (wanted.has(key)) found.push({ key })
      }
      for (const { routeHostId, session, run } of page.sessions) {
        const id = session.agentSessionId
        const key = sessionKey(routeHostId, id)
        if (!wanted.has(key)) continue
        // Forwarded catalog entries name the Session on the original Host as local.
        const state = catalogSessionRun(session, run) ? run.state : undefined
        found.push({ key, state, session })
      }
      for (const record of page.retired) {
        const key = sessionKey(record.routeHostId, record.agentSessionId)
        if (wanted.has(key) && record.hostId === 'local' && record.state === 'retired')
          found.push({ key, state: 'retired' })
      }
      cursor = page.nextCursor
      if (cursor !== null && (typeof cursor !== 'string' || !cursor || seen.has(cursor)))
        throw new Error('Invalid discovery cursor')
      seen.add(cursor)
    } while (cursor)
  }
  const entries = indexUnique(found, record => record.key)
  return (hostId, id) => {
    const key = sessionKey(hostId, id)
    const confirmed = complete && !incompleteHosts.has(hostId) && !uncertain.has(key)
    return { state: entries.get(key)?.state, session: entries.get(key)?.session, confirmed, missing: confirmed && !entries.has(key) }
  }
}

function observeRoute(target, report) {
  const { host } = target
  if (report?.routeHostId !== host.id || report.configuration?.id !== host.id ||
      !host.runtimeId || report.configuration.runtimeId !== host.runtimeId) return
  const { owner, remoteTransport, diagnostics } = report
  if (remoteTransport?.state === 'connected' && owner?.state === 'available' && owner.value?.runtimeId === host.runtimeId)
    target.ownerInstanceId = owner.value.ownerInstanceId
  if (remoteTransport?.state !== 'disconnected' || owner?.state !== 'unavailable') return
  const code = diagnostics?.state === 'unavailable' && diagnostics.code
  if (code === 'CONTROL_CONNECTION_FAILED' || code === 'CONTROL_TIMEOUT')
    target.failure = { hostId: host.id, code, regions: 0 }
}

// This reader can recommend a check. Only Desktop can see private drafts,
// pending reopen operations and the latest confirmed placement together.
function nextAction(outcome, reason, check) {
  if (outcome === 'retiredProjection') return 'verifyDetachedView'
  if (outcome === 'connectionFailure') return 'reconnectOriginalHost'
  if (outcome !== 'unknown') return 'keepOriginalSession'
  if (check === 'matchedAtRestore' || check === 'lastMatched' || check === 'priorRun') return 'openOriginalSpaceForLiveCheck'
  if (check === 'accessDenied' || check === 'sourceUnavailable' || check === 'sourceTimeout') return 'checkOriginalSpace'
  if (check === 'runUnconfirmed' || check === 'otherRun' || check === 'sessionMissing') return 'verifyOriginalRun'
  if (check || reason === 'missingExecution') return 'inspectOriginalCreation'
  if (reason === 'localCatalogMiss') return 'inspectOriginalHistory'
  if (reason === 'projectionWithoutConfiguredHost' || reason === 'projectionWithoutCurrentReceipt') return 'checkOriginalSpace'
  return 'inspectOriginalBinding'
}

export async function reportBindings(query = read, { details = false } = {}) {
  const { observation } = await query('app', 'inspect')
  const rows = unconfirmedBindings(observation.workbench)
  const counts = { retiredProjection: 0, localSession: 0, remoteSession: 0, mountedSession: 0, connectionFailure: 0, unknown: 0 }
  const unknownReasons = { localCatalogMiss: 0, missingExecution: 0,
    projectionWithoutConfiguredHost: 0, projectionWithoutCurrentReceipt: 0, other: 0 }
  const report = { observedAt: new Date().toISOString(), total: rows.length,
    projections: rows.filter(row => row.projection).length, counts, unknownReasons,
    localStates: { running: 0, exited: 0, interrupted: 0 }, remoteStates: { running: 0, exited: 0, interrupted: 0 },
    hosts: [], unavailable: [], actions: {} }
  if (details) report.regions = []
  if (!rows.length) return report

  async function optional(step, request) {
    try { return await request() }
    catch { report.unavailable.push(step) }
  }
  const [local, spatial, settings] = await Promise.all([
    optional('local-owner', () => query('settings', 'hosts', 'inspect', '--host=local')),
    optional('spatial-graph', () => query('space', 'state')),
    optional('host-list', () => query('settings', 'hosts', 'ls'))
  ])
  const localId = local?.routeHostId === 'local' && local.owner?.state === 'available' && local.owner.value.runtimeId
  const graph = spatial?.state?.graph
  const regions = graph?.regions ?? []
  const positions = indexUnique(regions, r => position(r.tabId, r.regionId))
  const placed = new Set(regions.map(r => r.agentSessionId))
  // An omitted receipt list supplies no evidence about which Tabs were observed.
  const receipts = observation.workbench.sourceTabProjections
  const observedTabs = Array.isArray(receipts) ? indexUnique(receipts, tab => tab.tabId) : undefined
  const checks = observation.workbench.desktop?.mountedChecks
  const restored = Array.isArray(checks) ? indexUnique(checks, m => position(m?.tabId, m?.regionId)) : undefined
  const matches = observation.workbench.desktop?.mountedRunMatches
  const matchingPositions = Array.isArray(matches) ? indexUnique(matches, m => position(m?.tabId, m?.regionId)) : undefined
  const hosts = settings?.hosts ?? []
  const byHost = indexUnique(hosts, h => h.id)
  const byRuntime = indexUnique(hosts.filter(h => h.runtimeId), h => h.runtimeId)
  const targets = new Map()
  function targetFor(host) {
    if (!targets.has(host.id)) targets.set(host.id, { host })
    return targets.get(host.id)
  }
  // Preserve what the Desktop observed independently of the configured Host.
  // A position alone says nothing about the Run or the reader's lifetime.
  function sourceReceipt(row) {
    if (!row.projection) return
    const source = observedTabs?.get(row.tabId)?.source
    if (typeof source?.ownerInstanceId !== 'string' || !source.ownerInstanceId ||
        !Number.isSafeInteger(source.revision) || source.revision < 0) return
    return matchingPositions?.get(position(row.tabId, row.regionId)) ? 'mountedRun' : 'position'
  }
  // A projection on another Core identifies a route to that Core, not a local Session.
  const evidence = rows.map(row => {
    if (row.kind !== 'agent') return {}
    const p = row.projection
    // An observed projection attests to an occurrence, never to live transport health.
    // The address reader already rejects a conflicting or ambiguous projection receipt.
    const seen = observedTabs?.has(row.tabId)
    if (seen && !p) return {}
    if (p && p.runtimeId !== localId) {
      if (!localId) return {}
      const host = byRuntime.get(p.runtimeId)
      if (host && host.id !== 'local' && byHost.get(host.id) === host) {
        const ownerInstanceId = observedTabs?.get(row.tabId)?.source?.ownerInstanceId
        return { target: targetFor(host), id: p.agentSessionId, ownerInstanceId }
      }
      // A different route (e.g. a mounted Mesh Space) may still be healthy.
      if (observedTabs && Array.isArray(settings?.hosts) && !byRuntime.has(p.runtimeId)) {
        if (sourceReceipt(row) === 'mountedRun') return { mounted: true }
        return { reason: seen ? 'projectionWithoutConfiguredHost' : 'projectionWithoutCurrentReceipt' }
      }
      return {}
    }
    const key = position(p?.tabId ?? row.tabId, p?.regionId ?? row.regionId)
    const id = p?.agentSessionId ?? row.sessionId
    const region = positions.get(key)
    if (!positions.has(key) && Array.isArray(graph?.regions) && !placed.has(id) && !seen && p && localId) {
      return { id, absent: true }
    }
    if (region?.kind !== 'agent' || region.agentSessionId !== id) return {}
    const execution = region.execution
    if (!execution) return execution === null ? { reason: 'missingExecution' } : {}
    const runtimeId = execution.hostId === 'local' ? localId : byHost.get(execution.hostId)?.runtimeId
    if (execution.runtimeId && execution.runtimeId !== runtimeId) return {}
    if (execution.hostId === 'local' && localId) return { id, expectedRun: region.runId }
    const host = byHost.get(execution.hostId)
    if (host?.runtimeId && host.id !== 'local') return { target: targetFor(host) }
    return {}
  })
  // At most one inspection per distinct pinned route. No SSH commands, retries or repairs.
  for (const target of targets.values()) {
    const { id } = target.host
    observeRoute(target, await optional('host:' + id, () => query('settings', 'hosts', 'inspect', '--host=' + id)))
    if (target.failure) report.hosts.push(target.failure)
  }
  const wanted = new Set()
  for (const item of evidence) {
    const { target, id, ownerInstanceId } = item
    // A source address without the same observed owner cannot attest to a remote Run.
    if (!id || (target && (typeof ownerInstanceId !== 'string' || !ownerInstanceId || ownerInstanceId !== target.ownerInstanceId))) continue
    item.route = target?.host.id ?? 'local'
    wanted.add(sessionKey(item.route, id))
  }
  const catalog = await optional('agent-catalog', () => sessionCatalog(query, wanted))
  for (const [index, { id, absent, target, route, reason, mounted }] of evidence.entries()) {
    const current = route && catalog?.(route, id)
    const link = target?.failure
    let outcome = 'unknown'
    if (mounted) outcome = 'mountedSession'
    else if (link) {
      outcome = 'connectionFailure'
      link.regions++
    } else if (absent && current?.state === 'retired' && current.confirmed) outcome = 'retiredProjection'
    else if (!absent && target && current?.confirmed && Object.hasOwn(report.remoteStates, current.state)) {
      outcome = 'remoteSession'
      report.remoteStates[current.state]++
    } else if (!absent && !target && Object.hasOwn(report.localStates, current?.state)) {
      outcome = 'localSession'
      report.localStates[current.state]++
    }
    const unknownReason = outcome === 'unknown'
      ? reason ?? (!target && !absent && current?.missing ? 'localCatalogMiss' : 'other')
      : undefined
    if (unknownReason) unknownReasons[unknownReason]++
    counts[outcome]++
    const { tabId, regionId, projection } = rows[index]
    const receipt = sourceReceipt(rows[index])
    const saved = restored?.get(position(tabId, regionId))?.check
    const failed = (saved === 'accessDenied' && !receipt) || saved === 'sourceTimeout' || saved === 'sourceUnavailable'
    const check = (failed ? projection && observedTabs && !observedTabs.has(tabId) : receipt === 'position') ? saved : undefined
    // A valid Session can now have a different Run. Preserve its state while
    // keeping the saved binding separate, including when no Run was assigned.
    const expected = evidence[index].expectedRun
    const runCheck = outcome === 'localSession' && expected !== undefined
      ? sessionRunAtSource({ agentSessionId: id, runId: expected }, current.session) : undefined
    const action = runCheck === 'otherRun' ? 'verifyOriginalRun' : runCheck === 'sessionOnly'
      ? 'inspectOriginalCreation' : nextAction(outcome, unknownReason, check)
    report.actions[action] = (report.actions[action] ?? 0) + 1
    if (details) {
      report.regions.push({ tabId, regionId, projected: !!projection, outcome, action,
        cleanup: outcome === 'retiredProjection' ? 'desktopRecheck' : 'keep',
        ...(check && { restoreCheck: check }),
        ...(runCheck && { runCheck }),
        ...(receipt && { sourceReceipt: receipt }),
        ...(unknownReason && { unknownReason }),
        ...((outcome === 'localSession' || outcome === 'remoteSession') && { state: current.state }),
        ...((link || outcome === 'remoteSession') && { hostId: target.host.id }) })
    }
  }
  return report
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.slice(2).some(arg => arg !== '--details')) throw new Error('Usage: pnpm package:mac:bindings [--details]')
  try { console.log(JSON.stringify(await reportBindings(read, { details: process.argv.includes('--details') }), null, 2)) }
  catch {
    console.error('Binding report unavailable. Check amux app inspect and the installed CLI. No changes were requested.')
    process.exitCode = 1
  }
}
