import type { DatabaseSync } from 'node:sqlite'
import { readContextContent } from '@agentmux/client-ui/agent-markdown'
import { parseContextSignal, type ContextMessagePart, type ContextSignal,
  type UserContextParamsMap, type UserContextResultMap } from '@agentmux/core'
import { personalSignal, revision, textPrefix } from './signals.js'
import { sourceKey } from './sources.js'

type Request = UserContextParamsMap['context.versions']
type Page = UserContextResultMap['context.versions']
type Project = (adapterId: string, event: ContextSignal) => ContextMessagePart[] | undefined

const maxText = 16_384

function display(sequence: number, event: ContextSignal, adapter: string, project: Project): Page['versions'][number] {
  const { at, updatedAt } = event
  const parts = project(adapter,event)
  const visible = !parts?.length && event.resources?.length && event.kind !== 'text'
    ? undefined : readContextContent(event,parts)?.text
  const text = visible ?? ''
  return { sequence, at, ...(updatedAt !== undefined && { updatedAt }), text:textPrefix(text,maxText),
    ...(visible === undefined || text.length > maxText ? { truncated:true } : {}) }
}

export function messageVersions({ source, sequence, limit = 10, before }: Request, project: Project) {
  const key = sourceKey(source)
  let position = before ?? sequence
  let previous: ContextSignal | undefined
  const versions: Page['versions'] = []
  return (db: DatabaseSync, current: ContextSignal, through: number): Page | undefined => {
    if (!previous) {
      previous = current
      if (before === undefined) versions.push(display(sequence,current,source.adapterId,project))
    }
    // Inclusive at the page boundary only for deduplicating a promotion
    // from the private to the shared table. Never expose the cursor itself.
    const rows = db.prepare(`SELECT e.seq,p.data FROM edit_lookup e
      CROSS JOIN past_signals p ON p.seq=e.seq AND p.source=e.source
      WHERE e.source=? AND e.native=? AND e.seq<=? AND e.seq>? ORDER BY e.seq DESC LIMIT ?`)
      .all(key,current.id,position,through,limit+2)
    for (const row of rows) {
      const seq = Number(row.seq)
      position = seq-1
      const event = personalSignal(parseContextSignal(JSON.parse(String(row.data))))
      if (event.id !== current.id || event.senderId !== current.senderId || event.at !== current.at ||
          event.retained || event.deleted || event.kind === 'document') continue
      if (seq === before || revision(event) === revision(previous) &&
          event.edited === previous.edited && event.kind === previous.kind && event.text === previous.text) {
        previous = event
        continue
      }
      if (versions.length === limit) return { source, sequence, versions, next:versions.at(-1)!.sequence }
      versions.push(display(seq,event,source.adapterId,project))
      previous = event
    }
    if (!through && rows.length < limit+2) return { source, sequence, versions, next:null }
  }
}
