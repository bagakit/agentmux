import { useEffect, useMemo, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { RuntimeEvent, SessionSnapshot } from '../../../shared/contracts'
import { spaceMountKey, type SpaceMountMemberSurface } from '../../../shared/space-mount'
import type { SourceRegionProjectionReference } from '../lib/workbench-tabs'
import { originalSourceEntryByKey } from '../lib/original-space-navigation'
import { spaceMemberTerminalSource } from '../lib/space-member-terminal'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { TerminalView } from './TerminalView'
import { SurfaceState } from './SurfaceState'

/** The raw Run remains on its project device. A hidden projection does not
 * open a reader, and replacing a reader never creates a new shell. */
export function ProjectTerminalView({ source, visible, interactiveResize }: {
  source: SourceRegionProjectionReference; visible: boolean; interactiveResize: boolean
}) {
  const { reference, zoneId, workspaceId, tabId, regionId, runId } = source
  const hostId = useAppStore(state => originalSourceEntryByKey(state, spaceMountKey(reference))?.target.hostId)
  const theme = useAppStore(state => state.config?.appearance.terminalTheme)
  const fontSize = useAppStore(state => state.config?.appearance.terminalFontSize)
  const [retry, setRetry] = useState(0)
  const member = useMemo(() => hostId && runId && visible ? { hostId, target: {
    kind: 'terminal' as const, reference, workspaceId, zoneId, tabId, regionId, runId
  } } : undefined, [hostId, reference.spaceId, reference.runtimeId, zoneId, workspaceId, tabId, regionId, runId, visible, retry])
  const [opened, setOpened] = useState<{ member: typeof member; session: SessionSnapshot; reader: ReturnType<typeof spaceMemberTerminalSource> }>()
  const [failure, setFailure] = useState<{ member: typeof member; message: string }>()
  useEffect(() => {
    if (!member) { setOpened(undefined); return }
    const controller = new AbortController()
    const listeners = new Set<(event: RuntimeEvent) => void>()
    let surface: SpaceMountMemberSurface | undefined
    const show = (message: string) => { if (!controller.signal.aborted) setFailure({ member, message }) }
    void (async () => {
      surface = await api.spaceMounts.member(member, event => {
        if (event.type === 'runtime') for (const listener of listeners) listener(event.event)
        else if (event.type === 'error' || event.type === 'observation-error') show(event.error.message)
      }, controller.signal)
      const session = await surface.call('read', {}, controller.signal)
      controller.signal.throwIfAborted()
      const reader = spaceMemberTerminalSource(surface, member.target, listener => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      })
      setOpened({ member, session, reader })
    })().catch(error => show(presentError(error)))
    return () => { controller.abort(); listeners.clear(); void surface?.dispose() }
  }, [member])
  if (!visible) return null
  const issue = failure && failure.member === member ? failure.message : undefined
  if (!issue && opened && opened.member === member && theme)
    return <TerminalView session={opened.session} sessionSource={opened.reader} themeId={theme}
      {...(fontSize !== undefined ? { fontSize } : {})} visible interactiveResize={interactiveResize} />
  return <SurfaceState role="status" title={issue || !member ? 'Check the original Terminal' : 'Connecting to Terminal…'}
    description={issue ?? (!member ? 'Reopen this project from Space to restore its connection.' : undefined)}
    actions={issue ? <Button type="button" onClick={() => setRetry(value => value + 1)}>Check again</Button> : null} />
}
