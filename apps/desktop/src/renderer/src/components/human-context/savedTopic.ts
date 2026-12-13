import { useEffect, useMemo, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { HumanSource } from '@agentmux/core'
import { api } from '../../lib/api'
import type { Message } from './inboxPages'
import { messageTimeline, type MessageThread } from './messageThreads'

type Cursor = { after:number; beforeAt:number }
type Lookup = { key:string; rows:Message[]; cursor?:Cursor; busy:boolean; error?:string }

// Only a recorded handle can start an independent lookup. Parent-only chains
// still use the nearby chat for context, not a fabricated platform handle.
export function useSavedTopic(item: HumanSource, opened: MessageThread | undefined, selected?: string) {
  const topicId = opened?.rows.find(row => row.threadId)?.threadId
  const { adapterId, accountId, channelId } = item.source
  const key = JSON.stringify([adapterId,accountId,channelId,item.revision,topicId])
  const [lookup, set] = useState<Lookup>()
  const current = opened && lookup?.key === key ? lookup : undefined
  useEffect(() => {
    if (!current) { set(undefined); return }
    if (!topicId || !current.busy) return
    let active = true
    void api.userContext.call('context.history',{
      source:{adapterId,accountId,channelId}, recent:true, order:'sent', bodies:true, topicId, limit:20, ...current.cursor
    }).then(({events,next}) => {
      if (!active) return
      const tail = events.at(-1)
      set({key, rows:current.rows.concat(events),busy:false,
        ...(tail && next !== null && {cursor:{after:next,beforeAt:tail.at}})})
    },error => {
      if (active) set({...current,busy:false,error:presentError(error) || 'Could not read this topic.'})
    })
    return () => { active = false }
  },[current,key,adapterId,accountId,channelId,topicId])
  const topic = useMemo(() => {
    if (!opened || !current?.rows.length || !selected) return opened
    const rows = new Map(opened.rows.map(row=>[row.id,row]))
    for (const row of current.rows) rows.set(row.id,row)
    return messageTimeline([...rows.values()]).byMessage.get(selected) ?? opened
  },[opened,current,selected])
  return { topic, topicId, current, reload: () => set({key,busy:true,rows:[]}), read: () => {
    if (!current?.busy) set({key,busy:true,rows:current?.rows ?? [],...(current?.cursor && {cursor:current.cursor})})
  } }
}
