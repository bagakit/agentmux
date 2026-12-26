import { AgentMuxError } from '@agentmux/core'
import { sameConnectionApplication } from '@agentmux/core/connections'
import type { ConnectionActor, ConnectionApplication, ConnectionApiOperation, ConnectionApiRequest, ConnectionApiResponse, MeetingPage } from '@agentmux/core/connections'

export type MeetingInvitation = { eventId:string; number:string; meetingId?:string; callId:string; inviter:ConnectionActor; at:number }
type Refusal = {status:'refused'; code:number} | {status:'unknown'}
export interface MeetingAdapter {
  /** Parse locally for this exact bot. Never follow the link or forward its query. */
  numberFromLink?(link:string, application:ConnectionApplication): string | undefined
  join(number:string, invitation?:MeetingInvitation): ConnectionApiRequest
  leave(meetingId:string): ConnectionApiRequest
  events(meetingId:string, cursor?:string): ConnectionApiRequest
  joined(operation:ConnectionApiOperation, expected?:{number:string; meetingId?:string}): {status:'accepted'; meetingId:string} | Refusal
  left(operation:ConnectionApiOperation): {status:'left'} | Refusal
  page(response:ConnectionApiResponse, meetingId:string): {status:'page'; page:MeetingPage} | Refusal
}

/** A single live opt-in. No listener or stored invitation survives the call. */
export class MeetingInvitations {
  private readonly waiting = new Map<string,(invite:MeetingInvitation)=>void>()
  receive(connection:string, invite:MeetingInvitation) {
    this.waiting.get(connection)?.(invite)
  }
  wait(connection:string, owner:ConnectionActor, signal?:AbortSignal) {
    signal?.throwIfAborted()
    if (this.waiting.has(connection)) throw new AgentMuxError('Already waiting for an invitation on this bot.', 'MEETING_ALREADY_WAITING')
    const started = Date.now(), duration = 20_000
    return new Promise<MeetingInvitation | undefined>((resolve,reject) => {
      const finish = (invite?:MeetingInvitation) => {
        this.waiting.delete(connection)
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        if (signal?.aborted) reject(signal.reason)
        else resolve(invite)
      }
      const cancel = () => finish()
      const timer = setTimeout(cancel,duration)
      this.waiting.set(connection, invite => {
        const now = Date.now()
        if (now >= started + duration) return finish()
        if (!Number.isSafeInteger(invite.at) || invite.at < started || invite.at > now || invite.inviter.idType !== owner.idType ||
          invite.inviter.userId !== owner.userId || !sameConnectionApplication(invite.inviter.application, owner.application)) return
        finish(invite)
      })
      signal?.addEventListener('abort',cancel,{once:true})
    })
  }
}
