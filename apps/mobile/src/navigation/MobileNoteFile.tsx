import { MobileNotice } from '../notices/MobileNotice'
import { readNoteMarkdownHeader } from '@agentmux/core/note-format'
import { isDiscoverableNotePath } from '@agentmux/core/note-format-metadata'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import type { FileReadParams, FileReadResult, FileReadResource } from '@agentmux/core/files'
import { NoteReader } from '@agentmux/client-ui/components/NoteReader'
import { readNoteDocument, type NoteBlockTarget } from '@agentmux/client-ui/note/note-document'
import type { NoteFileDocument, NoteLocation } from '@agentmux/client-ui/note/note-knowledge'
import { noteDrafts } from './note-drafts'
import { useMobileWebUpdateSafetyOwner } from '../mobile-web/update-safety'

type Rpc = NonNullable<AgentMuxHostedClient['forwardRpc']>
export type MobileNoteFileProps = { rpc: Rpc; params: FileReadParams; read: FileReadResult; visible?: boolean; target?: NoteBlockTarget }
function fileScope({ maxBytes: _readLimit, ...scope }: FileReadParams) { return scope }
function originalFileIdentity(params: FileReadParams, resource: FileReadResource | null) {
  return resource ? [resource.hostId, resource.workspaceId, resource.workspacePath, resource.zoneId, resource.zonePath, resource.path, resource.logicalDirectory ?? null]
    : [params.expectedResource.hostId, params.expectedResource.workspaceId, params.expectedResource.workspacePath, params.zoneId, null, params.path, null]
}
function relativePath(resource: FileReadResource, path: string): string | null {
  const root = resource.workspacePath.replace(/\/+$/u, '') || '/'
  const directory = resource.logicalDirectory ?? (resource.zonePath === root ? '' : resource.zonePath.slice((root === '/' ? '/' : root + '/').length))
  if (!directory) return path
  return path.startsWith(directory + '/') ? path.slice(directory.length + 1) : null
}
export function MobileNoteFile(props: MobileNoteFileProps) {
  return <NoteFile key={JSON.stringify(originalFileIdentity(props.params, props.read.resource))} {...props} />
}
function NoteFile({ rpc, params, read, visible = true, target }: MobileNoteFileProps) {
  const [documents, setDocuments] = useState<{ location: NoteLocation; document: NoteFileDocument }[]>([])
  const [reference, setReference] = useState<NoteBlockTarget | null>(null), [candidates, setCandidates] = useState<{ path: string; params: FileReadParams }[]>([])
  const [issue, setIssue] = useState('')
  const [draftIssue, setDraftIssue] = useState(''), [draftLookup, retryDraftLookup] = useState(0)
  const [conversionIssue, setConversionIssue] = useState('')
  const [retainedDraft, setRetainedDraft] = useState<{ owner: ReturnType<typeof noteDrafts>; value: NonNullable<ReturnType<typeof noteDrafts>['initial']> }>()
  const intent = useRef(0)
  useEffect(() => () => { intent.current += 1 }, [visible, rpc])
  const original = read.result.status === 'read' ? read.result.document : undefined
  const parsed = useMemo(() => original && readNoteDocument(original.content), [original])
  const noteId = useMemo(() => parsed?.status === 'valid' ? parsed.note.noteId : original && readNoteMarkdownHeader(original.content).noteId, [original, parsed])
  const resourceIdentity = JSON.stringify(originalFileIdentity(params, read.resource))
  const draft = useMemo(() => noteDrafts([resourceIdentity, noteId ?? 'unconfirmed-note']), [resourceIdentity, noteId])
  useMobileWebUpdateSafetyOwner(() => draft.reloadIssue())
  useEffect(() => {
    if (!visible || !read.resource || !noteId || read.result.status !== 'read') return
    let disposed = false
    const resource = read.resource, revision = read.result.document.revision
    void rpc('notebook.inspect', { noteId }).then(result => {
      if (!disposed) {
        draft.restoreRelocated(resource, noteId, result.resourceChanges ?? [], revision); setDraftIssue('')
        setConversionIssue((result.conversionIssues ?? []).filter(issue => issue.resource?.hostId === resource.hostId && issue.resource.workspaceId === resource.workspaceId && issue.resource.workspacePath === resource.workspacePath && issue.resource.path === resource.path).map(issue => issue.message).join(' '))
      }
    }).catch(error => { if (!disposed) setDraftIssue(`设备草稿还没接上：${error instanceof Error ? error.message : String(error)}。当前笔记仍可编辑。`) })
    return () => { disposed = true }
  }, [visible, rpc, draft, resourceIdentity, noteId, draftLookup])
  useEffect(() => {
    if (visible && parsed?.status === 'invalid' && noteId) return draft.subscribe(value => setRetainedDraft({ owner: draft, value }))
  }, [visible, parsed?.status, noteId, draft])
  async function readCandidate(target: NoteBlockTarget, path: string, token = ++intent.current, scope = params) {
    if (!visible) return
    const result = await rpc('file.read', { ...scope, path })
    if (token !== intent.current) return
    if (result.result.status !== 'read') throw new Error(result.result.status === 'unknown' || result.result.status === 'error' ? result.result.message : `引用文件状态：${result.result.status}`)
    const document = result.result.document
    const parsed = readNoteDocument(document.content)
    if (parsed.status !== 'valid' || parsed.note.noteId !== target.noteId) throw new Error('所选文件不是这条引用对应的笔记，请重新选择')
    setDocuments(previous => [...previous.filter(value => !(value.location.workspaceId === scope.expectedResource.workspaceId && value.location.path === document.path)), { location: { workspaceId: scope.expectedResource.workspaceId, path: document.path }, document }])
    setReference(null); setCandidates([]); setIssue('')
  }
  async function discover(target: NoteBlockTarget) {
    if (!visible) return
    const token = ++intent.current
    setReference(target); setIssue('正在确认引用的文件…')
    try {
      let pages: import('@agentmux/core/notebook-catalog').NotebookPage[] = []
      let indexIssue = ''
      try {
        const notebook = await rpc('notebook.inspect', { noteId: target.noteId })
        if (token !== intent.current) return
        pages = notebook.pages.filter(page => page.noteId === target.noteId)
      } catch (error) { indexIssue = `笔记目录暂时读不到：${error instanceof Error ? error.message : String(error)}。` }
      if (token !== intent.current) return
      if (pages.length === 1) {
        const page = pages[0]!, resource = page.resource
        const sameResource = resource.hostId === params.expectedResource.hostId && resource.workspaceId === params.expectedResource.workspaceId && resource.workspacePath === params.expectedResource.workspacePath
        let scope: FileReadParams | null = page.workface ? { zoneId: page.workface.zoneId, path: '.', expectedResource: { hostId: resource.hostId, workspaceId: resource.workspaceId, workspacePath: resource.workspacePath } } : sameResource ? params : null
        if (scope) {
          try {
            const mapping = await rpc('file.list', { ...fileScope(scope), path: '.' })
            if (token !== intent.current) return
            if (!mapping.resource) throw new Error('引用的文件位置还没确认')
            const path = relativePath(mapping.resource, resource.path)
            if (path === null) throw new Error('引用的文件不在这个 Zone 中')
            await readCandidate(target, path, token, scope); return
          } catch (error) { indexIssue += `目录位置还没确认：${error instanceof Error ? error.message : String(error)}。` }
        } else indexIssue += '笔记已找到，但所在的 Zone 暂时读不到。'
      } else if (pages.length > 1) indexIssue += '这条笔记对应多个文件，请先选择一个。'
      // Names only; standalone Note IDs are not encoded in filenames. The user chooses the exact source before its body is read.
      const directory = '.'
      if (token !== intent.current) return
      const listing = await rpc('file.list', { ...fileScope(params), path: directory })
      if (token !== intent.current) return
      if (listing.result.status === 'unknown') throw new Error(listing.result.message)
      if (listing.result.status !== 'listed') {
        setCandidates([])
        throw new Error('引用需要的文件名称列表尚未确认（当前返回目录条目）')
      }
      setCandidates(listing.result.files.filter(isDiscoverableNotePath).map(path => ({ path: directory === '.' ? path : directory + '/' + path, params })))
      setIssue(`${indexIssue}请为这条引用选择对应的笔记文件。${!listing.result.complete ? '文件列表还不完整，可以刷新重试。' : ''}`)
    } catch (error) { if (token === intent.current) setIssue(`引用读取未完成：${error instanceof Error ? error.message : String(error)}。可以重试。`) }
  }
  if (read.result.status !== 'read') return null
  const document = read.result.document
  const deviceDraft = parsed?.status === 'invalid' && noteId ? (retainedDraft?.owner === draft ? retainedDraft.value : draft.initial) : undefined
  return <>
    {conversionIssue && <MobileNotice identity={[conversionIssue]} role="status">{conversionIssue}<button type="button" onClick={() => retryDraftLookup(value => value + 1)}>刷新转换状态</button></MobileNotice>}
    {draftIssue && <MobileNotice identity={[draftIssue]} role="status">{draftIssue}<button type="button" onClick={() => retryDraftLookup(value => value + 1)}>重新接上设备草稿</button></MobileNotice>}
    {draft.issue && <MobileNotice identity={[draft.issue]} role="status">{draft.issue}</MobileNotice>}
    {deviceDraft && deviceDraft.noteId === noteId && <details><summary>查看保留的设备草稿{deviceDraft.attempt ? ' · 保存待核对' : ''}</summary>
      {deviceDraft.attempt && <p role="status">原保存结果有待核对。原文件和设备草稿均可单独查看。</p>}
      <pre>{deviceDraft.draft}</pre>
    </details>}
    <NoteReader content={document.content} path={document.path} workspaceId={params.expectedResource.workspaceId} revision={document.revision} noteProvenance={document.noteProvenance} documents={documents} target={target}
      readReference={target => { void discover(target) }} editing={read.resource ? { initial: draft.initial, subscribe: draft.subscribe, readDeviceDraft: draft.readDevice, adoptDeviceDraft: draft.adoptDevice,
        onDraft: value => { try { draft.save(value) } catch (error) { setIssue(error instanceof Error ? error.message : String(error)); throw error } },
        save: async (content, expectedRevision) => draft.send(content, expectedRevision, async () => {
          try { return (await rpc('file.write', { ...fileScope(params), expectedResource: read.resource!, content, expectedRevision })).result }
          catch (error) {
            if (error && typeof error === 'object' && 'code' in error && error.code === 'FILE_RESOURCE_MISMATCH') return { status: 'error', code: error.code, message: error instanceof Error ? error.message : String(error) }
            throw error
          }
        }),
        readCurrent: async () => {
          const result = await rpc('file.read', params)
          if (result.resource && ['hostId', 'workspaceId', 'workspacePath', 'zoneId', 'zonePath', 'path', 'logicalDirectory'].some(key => result.resource![key as keyof FileReadResource] !== read.resource![key as keyof FileReadResource])) throw new Error('文件位置已改变，这次读取的不是待确认保存的那个文件')
          return result
        } } : undefined} />
    {issue && <MobileNotice kind="feedback" identity={[issue]} role="status">{issue}</MobileNotice>}
    {reference && <section aria-label="选择引用的文件"><button type="button" onClick={() => { void discover(reference) }}>刷新引用来源</button><ul>{candidates.map(({ path, params: scope }) => <li key={JSON.stringify([scope, path])}><button type="button" onClick={() => { const token = ++intent.current; void readCandidate(reference, path, token, scope).catch(error => { if (token === intent.current) setIssue(error instanceof Error ? error.message : String(error)) }) }}>{path.split('/').at(-1)}</button></li>)}</ul></section>}
  </>
}
