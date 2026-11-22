import { useEffect, useRef, useState } from 'react'
import { NativeSelect } from '@agentmux/client-ui/input'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { sameConnectionApplication } from '@agentmux/core/connections'
import { moteMainAccount, type MoteChatConfiguration, type MoteChatEvent } from '@agentmux/core/mote-chat'
import type { ConnectionHostingTarget } from '../../../shared/contracts'
import { api } from '../lib/api'

export function MoteMainAccount({ configuration, hostingTarget, botLabel, busy, onChoose }: {
  configuration: MoteChatConfiguration
  hostingTarget: ConnectionHostingTarget
  botLabel: string
  busy: boolean
  onChoose(message: { ingressId: string } | null): void
}) {
  const [open, setOpen] = useState(false), [reading, setReading] = useState(false), [issue, setIssue] = useState('')
  const [messages, setMessages] = useState<MoteChatEvent[]>([]), [next, setNext] = useState<string | null>(null)
  const [selected, setSelected] = useState<MoteChatEvent | null>(null)
  const generation = useRef(0)
  useEffect(() => () => { generation.current++ }, [])

  async function read(cursor?: string) {
    const epoch = ++generation.current
    setReading(true); setIssue('')
    try {
      const page = await api.moteChat.call('space.mote.chat.events', { target: configuration.target, order: 'recent', limit: 20, ...(cursor ? { cursor } : {}) }, hostingTarget)
      if (epoch !== generation.current) return
      if (!page.application || !configuration.values.connection || !sameConnectionApplication(page.application, configuration.values.connection.application)) {
        throw new Error('The saved bot changed. Refresh chat settings to read its private messages.')
      }
      const matching = page.events.filter(event => event.conversationKind === 'direct' && sameConnectionApplication(event.application, page.application!))
      setMessages(current => cursor ? [...current, ...matching] : matching); setNext(page.next); setSelected(null)
    } catch (error) {
      if (epoch === generation.current) setIssue(presentError(error))
    } finally { if (epoch === generation.current) setReading(false) }
  }
  const description = (event: MoteChatEvent) => event.authorName
    ? `${event.authorName} · ${event.author.userId}`
    : event.author.userId

  return <div className="mote-main-account">
    <div className="mote-chat-actions">
      <Button type="button" disabled={busy} onClick={() => { setOpen(!open); if (!open) void read(); else { generation.current++; setReading(false) } }}>
        {open ? 'Hide messages' : moteMainAccount(configuration) ? 'Change linked account' : 'Link my account'}
      </Button>
      {moteMainAccount(configuration) ? <Button type="button" disabled={busy} onClick={() => onChoose(null)}>Unlink my account</Button> : null}
    </div>
    {open ? <div aria-busy={reading}>
      <p className="mote-details__hint">Send {botLabel} a private message or select one you already sent. Only link an account you recognize. Its new private messages can enter Main.</p>
      {messages.length ? <label className="settings-field"><span>Your private message</span><NativeSelect aria-label="Private message from my account" value={selected?.ingressId ?? ''} onChange={event => setSelected(messages.find(message => message.ingressId === event.target.value) ?? null)}>
        <option value="">Choose your message</option>
        {messages.map(message => <option key={message.ingressId} value={message.ingressId}>{description(message)} · {message.externalText?.trim().slice(0, 60) || 'Private message'}</option>)}
      </NativeSelect></label> : !reading && !issue ? <p role="status">No private messages on this page.</p> : null}
      {issue ? <p role="status" className="mote-details__issue">{issue}</p> : null}
      <div className="mote-chat-actions">
        {selected ? <Button type="button" variant="primary" disabled={busy} onClick={() => onChoose({ ingressId: selected.ingressId })}>Use my account for Main</Button> : null}
        <Button type="button" disabled={reading} onClick={() => void read()}>{reading ? 'Reading messages…' : 'Refresh messages'}</Button>
        {next ? <Button type="button" disabled={reading} onClick={() => void read(next)}>More messages</Button> : null}
      </div>
    </div> : null}
  </div>
}
