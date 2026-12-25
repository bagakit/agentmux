// Explicit, read-only follow-up. No installation phase calls this script or waits for a Host.
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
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

// Only retain matching local identities. A partial catalog cannot prove retirement.
async function localCatalog(query, wanted) {
  const found = [], seen = new Set(), uncertain = new Set()
  let complete = true
  if (wanted.size) {
    let cursor
    do {
      const page = await query('agent', 'ls', '--limit', '500', ...(cursor ? ['--cursor=' + cursor] : []))
      // A page can succeed while a local catalog source is unavailable. A
      // status issue for another Session does not erase this Session's facts.
      if (!Array.isArray(page.errors)) complete = false
      else for (const issue of page.errors) {
        if (issue.hostId !== 'local') continue
        if (!issue.agentSessionId) complete = false
        else uncertain.add(issue.agentSessionId)
      }
      for (const { routeHostId, session, run } of [...page.sessions, ...page.unavailableSessions]) {
        const id = session.agentSessionId
        if (wanted.has(id) && routeHostId === 'local' && session.hostId === 'local') {
          const state = run?.agentSessionId === id && run.runId && run.runId === session.run?.runId ? run.state : undefined
          found.push({ id, state })
        }
      }
      for (const record of page.retired) {
        const id = record.agentSessionId
        if (wanted.has(id) && record.hostId === 'local' && record.routeHostId === 'local' && record.state === 'retired')
          found.push({ id, state: 'retired' })
      }
      cursor = page.nextCursor
      if (cursor !== null && (typeof cursor !== 'string' || !cursor || seen.has(cursor)))
        throw new Error('Invalid discovery cursor')
      seen.add(cursor)
    } while (cursor)
  }
  const entries = indexUnique(found, record => record.id)
  return { entries, confirmed: id => complete && !uncertain.has(id) }
}

function failedTransport(host, report) {
  if (report?.routeHostId !== host.id || report.configuration?.id !== host.id ||
      !host.runtimeId || report.configuration.runtimeId !== host.runtimeId ||
      report.owner?.state !== 'unavailable' || report.remoteTransport?.state !== 'disconnected') return
  const code = report.diagnostics?.state === 'unavailable' && report.diagnostics.code
  if (code === 'CONTROL_CONNECTION_FAILED' || code === 'CONTROL_TIMEOUT') return code
}

export async function reportBindings(query = read, { details = false } = {}) {
  const { observation } = await query('app', 'inspect')
  const rows = unconfirmedBindings(observation.workbench)
  const counts = { retiredProjection: 0, localSession: 0, connectionFailure: 0, unknown: 0 }
  const unknownReasons = { localCatalogMiss: 0, missingExecution: 0,
    projectionWithoutConfiguredHost: 0, projectionWithoutCurrentReceipt: 0, other: 0 }
  const report = { observedAt: new Date().toISOString(), total: rows.length,
    projections: rows.filter(row => row.projection).length, counts, unknownReasons,
    localStates: { running: 0, exited: 0, interrupted: 0 }, hosts: [], unavailable: [] }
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
  const observedTabs = Array.isArray(receipts) ? new Set(receipts.map(tab => tab.tabId)) : undefined
  const hosts = settings?.hosts ?? []
  const byHost = indexUnique(hosts, h => h.id)
  const byRuntime = indexUnique(hosts.filter(h => h.runtimeId), h => h.runtimeId)
  const targets = new Map(), wanted = new Set()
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
        targets.set(host.id, host)
        return { host }
      }
      // A different route (e.g. a mounted Mesh Space) may still be healthy.
      if (observedTabs && Array.isArray(settings?.hosts) && !byRuntime.has(p.runtimeId))
        return { reason: seen ? 'projectionWithoutConfiguredHost' : 'projectionWithoutCurrentReceipt' }
      return {}
    }
    const key = position(p?.tabId ?? row.tabId, p?.regionId ?? row.regionId)
    const id = p?.agentSessionId ?? row.sessionId
    const region = positions.get(key)
    if (!positions.has(key) && Array.isArray(graph?.regions) && !placed.has(id) && !seen && p && localId) {
      wanted.add(id)
      return { id, absent: true }
    }
    if (region?.kind !== 'agent' || region.agentSessionId !== id) return {}
    const execution = region.execution
    if (!execution) return execution === null ? { reason: 'missingExecution' } : {}
    const runtimeId = execution.hostId === 'local' ? localId : byHost.get(execution.hostId)?.runtimeId
    if (execution.runtimeId && execution.runtimeId !== runtimeId) return {}
    if (execution.hostId === 'local' && localId) {
      wanted.add(id)
      return { id }
    }
    const host = byHost.get(execution.hostId)
    if (host?.runtimeId && host.id !== 'local') {
      targets.set(host.id, host)
      return { host }
    }
    return {}
  })
  const failed = new Map()
  const catalog = await optional('agent-catalog', () => localCatalog(query, wanted))
  // At most one inspection per distinct pinned route. No SSH commands, retries or repairs.
  for (const host of targets.values()) {
    const result = await optional('host:' + host.id, () => query('settings', 'hosts', 'inspect', '--host=' + host.id))
    const code = failedTransport(host, result)
    if (code) {
      const summary = { hostId: host.id, code, regions: 0 }
      failed.set(host.id, summary)
      report.hosts.push(summary)
    }
  }
  for (const [index, { id, absent, host, reason }] of evidence.entries()) {
    const current = catalog?.entries.get(id)
    const link = host && failed.get(host.id)
    let outcome = 'unknown'
    if (link) {
      outcome = 'connectionFailure'
      link.regions++
    } else if (absent && current?.state === 'retired' && catalog.confirmed(id)) outcome = 'retiredProjection'
    else if (!absent && Object.hasOwn(report.localStates, current?.state)) {
      outcome = 'localSession'
      report.localStates[current.state]++
    }
    const unknownReason = outcome === 'unknown'
      ? reason ?? (id && !absent && catalog?.confirmed(id) && !catalog.entries.has(id) ? 'localCatalogMiss' : 'other')
      : undefined
    if (unknownReason) unknownReasons[unknownReason]++
    counts[outcome]++
    if (details) {
      const { tabId, regionId, projection } = rows[index]
      report.regions.push({ tabId, regionId, projected: !!projection, outcome,
        ...(unknownReason && { unknownReason }),
        ...(outcome === 'localSession' && { state: current.state }), ...(link && { hostId: link.hostId }) })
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
