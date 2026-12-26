import { useEffect, useRef, useState } from 'react'
import { deferAutomaticProfileLookup, sameConnectionApplication, channelMetadataSubjectKey, type ChannelMetadataEntry, type ChannelMetadataResult, type ConnectionRecord } from '@agentmux/core/connections'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { ConnectorEntityIdentity, ConnectorIdentityField } from '../ConnectorEntityIdentity'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../../lib/api'
import { refreshConnectorProfile } from '../../lib/use-connector-room-name'
import type { ConnectionSettingsPort } from '../../lib/connection-settings-port'

const LoadingIcon = semanticIconComponent('status.loading'), RefreshIcon = semanticIconComponent('action.refresh')
const reasons = {
  'source-unconfirmed': 'Platform lookup unconfirmed',
  'access-denied': 'Outside this bot’s directory access',
  'rate-limited': 'Platform busy · try again later',
  'timed-out': 'Lookup timed out',
  'identity-mismatch': 'Returned ID did not match',
  'not-visible': 'No profile returned for this bot',
  'adapter-unavailable': 'Profile lookup unavailable',
  'credential-unavailable': 'Bot credential unavailable',
  'storage-unconfirmed': 'Couldn’t read saved details',
  'unsupported-actor': 'Profile lookup unsupported for this ID',
  'not-observed': 'No saved profile'
}
const keyOf = (entry: ChannelMetadataEntry) => channelMetadataSubjectKey(entry.subject)
const missing = (entry: ChannelMetadataEntry) => !entry.observation.profile && !!entry.cacheRevision &&
  entry.observation.reason !== 'unsupported-actor'

