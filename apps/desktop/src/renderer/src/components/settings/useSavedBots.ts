import { useEffect, useState } from 'react'
import { sameConnectionApplication, type ConnectionRecord } from '@agentmux/core/connections'
import type { ConnectionSettingsPort } from '../../lib/connection-settings-port'
import { isLegacyLarkConnection } from './legacy-lark-connection'

type Source = ConnectionSettingsPort['call']
type Reading = { name?: string; avatarUrl?: string; attempt: number; note: string | undefined }
type Snapshot = { source: Source; profiles: Map<string, Reading> }

const keyOf = ({ config: { connectionId, adapterId, application }, revision }: ConnectionRecord) =>
  JSON.stringify([connectionId, adapterId, application.domain, application.appId, application.issuer, revision])

/** One accepted list from a Host-bound port. Only display fields survive a refresh of that exact list. */
export function useSavedBots(records: readonly ConnectionRecord[], source: Source | undefined, active: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  useEffect(() => {
    if (!active || !source) return
    let live = true
    const pending = records.filter(({ config }) =>
      config.enabled && !isLegacyLarkConnection(config))
    const keys = new Set(pending.map(keyOf))
    setSnapshot(previous => ({ source, profiles: previous?.source === source
      ? new Map([...previous.profiles].filter(([key]) => keys.has(key))) : new Map() }))

    const queue = pending.values()
    async function worker(call: Source) {
      while (live) {
        const next = queue.next()
        if (next.done) return
        const record = next.value, { config, revision } = record, key = keyOf(record)
        let name: string | undefined, avatarUrl: string | undefined
        try {
          const result = await call('connection.profile.get', {
            connectionId: config.connectionId, expectedConnectionRevision: revision, view: 'identity'
          })
          if (result.connectionId === config.connectionId && result.connectionRevision === revision &&
              sameConnectionApplication(result.application, config.application) && result.state === 'observed') {
            name = result.profile?.name
            avatarUrl = result.profile?.avatarUrl
          }
        } catch { /* The saved connection remains usable independently of its online profile. */ }
        if (!live) return
        setSnapshot(previous => {
          if (!live || previous?.source !== call) return previous
          const profiles = new Map(previous.profiles), prior = profiles.get(key)
          const note = !name && !avatarUrl ? 'Profile refresh failed' :
            !name && prior?.name ? 'Earlier name' : !avatarUrl && prior?.avatarUrl ? 'Earlier avatar' : undefined
          profiles.set(key, { ...prior, ...(name && { name }), ...(avatarUrl && { avatarUrl }),
            attempt: (prior?.attempt ?? 0) + 1, note })
          return { source: call, profiles }
        })
      }
    }
    for (let i = 0; i < Math.min(4, pending.length); i++) void worker(source)
    return () => { live = false }
  }, [records, source, active])

  return records.map(record => {
    const key = keyOf(record)
    const profile = snapshot && snapshot.source === source ? snapshot.profiles.get(key) : undefined
    const title = profile?.name ?? record.config.label
    const alias = title !== record.config.label ? 'Saved as ' + record.config.label : undefined
    const avatar = profile?.avatarUrl ? { url: profile.avatarUrl, key: key + ':' + profile.attempt } : undefined
    return { record, title, avatar, detail: [alias, profile?.note].filter(Boolean).join(' · ') }
  })
}
