import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from './api'
import type { BrowserDirectoryRow } from './browser-resource-view'

type Observer = {
  active: boolean
  reading: boolean
  reread: boolean
  changed: Set<string>
  checking: Map<string, symbol>
}

/** One visible Browser directory reader; retained rows are observations, never another Browser owner. */
export function useBrowserDirectory(active: boolean) {
  const [rows, setRows] = useState<BrowserDirectoryRow[]>([])
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const [coverage, setCoverage] = useState<'complete' | 'partial' | null>(null)
  const observation = useRef<Observer | null>(null)
  const refresh = useCallback(async () => {
    const owner = observation.current
    if (!owner?.active) return
    if (owner.reading) { owner.reread = true; setPending(true); return }
    owner.reading = true
    setPending(true)
    try {
      do {
        owner.reread = false
        const changed = new Set<string>()
        owner.changed = changed
        owner.checking.clear()
        try {
          const result = await api.browser.listTargets()
          if (!owner.active || observation.current !== owner) return
          setCoverage(result.coverage)
          setRows(previous => {
            const old = new Map(previous.map(row => [row.target.id, row]))
            const next = result.coverage === 'partial'
              ? new Map(previous.map(row => [row.target.id, { ...row, current: false }])) : new Map<string, BrowserDirectoryRow>()
            for (const target of result.targets) {
              const before = old.get(target.id)
              // A newer single-page action supersedes only its own older directory row.
              if (changed.has(target.id)) {
                if (before) next.set(target.id, before)
                continue
              }
              const locations = before?.target.resource?.locations
              // A partial native row with no positions cannot prove the saved bindings disappeared.
              const previousLocations = result.coverage === 'partial' && !target.resource?.locations.length
                ? locations?.length ? locations : before?.previousLocations : undefined
              next.set(target.id, { target, current: true, ...(previousLocations?.length ? { previousLocations } : {}) })
            }
            for (const id of changed) {
              const row = old.get(id)
              if (row) next.set(id, row)
            }
            return [...next.values()]
          })
          setNotice(result.coverage === 'partial'
            ? [result.warning, 'This query is partial. Pages not observed here keep their last known entry.'].filter(Boolean).join(' ')
            : result.warning ?? '')
        } catch (error) {
          if (!owner.active || observation.current !== owner) return
          setRows(previous => previous.map(row => changed.has(row.target.id) ? row : { ...row, current: false }))
          setCoverage(null)
          setNotice(`Refresh failed. Existing pages are kept. ${presentError(error)}`)
        }
      } while (owner.active && observation.current === owner && owner.reread)
    } finally {
      owner.reading = false
      if (owner.active && observation.current === owner) setPending(false)
    }
  }, [])
  useEffect(() => {
    if (!active) { setRows(previous => previous.map(row => ({ ...row, current: false }))); setPending(false); setCoverage(null); return }
    const owner: Observer = { active: true, reading: false, reread: false, changed: new Set(), checking: new Map() }
    observation.current = owner
    const release = api.browser.onTargetsChanged(() => { void refresh() })
    void refresh()
    return () => { owner.active = false; owner.reread = false; observation.current = null; release() }
  }, [active, refresh])
  const invalidate = useCallback((id: string) => {
    const owner = observation.current
    if (!owner?.active) return
    if (owner.reading) owner.changed.add(id)
    owner.checking.delete(id)
    setRows(previous => previous.map(row => row.target.id === id ? { ...row, current: false, inspectionIssue: '' } : row))
  }, [])
  const inspect = useCallback(async (id: string) => {
    const owner = observation.current
    if (!owner?.active || owner.checking.has(id)) return
    if (owner.reading) owner.changed.add(id)
    const token = Symbol()
    owner.checking.set(id, token)
    const current = () => owner.active && owner.checking.get(id) === token
    try {
      const target = await api.browser.inspectResource(id)
      if (!current()) return
      if (!target?.resource || target.id !== id || target.source !== 'embedded') {
        throw new Error('Current resource information for this page is unavailable.')
      }
      setRows(previous => previous.map(row => {
        if (row.target.id !== id || row.target.source !== 'embedded') return row
        const previousLocations = row.previousLocations ?? row.target.resource?.locations
        return { target, current: true, ...(!target.resource?.locations.length && previousLocations?.length ? { previousLocations } : {}) }
      }))
    } catch (error) {
      if (!current()) return
      const inspectionIssue = presentError(error)
      setRows(previous => previous.map(row => row.target.id === id ? { ...row, current: false, inspectionIssue } : row))
    } finally {
      if (current()) owner.checking.delete(id)
    }
  }, [])
  const observedIds = useMemo(() => new Set(rows.filter(row => row.current).map(row => row.target.id)), [rows])
  return { rows, observedIds, pending, notice, coverage, refresh, invalidate, inspect }
}

