import { randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { UserContextParamsMap } from '@agentmux/core'

type History = UserContextParamsMap['context.history']
type Check = { scope: string; location: string; through: number }
const capacity = 256
const connections = new WeakMap<DatabaseSync, { schema: number; checks: Map<string, Check> }>()

// Connection-local evidence only. Keep neither bodies nor an archive of edits.
// SQLite rolls these witnesses back together with the originating write.
function observe(db: DatabaseSync, schema: number) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(t => t.name))
  db.exec(`CREATE TEMP TABLE IF NOT EXISTS history_writes (
    n INTEGER PRIMARY KEY, scope TEXT, at INTEGER, seq INTEGER);
    CREATE TEMP TRIGGER IF NOT EXISTS bound_history_writes AFTER INSERT ON history_writes
    BEGIN DELETE FROM history_writes WHERE n=new.n-${capacity}; END;`)
  function watch(table: string, witness: (row: string) => string, required: string[], fields = '', projected = false) {
    if (!tables.has(table)) return
    // SQLite accepts trigger definitions referencing missing columns, then
    // fails the original write. Never attach those references to an older
    // table. A coarse invalidation can still protect the reader.
    const names = new Set(db.prepare(`PRAGMA main.table_info(${table})`).all().map(field => field.name))
    if (required.some(name => !names.has(name))) {
      witness = () => 'NULL,NULL,NULL'
      fields = ''
      projected = false
    }
    for (const action of ['INSERT','DELETE','UPDATE']) {
      const row = action === 'DELETE' ? 'old' : 'new'
      const columns = action === 'UPDATE' && fields ? ' OF ' + fields : ''
      // A pending claim and its cleanup carry no projected reaction or detail.
      const visible = !projected ? '' : action === 'UPDATE'
        ? ' WHEN old.data IS NOT new.data OR old.seq IS NOT new.seq' : ` WHEN ${row}.data IS NOT NULL`
      // A rewrite can move a version between positions or source keys.
      // Retain both sides even when the usual writer preserves sent time.
      const values = action === 'UPDATE' ? `(${witness('old')}),(${witness('new')})` : `(${witness(row)})`
      // A migration can rename the old table with its attached triggers.
      db.exec(`DROP TRIGGER IF EXISTS temp.history_${table}_${action};
        CREATE TEMP TRIGGER history_${table}_${action}
        AFTER ${action}${columns} ON main.${table}${visible} BEGIN
          INSERT INTO history_writes(scope,at,seq) VALUES ${values};
        END;`)
    }
  }
  // Never join another application table during a write. On retirement the
  // old sent position is still available, even if the version is about to go.
  for (const table of ['signals','personal_signals'])
    watch(table, row => `${row}.source,${sent(row)},NULL`,['source','data'])
  for (const [table,column] of Object.entries({
    personal_signal_hints:'hints', personal_mention_bindings:'bindings',
    personal_reactions:'data', personal_message_details:'data'
  })) watch(table, row => `NULL,NULL,${row}.seq`, ['seq',column], column + ',seq,source,native', column === 'data')
  // Names and receipts can affect several messages. Do not narrow an
  // account change or an unlocated receipt to a particular page.
  for (const table of ['personal_signatures','personal_people','personal_people_details'])
    watch(table, row => `${row}.account,NULL,NULL`,['account'],table === 'personal_people' ? 'name,image,observed' : '')
  for (const table of ['context_ready','hook_hits','hook_batches'])
    watch(table, () => 'NULL,NULL,NULL',[],table === 'hook_batches' ? 'status,event' : '')
  const state = { schema, checks:new Map<string, Check>() }
  connections.set(db,state)
  return state
}

function sent(row: string) {
  return `CASE WHEN json_valid(${row}.data) THEN CASE WHEN json_type(${row}.data,'$.at')='integer'
    THEN json_extract(${row}.data,'$.at') END END`
}

/** Only the same view of this connection may retain unaffected rows. Unknown
 * projections, another writer, a missed interval or a restart require a full
 * reread. Failure of this optional index must not prevent a history read. */
export function historyChanges(db: DatabaseSync, key: string, request: History) {
  if (!request.checkpoint) return
  try {
    const schema = Number(db.prepare('PRAGMA main.schema_version').get()!.schema_version)
    const cached = connections.get(db)
    const { checks } = cached?.schema === schema ? cached : observe(db,schema)
    const { source, anchor, expectedVersion, rich, reactions, presentation, checkpoint: prior } = request
    const policy = db.prepare('SELECT generation,enabled,retention FROM personal_sources WHERE source=?').get(key)
    const epoch = db.prepare('PRAGMA main.data_version').get()!.data_version
    const scope = JSON.stringify([key, policy, epoch, rich, reactions, presentation])
    const location = JSON.stringify([anchor,expectedVersion])
    const previous = prior === true ? undefined : checks.get(prior)
    const through = Number(db.prepare('SELECT coalesce(max(n),0) AS last FROM history_writes').get()!.last)
    let changed: { from: number; to: number } | null | undefined
    // An older continuation deliberately omits the anchor. It may check the
    // source against the last verified center but cannot authorize a new one.
    if (previous?.scope === scope && (request.after !== undefined || previous.location === location) &&
        previous.through <= through && through - previous.through <= capacity) {
      if (previous.through === through) changed = null
      else changed = changedRange(db,key,JSON.stringify([source.adapterId,source.accountId]),previous.through)
    }
    const checkpoint = randomBytes(32).toString('hex')
    if (checks.size >= capacity) checks.delete(checks.keys().next().value!)
    checks.set(checkpoint,{scope,location,through})
    return { checkpoint, ...(changed !== undefined && {changed}) }
  } catch {
    connections.delete(db)
    return
  }
}

function changedRange(db: DatabaseSync, key: string, account: string, since: number) {
  // Resolve optional details by primary key only on a requested check.
  // A retired row has its own timestamped deletion in the same interval.
  const bounds = db.prepare(`SELECT min(at) AS lo,max(at) AS hi,count(*) AS total,count(at) AS dated FROM (
    SELECT at FROM history_writes WHERE n>$since AND seq IS NULL AND (scope=$key OR scope=$account OR scope IS NULL)
    UNION ALL SELECT ${sent('s')} FROM history_writes w CROSS JOIN signals s
      WHERE w.n>$since AND w.seq=s.seq AND s.source=$key
    UNION ALL SELECT ${sent('s')} FROM history_writes w CROSS JOIN personal_signals s
      WHERE w.n>$since AND w.seq=s.seq AND s.source=$key)`).get({$since:since,$key:key,$account:account})!
  if (!bounds.total) return null
  if (bounds.total === bounds.dated && Number(bounds.lo) >= 0 && Number.isSafeInteger(bounds.hi))
    return {from:Number(bounds.lo),to:Number(bounds.hi)}
}