/** The Channel owns the cache. Only an expanded page may request missing platform details. */
export function ChannelMetadataPanel({ connection, active, connections = api.connections }: { connection: ConnectionRecord; active: boolean; connections?: ConnectionSettingsPort }) {
  const [open, setOpen] = useState(false), [kind, setKind] = useState<'actor' | 'conversation'>('actor')
  const [entries, setEntries] = useState<ChannelMetadataEntry[]>([]), [next, setNext] = useState<string | null>(null)
  const [busy, setBusy] = useState(''), [issue, setIssue] = useState('')
  const { connectionId, application, enabled } = connection.config
  const scope = JSON.stringify([connectionId, connection.revision, application.domain, application.appId, application.issuer])
  const generation = useRef(0), attempted = useRef(new Set<string>())
  function checkOwner(result: Omit<ChannelMetadataResult, 'entry'>) {
    if (result.connectionId !== connectionId || result.connectionRevision !== connection.revision ||
        !sameConnectionApplication(result.application, application)) throw new Error('The bot changed. Reopen this connection to check its profiles.')
  }

  async function update(rows: ChannelMetadataEntry[], action: 'refresh' | 'clear', request = ++generation.current) {
    const queue = rows.values()
    setBusy(action === 'clear' ? 'Clearing saved profile…' : rows.length === 1 ? 'Refreshing profile…' : 'Checking missing profiles…')
    setIssue('')
    async function worker() {
      while (request === generation.current) {
        const item = queue.next()
        if (item.done) return
        const entry = item.value, key = keyOf(entry)
        attempted.current.add(key)
        try {
          const input = { connectionId, expectedConnectionRevision: connection.revision, subject: entry.subject }
          const result = action === 'refresh' ? await refreshConnectorProfile(input, undefined, connections.call)
            : await connections.call('connection.metadata.clear', { ...input, expectedCacheRevision: entry.cacheRevision })
          if (request !== generation.current) return
          checkOwner(result)
          if (keyOf(result.entry) !== key) throw new Error('The returned profile belongs to another ID.')
          setEntries(previous => previous.map(value => keyOf(value) === key ? result.entry : value))
        } catch (error) { if (request === generation.current) setIssue(presentError(error)) }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, rows.length) }, worker))
    if (request === generation.current) setBusy('')
  }

  async function read(cursor?: string) {
    const request = ++generation.current
    setBusy('Reading saved profiles…'); setIssue('')
    try {
      const result = await connections.call('connection.metadata.ls', { connectionId, kind, limit: 10, ...(cursor ? { cursor } : {}) })
      if (request !== generation.current) return
      checkOwner(result)
      setEntries(previous => cursor ? [...previous, ...result.entries] : result.entries)
      setNext(result.next)
      const pending = result.entries.filter(entry => missing(entry) && !attempted.current.has(keyOf(entry)) &&
        !deferAutomaticProfileLookup(entry.observation) &&
        ['not-observed', 'source-unconfirmed', 'access-denied', 'rate-limited', 'timed-out'].includes(entry.observation.reason ?? ''))
      if (enabled && pending.length) await update(pending, 'refresh', request)
    } catch (error) { if (request === generation.current) setIssue(presentError(error)) }
    finally { if (request === generation.current) setBusy('') }
  }

  useEffect(() => { attempted.current.clear() }, [scope, connections])
  useEffect(() => {
    setEntries([]); setNext(null); setIssue(''); setBusy('')
    if (active && open) void read()
    return () => { generation.current++ }
  }, [scope, kind, active, open, connections])

  const unresolved = entries.filter(missing)
  const denied = entries.some(entry => entry.observation.reason === 'access-denied')
  return <details className="channel-metadata" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>People & group profiles</summary>
    {open ? <div className="channel-metadata__body">
      <div className="channel-metadata__toolbar">
        <div role="group" aria-label="Profile type">
          <button className="small-button" aria-pressed={kind === 'actor'} onClick={() => setKind('actor')}>People</button>
          <button className="small-button" aria-pressed={kind === 'conversation'} onClick={() => setKind('conversation')}>Groups</button>
        </div>
        <button className="small-button" disabled={!!busy} onClick={() => void read()}><RefreshIcon size={13} />Reload saved</button>
      </div>
      {entries.length ? <ul aria-busy={!!busy}>{entries.map(entry => {
        const { profile, reason, freshness } = entry.observation
        const subject = entry.subject, person = subject.kind === 'actor'
        const id = person ? subject.actor.userId : subject.externalConversationId
        const key = keyOf(entry), identity = JSON.stringify([scope, key])
        const fallback = entry.cacheRevision ? (person ? 'Person' : 'Group') + ' · …' + id.slice(-6) : 'Profile not observed'
        const status = reason ? reasons[reason] : freshness === 'stale' ? 'Earlier profile' : !profile ? 'No saved profile' : null
        return <li key={key}>
          <div className="channel-metadata__identity">
            <ConnectorEntityIdentity identityKey={identity} kind={person ? 'person' : 'group'}
              name={profile?.name} missingName={fallback} avatarUrl={profile?.avatarUrl}
              status={status && <span title={reason}>{profile && reason ? 'Earlier profile · ' : ''}{status}</span>}
              secondary={<ConnectorIdentityField identityKey={identity} label={person ? subject.actor.idType : 'Group ID'} value={id} compact />} />
          </div>
          <div className="channel-metadata__actions" role="group" aria-label={profile?.name ?? id}>
            <button className="small-button" disabled={!!busy} onClick={() => void update([entry], 'refresh')}>{reason === 'access-denied' ? 'Recheck' : 'Refresh'}</button>
            {profile && entry.cacheRevision ? <button className="small-button" disabled={!!busy} onClick={() => void update([entry], 'clear')}>Clear saved profile</button> : null}
          </div>
        </li>
      })}</ul> : !busy && !issue ? <p>No saved {kind === 'actor' ? 'people' : 'group'} profiles yet.</p> : null}
      {busy ? <p className="channel-metadata__status" role="status"><LoadingIcon size={13} animation="spin" />{busy}</p>
        : denied || unresolved.length ? <div className="channel-metadata__retry">
          <span>{denied ? 'Check the bot’s directory access on the platform, then recheck affected people.'
            : `Only IDs are available for some ${kind === 'actor' ? 'people' : 'groups'}.`}</span>
          {unresolved.length > 0 && !(unresolved.length === 1 && unresolved[0]?.observation.reason === 'access-denied') && <button className="small-button" onClick={() => void update(unresolved, 'refresh')}>Retry missing ({unresolved.length})</button>}
        </div> : null}
      {issue ? <p className="channel-metadata__issue" role="status">{issue}</p> : null}
      {next ? <button className="small-button" disabled={!!busy} onClick={() => void read(next)}>Read more profiles</button> : null}
      {entries.length ? <p>Refresh checks the platform. Clearing a profile keeps messages, identities and connections.</p> : null}
    </div> : null}
  </details>
}
