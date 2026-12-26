import { AgentMuxError, type UserContextCaller, type UserContextParamsMap, type UserContextResultMap } from '@agentmux/core'
import type { ContextStore } from '../store.js'
import { textPrefix } from './signals.js'

const lifetime = 5 * 60_000
const grantKey = (agentSessionId: string, url: string) => JSON.stringify([agentSessionId,url])
type Grant = {
  sequence: number; sourceKey: string; id: string; generation: number
  expiresAt: number; timer: NodeJS.Timeout
}

function denied(): never {
  throw new AgentMuxError('Ask the local user to share this saved message version with the exact local Agent Session.', 'CONTROL_PERMISSION_DENIED')
}

/** Local to this Host instance. A grant contains a version pin, never message
 * data, account credentials, a Mote role, or permission to access a chat. */
export class LinkGrants {
  private readonly active = new Map<string, Grant>()
  constructor(private readonly store: ContextStore) {}

  close() {
    for (const grant of this.active.values()) clearTimeout(grant.timer)
    this.active.clear()
  }

  share({url,agentSessionId,sequence,allow}: UserContextParamsMap['context.share-link']): UserContextResultMap['context.share-link'] {
    if (this.store.signal.aborted) denied()
    const key = grantKey(agentSessionId,url)
    const prior = this.active.get(key)
    if (!allow) {
      // A stale removal cannot revoke a newer message version. No archive
      // lookup or live recipient is necessary to discard an old grant.
      if (prior?.sequence === sequence) {
        clearTimeout(prior.timer)
        this.active.delete(key)
      }
      return {url,agentSessionId,sequence,allowed:false,expiresAt:null}
    }
    const {sourceKey,generation,event} = this.original(url,sequence)
    const expiresAt = Date.now() + lifetime
    const timer = setTimeout(() => {
      if (this.active.get(key) === grant) this.active.delete(key)
    },lifetime)
    timer.unref()
    const grant = {sourceKey,generation,id:event.id,sequence,expiresAt,timer}
    if (prior) clearTimeout(prior.timer)
    this.active.set(key,grant)
    return {url,agentSessionId,sequence,allowed:true,expiresAt}
  }

  private original(url: string, sequence: number, pin?: Grant) {
    try { return this.store.linkedSignal(url,sequence,pin) }
    catch { return denied() } // Do not distinguish a missing object from a stale grant.
  }

  async read({url}: UserContextParamsMap['context.read-link'], caller: UserContextCaller): Promise<UserContextResultMap['context.read-link']> {
    // Capture the specific grant before yielding. Even a same-ms replacement
    // for this exact session and URL cannot authorize a pending older read.
    const agentSessionId = caller.agent?.agentSessionId
    if (!agentSessionId || caller.agent?.hostId !== 'local') denied()
    const key = grantKey(agentSessionId,url)
    const grant = this.active.get(key)
    await caller.assertCurrent()
    if (!grant) denied()
    const check = () => {
      if (this.store.signal.aborted || caller.signal?.aborted || caller.agent?.hostId !== 'local' ||
        caller.agent.agentSessionId !== agentSessionId || this.active.get(key) !== grant || Date.now() >= grant.expiresAt) denied()
      const {event} = this.original(url,grant.sequence,grant)
      // A synchronous archive read can itself straddle the deadline.
      if (Date.now() >= grant.expiresAt) denied()
      return event
    }
    const event = check()
    const text = textPrefix(event.text,16_384)
    const scope = JSON.stringify(['context.read-link',agentSessionId])
    caller.beforeReply?.({target:scope,scope,withRole:work=>work(),authorize:()=>caller.assertCurrent(),check:()=>{ check() }})
    return { url, sequence:grant.sequence, kind:event.kind, at:event.at, text, truncated:text.length < event.text.length,
      hasParent:!!event.parentId, hasThreadKey:!!event.threadId,
      ...(event.updatedAt !== undefined && { updatedAt:event.updatedAt }) }
  }
}
