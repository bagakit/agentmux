import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { refreshTopicSpatial } from '../lib/topic-knowledge-actions'
import { useAppStore } from '../store'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { ConfirmationDialog } from './ConfirmationDialog'
import type { ProjectTopicLifecycleAction } from './ProjectTopicLifecycleMenu'

export type ProjectTopicLifecycleTarget = {
  spaceId: string
  zoneId: string
  topicId: string
  title: string
  archived?: boolean
}

type ProjectTopicLifecycleDialogProps = {
  target: ProjectTopicLifecycleTarget | null
  action: ProjectTopicLifecycleAction | null
  onClose(): void
}

type ConfirmedTopicState = {
  revision: number
  title: string
  archived: boolean
  spaces: Array<{ spaceId: string; name: string; hostId: string; directoryPath: string }>
}

export function ProjectTopicLifecycleDialog(props: ProjectTopicLifecycleDialogProps) {
  if (!props.target || !props.action) return null
  return <ProjectTopicLifecycleContent key={`${props.target.zoneId}:${props.action}`} {...props} target={props.target} action={props.action} />
}

function ProjectTopicLifecycleContent({ target, action, onClose }: ProjectTopicLifecycleDialogProps & {
  target: ProjectTopicLifecycleTarget
  action: ProjectTopicLifecycleAction
}) {
  const [state, setState] = useState<ConfirmedTopicState | null>(null)
  const [title, setTitle] = useState(target.title)
  const [targetSpaceId, setTargetSpaceId] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const opener = useRef<HTMLElement | null>(null)

  useEffect(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setState(null)
    setTitle(target.title)
    setTargetSpaceId('')
    setLoading(true)
    setError(null)
    let active = true
    void readConfirmedTopic(target).then(next => {
      if (!active) return
      setState(next)
      setTitle(next.title)
      setError(null)
    }).catch(cause => {
      if (active) setError(presentError(cause))
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [target])

  const destinations = state?.spaces ?? []
  const selectedDestination = destinations.find(space => space.spaceId === targetSpaceId)
  const dangerous = action !== 'rename'
  const archiveNext = action === 'archive' ? !Boolean(state?.archived) : undefined

  async function save(): Promise<void> {
    if (busy || loading || !state || error) return
    if (action === 'rename' && !title.trim()) return
    if (action === 'transfer' && !selectedDestination) return
    setBusy(true)
    setError(null)
    const before = useAppStore.getState().workbenchSpaceSelection
    try {
      const result = action === 'rename'
        ? await api.topics.call('space.project-topic.rename', { spaceId: target.spaceId, topicId: target.topicId, title: title.trim(), expectedRevision: state.revision })
        : action === 'archive'
          ? await api.topics.call('space.project-topic.archive', { spaceId: target.spaceId, topicId: target.topicId, archived: !state.archived, confirmation: 'archive', expectedRevision: state.revision })
          : action === 'transfer'
            ? await api.topics.call('space.project-topic.transfer', { spaceId: target.spaceId, topicId: target.topicId, targetSpaceId, confirmation: 'transfer', expectedRevision: state.revision })
            : await api.topics.call('space.project-topic.delete', { spaceId: target.spaceId, topicId: target.topicId, confirmation: 'delete', expectedRevision: state.revision })
      await refreshTopicSpatial()
      const selection = useAppStore.getState().workbenchSpaceSelection
      if (before && before.zoneId === result.zoneId && (!selection || selection.zoneId === before.zoneId)) {
        useAppStore.setState({ workbenchSpaceSelection: {
          ...(selection ?? before),
          spaceId: result.spaceId,
          zoneId: result.zoneId,
          topicId: null
        } })
      }
      onClose()
    } catch (cause) {
      setError(presentError(cause))
    } finally {
      setBusy(false)
    }
  }

  if (!dangerous) {
    return <Dialog.Root recoveryCloseDisabled={busy} open onOpenChange={open => { if (!open && !busy) onClose() }}>
      <DocumentOverlayPortal component={Dialog.Portal}>
        <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
        <Dialog.Content className="confirmation-dialog dialog-surface topic-dialog" aria-busy={busy}
          onOpenAutoFocus={event => event.preventDefault()}
          onCloseAutoFocus={event => {
            event.preventDefault()
            if (opener.current?.isConnected) opener.current.focus({ preventScroll: true })
          }}
          onEscapeKeyDown={event => { if (busy) event.preventDefault() }}
          onInteractOutside={event => { if (busy) event.preventDefault() }}>
          <Dialog.Title className="confirmation-dialog__title">Rename project Topic</Dialog.Title>
          <Dialog.Description className="confirmation-dialog__description">The Topic keeps its original files, workface and identity.</Dialog.Description>
          <form onSubmit={event => { event.preventDefault(); void save() }}>
            <label className="confirmation-dialog__field">Topic name
              <input autoFocus value={title} disabled={busy || loading} onChange={event => setTitle(event.target.value)} />
            </label>
            {loading ? <p role="status">Reading the original Topic…</p> : null}
            {error ? <p role="alert" className="surface-inline-error">{error}</p> : null}
            <footer><Button type="button" disabled={busy} onClick={onClose}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={busy || loading || Boolean(error) || !title.trim()}>{busy ? 'Saving…' : 'Rename Topic'}</Button></footer>
          </form>
        </Dialog.Content>
      </DocumentOverlayPortal>
    </Dialog.Root>
  }

  const description = action === 'archive'
    ? `${state?.archived ? 'Restore' : 'Archive'} this Project Topic. Its original files, workface and identity remain available.`
    : action === 'transfer'
      ? 'Move this Project Topic to another confirmed Project Space. Its original files, workface and identity remain unchanged.'
      : 'Remove this Project Topic classification. Its original files, workface and identity remain available.'
  const titleText = action === 'archive' ? (state?.archived ? 'Restore project Topic' : 'Archive project Topic')
    : action === 'transfer' ? 'Transfer project Topic' : 'Delete project Topic'
  const confirmLabel = action === 'archive' ? (state?.archived ? 'Restore Topic' : 'Archive Topic')
    : action === 'transfer' ? 'Transfer Topic' : 'Delete Topic'
  return <ConfirmationDialog open title={titleText} description={description}
    subject={<strong>{target.title}</strong>} confirmLabel={confirmLabel} intent={action === 'transfer' ? 'neutral' : 'danger'}
    busy={busy} confirmDisabled={loading || Boolean(error) || action === 'transfer' && !selectedDestination}
    onCancel={onClose} onConfirm={() => void save()} feedback={<>
      {action === 'transfer' ? <label className="confirmation-dialog__field">Destination Project
        <select aria-label="Destination Project" value={targetSpaceId} disabled={busy || loading} onChange={event => setTargetSpaceId(event.target.value)}>
          <option value="">Choose a confirmed Project…</option>
          {destinations.map(space => <option key={space.spaceId} value={space.spaceId}>{space.name} · {space.directoryPath}</option>)}
        </select>
      </label> : null}
      {loading ? <p role="status">Reading the original Project Topic…</p> : null}
      {!loading && action === 'transfer' && !destinations.length ? <p role="status">No other confirmed Project Space is available on this Host.</p> : null}
      {error ? <p role="alert" className="surface-inline-error">{error}</p> : null}
    </>} />
}

async function readConfirmedTopic(target: ProjectTopicLifecycleTarget): Promise<ConfirmedTopicState> {
  const spatial = await api.spatial.read()
  if (!spatial) throw new Error('The original Project Space is unavailable. Its Topic, files and workface are retained.')
  const zone = spatial.graph.zones.find(value => value.zoneId === target.zoneId && value.projectTopic?.topicId === target.topicId)
  const owned = spatial.graph.bindings.some(value => value.zoneId === target.zoneId && value.spaceId === target.spaceId)
  const currentSpace = spatial.graph.spaces.find(value => value.spaceId === target.spaceId)
  if (!zone || !owned || !currentSpace || currentSpace.kind !== 'folder' || !currentSpace.projectId)
    throw new Error('The original Project Topic owner is unavailable. Its files, workface and identity are retained.')
  const topic = zone.projectTopic
  if (!topic || topic.title !== target.title || Boolean(topic.archived) !== Boolean(target.archived))
    throw new Error('The original Project Topic changed. Refresh its row before trying again.')
  const spaces = spatial.graph.spaces
    .filter(value => value.kind === 'folder' && value.projectId && value.hostId === currentSpace.hostId && value.spaceId !== target.spaceId)
    .map(value => ({ spaceId: value.spaceId, name: value.name, hostId: value.hostId, directoryPath: value.directoryPath }))
  return { revision: spatial.revision, title: topic.title, archived: Boolean(topic.archived), spaces }
}
