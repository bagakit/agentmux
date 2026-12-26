import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError } from './errors.js'

// The v5 decoder has validated the document. Compare the identities in its
// original bytes with the candidate rows, independently of the serializer.
// Only the one-time conversion pays this cost. No history or secrets leave it.
const session = ['agentSessionId', 'hostId', 'run.runId']
const native = ['providerId', 'nativeHandle.kind', 'nativeHandle.providerId', 'nativeHandle.adapterId', 'nativeHandle.sessionId']
const bindings = [
  ['sessions', 'sessions', [...session, ...native]],
  ['retiredAgentSessions', 'retired_sessions', [...session, 'observedAt', ...native.map(path => 'history.' + path)]],
  ['reservations', 'reservations', ['agentSessionId', 'reservationId', 'kind', 'operationId']],
  ['retiredRuns', 'retired_runs', ['runId']]
] as const

function mismatch(table: string): never {
  throw new AgentMuxError('The candidate Session database did not preserve original bindings in ' + table +
    '. The original document is retained. Review the original store before retrying.', 'INVALID_AGENT_SESSION_STORE')
}

export function verifySessionImportBindings(db: DatabaseSync, original: Buffer) {
  const json = original.toString('utf8')
  for (const [collection, table, fields] of bindings) {
    // Table names and field paths are constants. Only the original bytes are bound.
    const differences = fields.map(path =>
      `json_extract(src.value, '$.${path}') IS NOT json_extract(dst.json, '$.${path}')`)
    if (table === 'sessions') {
      // Compare ordered IDs, allowing different JSON spelling of the same string.
      const runs = (doc: string) => `(SELECT json_group_array(json_extract(value, '$.runId')) FROM json_each(${doc}, '$.retiredRuns'))`
      differences.push(`${runs('src.value')} IS NOT ${runs('dst.json')}`)
    }
    const comparison = db.prepare(`
      SELECT count(*) AS originals, (SELECT count(*) FROM ${table}) AS imported,
        count(*) FILTER (WHERE dst.id IS NULL OR ${differences.join(' OR ')}) AS different
      FROM json_each(?, '$.${collection}') src
      LEFT JOIN ${table} dst ON dst.id=json_extract(src.value, '$.${fields[0]}')
    `).get(json)
    if (!comparison || comparison.originals !== comparison.imported || comparison.different !== 0) mismatch(table)
  }

  // Reading through an index can fail even when every Session row survived.
  // Retired Runs of a current Session keep that owner; unbound ones stay null.
  const index = db.prepare(`
    WITH original AS (SELECT value FROM json_each(:document, '$.sessions')),
    expected(run_id, session_id) AS (
      SELECT json_extract(value, '$.run.runId'), json_extract(value, '$.agentSessionId') FROM original
      UNION ALL SELECT json_extract(r.value, '$.runId'), json_extract(s.value, '$.agentSessionId')
        FROM original s, json_each(s.value, '$.retiredRuns') r
      UNION ALL SELECT json_extract(value, '$.runId'), NULL FROM json_each(:document, '$.retiredRuns')
    )
    SELECT count(*) AS originals, (SELECT count(*) FROM run_bindings) AS imported,
      count(*) FILTER (WHERE b.run_id IS NULL OR b.session_id IS NOT e.session_id) AS different
    FROM expected e LEFT JOIN run_bindings b ON e.run_id=b.run_id
  `).get({ ':document': json })
  if (!index || index.originals !== index.imported || index.different !== 0) mismatch('run_bindings')

  const handles = db.prepare(`
    SELECT count(DISTINCT s.id) AS originals, (SELECT count(*) FROM native_bindings) AS imported,
      count(*) FILTER (WHERE b.session_id IS NULL OR
        json_extract(b.native_key, '$[0]') IS NOT json_extract(s.json, '$.nativeHandle.kind') OR
        json_extract(b.native_key, '$[1]') IS NOT coalesce(json_extract(s.json, '$.nativeHandle.providerId'),
          json_extract(s.json, '$.nativeHandle.adapterId')) OR
        json_extract(b.native_key, '$[2]') IS NOT json_extract(s.json, '$.nativeHandle.sessionId')) AS different
    FROM sessions s LEFT JOIN native_bindings b ON b.session_id=s.id
    WHERE json_extract(s.json, '$.nativeHandle.sessionId') IS NOT NULL
  `).get()
  if (!handles || handles.originals !== handles.imported || handles.different !== 0) mismatch('native_bindings')
}
