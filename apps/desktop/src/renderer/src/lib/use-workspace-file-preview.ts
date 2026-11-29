import { useEffect, useMemo, useState } from 'react'
import { api } from './api'
import type { WorkspaceFilePreviewReadOptions } from '../../../shared/workspace-file-preview'
import { useAppStore } from '../store'
import { workspaceResourceKey, useWorkspaceResourceKey } from './workspace-resource-key'

type PreviewResult = Awaited<ReturnType<typeof api.files.readPreview>>
export type ReadyFilePreview = Extract<PreviewResult, { status: 'ready' }>
type Failure = { status: string; message: string; code?: string }


// A visible reply and its file row can reference the same bitmap. Share only that
// thumbnail snapshot, never a deliberate file open or a previous resource lifetime.
type ThumbnailRead = { users: number; result: Promise<PreviewResult> }
const activeThumbnails = new Map<string, ThumbnailRead>()
function acquireThumbnail(key: string, read: () => Promise<PreviewResult>) {
  const entry = activeThumbnails.get(key) ?? { users: 0, result: read() }
  activeThumbnails.set(key, entry)
  entry.users++
  let released = false
  return { result: entry.result, release() {
    if (released) return
    released = true
    if (--entry.users === 0) activeThumbnails.delete(key)
  } }
}

/** Main owns file bytes. A read is admitted only by its original resource and lifecycle. */
export function useWorkspaceFilePreview(workspaceId: string, path: string, enabled = true,
  expectedResource?: WorkspaceFilePreviewReadOptions['expectedResource'], purpose?: WorkspaceFilePreviewReadOptions['purpose']) {
  const resource = useWorkspaceResourceKey(workspaceId)
  const [attempt, setAttempt] = useState(0)
  const [epoch, setEpoch] = useState(0)
  const owner = useMemo(() => ({ valid: true, resource }), [resource, path, enabled, attempt, epoch, purpose, expectedResource?.hostId, expectedResource?.workspacePath])
  const [loaded, setLoaded] = useState<{ owner: typeof owner; result: ReadyFilePreview } | null>(null)
  const [failed, setFailed] = useState<{ owner: typeof owner; failure: Failure } | null>(null)
  useEffect(() => {
    setLoaded(null); setFailed(null)
    if (!enabled) return
    let cancelled = false, observed = owner.resource
    const options = expectedResource || purpose ? { ...(expectedResource && { expectedResource }), ...(purpose && { purpose }) } : undefined
    const read = () => api.files.readPreview(workspaceId, path, options)
    const thumbnail = purpose === 'thumbnail' && expectedResource
      ? acquireThumbnail(JSON.stringify([observed, path, expectedResource.hostId, expectedResource.workspacePath]), read)
      : undefined
    // Observe transitions, including A → B → A inside one React batch. Unrelated store updates are O(1).
    const unsubscribe = useAppStore.subscribe((next, previous) => {
      if (next.config === previous.config) return
      const current = workspaceResourceKey(workspaceId, next.config)
      if (current === observed) return
      observed = current
      thumbnail?.release()
      owner.valid = false
      setEpoch(value => value + 1)
    })
    const current = () => !cancelled && owner.valid && workspaceResourceKey(workspaceId) === owner.resource
    void (thumbnail?.result ?? read()).then(result => {
      if (!current()) return
      if (result.status === 'ready') setLoaded({ owner, result })
      else setFailed({ owner, failure: { ...result,
        message: 'message' in result ? result.message : 'This path is a directory, not a file.' } })
    }).catch(error => {
      if (current()) setFailed({ owner, failure: { status: 'unavailable', message: error instanceof Error ? error.message : String(error) } })
    })
    return () => { cancelled = true; unsubscribe(); thumbnail?.release() }
  }, [owner, workspaceId, path, enabled])
  return {
    preview: enabled && owner.valid && loaded?.owner === owner ? loaded.result : null,
    failure: enabled && owner.valid && failed?.owner === owner ? failed.failure : null,
    reload: () => setAttempt(value => value + 1)
  }
}

/** Revoke on hide, resource replacement and unmount; never relabel a previous Blob. */
export function usePreviewObjectUrl(preview: ReadyFilePreview | null): string | null {
  const [loaded, setLoaded] = useState<{ preview: ReadyFilePreview; url: string } | null>(null)
  useEffect(() => {
    setLoaded(null)
    if (!preview || preview.kind === 'pdf') return
    const url = URL.createObjectURL(new Blob([new Uint8Array(preview.bytes).buffer], { type: preview.mimeType }))
    setLoaded({ preview, url })
    return () => URL.revokeObjectURL(url)
  }, [preview])
  return preview && loaded?.preview === preview ? loaded.url : null
}
