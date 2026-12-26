import { useEffect, useRef, useState } from 'react'
import { deferAutomaticProfileLookup, sameConnectionApplication, channelMetadataSubjectKey, type ChannelProfileOrigin, type ChannelProfileTrace, type ChannelMemberActivity, type ChannelMetadataListResult, type ChannelMetadataEntry, type ChannelMetadataResult, type ConnectionRecord } from '@agentmux/core/connections'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { ConnectorEntityIdentity, ConnectorIdentityField } from '../ConnectorEntityIdentity'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../../lib/api'
import { refreshConnectorProfile } from '../../lib/use-connector-room-name'
import type { ConnectionSettingsPort } from '../../lib/connection-settings-port'

const LoadingIcon = semanticIconComponent('status.loading'), RefreshIcon = semanticIconComponent('action.refresh')
const activityLabels = {
  message: 'Sent a message',
  action: 'Interaction recorded',
  lookup: 'Profile lookup only',
  unknown: 'Activity unknown'
} satisfies Record<ChannelMemberActivity, string>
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

const sourceLabels = {
  'incoming-message': 'Incoming message', 'incoming-action': 'Incoming action',
  'member-list': 'Group members', 'on-demand': 'Automatic lookup', refresh: 'Manual refresh'
}
function originText(origin?: ChannelProfileOrigin, latest?: ChannelProfileOrigin) {
  if (!origin) return 'Unknown'
  if (latest && latest.kind === origin.kind && latest.at === origin.at && latest.externalConversationId === origin.externalConversationId)
    return 'Confirmed at latest check'
  return <>{sourceLabels[origin.kind]} · {new Date(origin.at).toLocaleString()}
    {origin.externalConversationId && <span>Chat ID · {origin.externalConversationId}</span>}</>
}

function ProfileSource({ read, entry }: { read: () => Promise<ChannelProfileTrace | null>; entry: ChannelMetadataEntry }) {
  const [source, setSource] = useState<ChannelProfileTrace | null>(), [issue, setIssue] = useState('')
  const pending = useRef(false), [opened, setOpened] = useState(false)
  async function load() {
    if (pending.current || source !== undefined) return
    setOpened(true)
    pending.current = true
    setIssue('')
    try { setSource(await read()) }
    catch (error) { setIssue(presentError(error)) }
    finally { pending.current = false }
  }
  const profile = entry.observation.profile
  return <details className="channel-metadata__source" onToggle={event => { if (event.currentTarget.open) void load() }}>
    <summary>Profile source</summary>
    {opened && (source ? <dl>
      <dt>First check</dt><dd>{originText(source.first)}</dd>
      <dt>Latest check</dt><dd>{originText(source.latest)}</dd>
      {profile?.name && <><dt>Name</dt><dd>{originText(source.name, source.latest)}</dd></>}
      {profile?.avatarUrl && <><dt>Avatar</dt><dd>{originText(source.avatar, source.latest)}</dd></>}
    </dl> : <p role="status">{issue || (source === null ? 'No source recorded for this lookup.' : 'Reading source…')}</p>)}
  </details>
}

/** The Channel owns the cache. Only an expanded page may request missing platform details. */
export function ChannelMetadataPanel({ connection, active, connections = api.connections }: { connection: ConnectionRecord; active: boolean; connections?: ConnectionSettingsPort }) {
  const [open, setOpen] = useState(false), [kind, setKind] = useState<'actor' | 'conversation'>('actor')
  const [entries, setEntries] = useState<ChannelMetadataListResult['entries']>([]), [next, setNext] = useState<string | null>(null)
  const [busy, setBusy] = useState(''), [issue, setIssue] = useState('')
  const { connectionId, application, enabled } = connection.config
  const scope = JSON.stringify([connectionId, connection.revision, application.domain, application.appId, application.issuer])
  const generation = useRef(0), attempted = useRef(new Set<string>())
  function checkOwner(result: Omit<ChannelMetadataResult, 'entry'>) {
    if (result.connectionId !== connectionId || result.connectionRevision !== connection.revision ||
        !sameConnectionApplication(result.application, application)) throw new Error('The bot changed. Reopen this connection to check its profiles.')
  }

  async function update(rows: ChannelMetadataEntry[], action: 'refresh' | 'clear' | 'on-demand', request = ++generation.current) {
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
          const result = action !== 'clear' ? await refreshConnectorProfile({
            ...input, ...(action === 'on-demand' && entry.subject.kind === 'actor' && { mode: action })
          }, undefined, connections.call)
            : await connections.call('connection.metadata.clear', { ...input, expectedCacheRevision: entry.cacheRevision })
          if (request !== generation.current) return
          checkOwner(result)
          if (keyOf(result.entry) !== key) throw new Error('The returned profile belongs to another ID.')
          setEntries(previous => previous.map(value => keyOf(value) === key ? { ...result.entry, ...(value.activity && { activity: value.activity }) } : value))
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
      const input = { connectionId, kind, limit: 10, ...(cursor ? { cursor } : {}) }
      // Older Hosts can still list profiles without the optional sender evidence.
      let result: ChannelMetadataListResult
      try {
        result = await connections.call('connection.metadata.ls', { ...input, ...(kind === 'actor' && { includeActivity: true }) })
      } catch (error) {
        if (request !== generation.current || kind !== 'actor' || (error as { code?: string } | null)?.code !== 'INVALID_CHANNEL_METADATA') throw error
        result = await connections.call('connection.metadata.ls', input)
      }
      if (request !== generation.current) return
      checkOwner(result)
      setEntries(previous => cursor ? [...previous, ...result.entries] : result.entries)
      setNext(result.next)
      const pending = result.entries.filter(entry => missing(entry) && !attempted.current.has(keyOf(entry)) &&
        !deferAutomaticProfileLookup(entry.observation) &&
        ['not-observed', 'source-unconfirmed', 'access-denied', 'rate-limited', 'timed-out'].includes(entry.observation.reason ?? ''))
      if (enabled && pending.length) await update(pending, 'on-demand', request)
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
      {entries.length && kind === 'actor' ? <p>Viewing group members can add people here. Message activity is based on records saved for this bot.</p> : null}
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
              status={person || status ? <>
                {person && <span className="channel-metadata__activity" data-activity={entry.activity ?? 'unknown'}>{activityLabels[entry.activity ?? 'unknown']}</span>}
                {status && <span title={reason}>{person && ' · '}{profile && reason ? 'Earlier profile · ' : ''}{status}</span>}
              </> : null}
              secondary={<ConnectorIdentityField identityKey={identity} label={person ? subject.actor.idType : 'Group ID'} value={id} compact />} />
          </div>
          <div className="channel-metadata__actions" role="group" aria-label={profile?.name ?? id}>
            <button className="small-button" disabled={!!busy} onClick={() => void update([entry], 'refresh')}>{reason === 'access-denied' ? 'Recheck' : 'Refresh'}</button>
            {profile && entry.cacheRevision ? <button className="small-button" disabled={!!busy} onClick={() => void update([entry], 'clear')}>Clear saved profile</button> : null}
          </div>
          {person && entry.cacheRevision && <ProfileSource key={JSON.stringify([identity, entry.cacheRevision])} entry={entry} read={async () => {
            const result = await connections.call('connection.metadata.get', { connectionId, subject, includeSource: true })
            checkOwner(result)
            if (keyOf(result.entry) !== key || result.entry.cacheRevision !== entry.cacheRevision)
              throw new Error('Profile changed. Reload saved profiles to check the latest source.')
            return result.source ?? null
          }} />}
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
