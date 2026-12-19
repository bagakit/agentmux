import { encodeSelectedImageReference } from '@agentmux/client-ui/composer-semantic-reference'
import type { FileUploadIdentity } from '@agentmux/core/files'
import type { AgentSessionControl } from '../../../shared/contracts'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { ComposerInsert, ComposerInsertionHandle, ComposerImagePreparation } from '@agentmux/client-ui/composer-insertion'
import { formatFileReferences as formatComposerFileReferences } from '@agentmux/client-ui/composer-file-reference'
import { PASTED_IMAGE_MIME_TYPES } from '@agentmux/client-ui/pasted-images'
import { describeError, presentError } from '@agentmux/client-ui/error-presentation'
import type { WorkbenchWindowDocument } from '../../../shared/workbench-windows'
import type { useComposerFeedback } from '../components/ComposerFeedback'
import { api } from './api'
import { selectScreenshotTarget, releaseScreenshotTarget } from './screenshot-attachment'

export type ComposerImageRetentionResult = {
  upload: FileUploadIdentity
  observation: 'confirmed' | 'unavailable'
  issue?: { code?: string; message: string }
}
/** The original upload owner retains its identity even when its acknowledgement is unavailable. */
export type ComposerImageRetention = (bytes: Uint8Array, mimeType: string) => Promise<ComposerImageRetentionResult>

/** Host resource IO only. The maintained editor owns insertion, selection, Undo and the draft. */
export function useComposerAttachments({ scope, sessionControl, retainImage, hostId, workspacePath, defaultPath, logicalDirectory, referenceWorkspacePath, fileResource, disabled, insertion, feedback, document, onRemoteFiles, shortcutActive = true }: {
  sessionControl?: AgentSessionControl | undefined
  retainImage?: ComposerImageRetention
  scope: string; hostId: string | undefined; workspacePath: string | undefined; disabled: boolean
  defaultPath?: string | undefined
  logicalDirectory?: string | undefined
  referenceWorkspacePath?: string | undefined
  /** Omitted for a single-context Launcher; null preserves an unconfirmed original resource. */
  fileResource?: { hostId: string; workspacePath: string } | null
  insertion: RefObject<ComposerInsertionHandle | null>; feedback: ReturnType<typeof useComposerFeedback>
  document?: WorkbenchWindowDocument | undefined; onRemoteFiles?: (() => void) | undefined
  shortcutActive?: boolean
}) {
  const latest = useRef({ scope, disabled, imageInsertions: Promise.resolve(), images: new Set<AbortController>() })
  if (latest.current.scope !== scope) latest.current = { scope, disabled, imageInsertions: Promise.resolve(), images: new Set<AbortController>() }
  else latest.current.disabled = disabled
  const target = latest.current
  useLayoutEffect(() => () => {
    for (const image of target.images) image.abort()
  }, [target, disabled])
  const [images, setImages] = useState<{ target: typeof target; pending: number } | null>(null)
  const isCurrent = () => latest.current === target && !target.disabled && feedback.isCurrent()
  function beginImageInsertion() {
    const editor = insertion.current
    const pending = editor?.pendingReplacement?.()
    const prior = target.imageInsertions
    let release!: () => void
    target.imageInsertions = new Promise<void>(resolve => { release = resolve })
    setImages(current => ({ target, pending: current?.target === target ? current.pending + 1 : 1 }))
    return {
      settled: target.imageInsertions,
      async ready(onlyImages?: readonly ComposerImagePreparation[]) {
        await prior
        // Only surviving references need an insertion position in the other view's replacement.
        if (pending && onlyImages) {
          await Promise.race([pending, Promise.all(onlyImages.map(({ cancel }) => new Promise<void>(resolve => {
            if (cancel.signal.aborted) resolve()
            else cancel.signal.addEventListener('abort', () => resolve(), { once: true })
          })))])
        } else if (pending) await pending
        if (onlyImages?.every(image => image.cancel.signal.aborted)) return
        const composition = editor?.compositionEnd?.()
        if (composition) await composition
      },
      async finish() {
        await prior
        release()
        setImages(current => current?.target !== target ? current : current.pending === 1 ? null : { target, pending: current.pending - 1 })
      }
    }
  }
  const files = fileResource === undefined ? { hostId, workspacePath } : fileResource
  function requireFileResource() {
    if (!files) throw new Error('The original project file Workspace is unconfirmed. Your draft and Agent are kept; restore its registered project to use Files.')
    return files
  }
  function referenceWorkspace(resource = requireFileResource()) {
    return referenceWorkspacePath ?? resource.workspacePath
  }
  function formatFileReferences(paths: readonly string[], resource = requireFileResource()): string {
    return formatComposerFileReferences(paths, referenceWorkspace(resource))
  }
  function requireLocal() {
    if (hostId !== 'local') throw new Error('This resource has not been transferred to the selected machine. Your draft is kept; use Files to reference a resource in that project.')
  }
  async function insertResolved(
    resolve: () => string | null | Promise<string | null>, preparation?: ReturnType<typeof beginImageInsertion>,
    insert?: ComposerInsert, images?: ComposerImagePreparation[]
  ) {
    if (!isCurrent()) return
    const editor = insertion.current
    if (!editor) throw new Error('The original message editor is unavailable. Your draft is kept.')
    await (insert ?? editor.insert)(async () => {
      const value = await resolve()
      return isCurrent() && insertion.current === editor ? value : null
    }, { separate: 'attachment', ...(images ? { images } : {}), ...(preparation ? { imageSettlement: preparation.settled } : {}) })
  }
  async function selectedImage(savedPath: string, bytes: Uint8Array, mimeType: string): Promise<string> {
    if (retainImage) {
      const selected = await retainImage(bytes, mimeType)
      if (selected.observation === 'unavailable' || selected.issue) {
        const issue = Object.assign(new Error(`The original image is saved on this device at ${savedPath}. ${selected.issue?.message ??
          'Its upload to the original Agent is unconfirmed; inspect the original upload before sharing it.'}`),
        selected.issue?.code ? { code: selected.issue.code } : {})
        feedback.report(issue)
      }
      // Only the original typed upload can resolve this resource at the receiving Agent.
      // A local preview path must never become a claimed remote filesystem reference.
      return encodeSelectedImageReference('[Selected image]', selected.upload)
    }
    const text = '@' + savedPath
    if (!sessionControl) return text
    try {
      const selected = await api.ui.retainInputImage({ session: sessionControl, bytes, mimeType })
      if (selected.observation === 'unavailable') feedback.report(new Error('This image is saved locally; external sharing is not confirmed. Your message can still be sent.'))
      return encodeSelectedImageReference(text, selected.upload)
    }
    catch (error) { feedback.report(error); return text }
  }
  async function imageReference(file: File, signal: AbortSignal): Promise<string | null> {
    if (!retainImage) requireLocal()
    const extension = Object.entries(PASTED_IMAGE_MIME_TYPES).find(([, mime]) => mime === file.type)?.[0]
    if (!extension) throw new Error(`Image format ${file.type || 'unknown'} is not supported by the image saver.`)
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (signal.aborted || !isCurrent()) return null
    const path = await api.ui.savePastedImage({ bytes, extension })
    if (signal.aborted || !isCurrent()) return null
    try { return await selectedImage(path, bytes, file.type) }
    catch (cause) { throw new Error(`The image is saved at ${path}. ${presentError(cause)}`, { cause }) }
  }
  function fileReference(file: File): string {
    const resource = requireFileResource()
    if (resource.hostId !== 'local') throw new Error('This local file has not been transferred to the project machine. Your draft is kept; use Files to reference a file in that project.')
    const path = api.ui.pathForFile(file)
    if (!path) throw new Error('The original local file path is unavailable. Use Files to reference the original file.')
    return formatFileReferences([path], resource)
  }
  async function insertFiles(files: readonly File[], insert: ComposerInsert, singlePaste: boolean) {
    if (!isCurrent()) return
    const failures: Error[] = []
    function recordFailure(file: File, cause: unknown) {
      const { message, code, detail, logId } = describeError(cause)
      const error = Object.assign(new Error(`${file.name || 'Resource'}: ${message}`, { cause }), { code, detail, logId })
      failures.push(error)
      if (isCurrent() && (!singlePaste || retainImage)) feedback.report(error)
    }
    const images: ComposerImagePreparation[] = []
    const readers: (() => Promise<void>)[] = []
    const references = files.map((file): File | ComposerImagePreparation => {
      if (!file.type.startsWith('image/')) return file
      const cancel = new AbortController()
      let settle!: (reference: string | null) => void
      const result = new Promise<string | null>(resolve => { settle = resolve })
      const image = { file, cancel, result }
      images.push(image)
      target.images.add(cancel)
      cancel.signal.addEventListener('abort', () => settle(null), { once: true })
      readers.push(async () => {
        if (cancel.signal.aborted) return
        try { settle(await imageReference(file, cancel.signal)) }
        catch (error) {
          if (!cancel.signal.aborted) recordFailure(file, error)
          settle(null)
        }
      })
      return image
    })
    const preparation = images.length ? beginImageInsertion() : undefined
    try {
      await insertResolved(async () => {
        // A pair of readers can make independent progress without allocating the entire batch at once.
        let next = 0
        async function readNext() {
          while (next < readers.length) await readers[next++]!()
        }
        for (let worker = 0; worker < Math.min(2, readers.length); worker++) void readNext()
        const results = await Promise.all(references.map(reference => {
          if ('result' in reference) return reference.result
          try { return fileReference(reference) }
          catch (error) { recordFailure(reference, error); return null }
        }))
        if (!results.some(Boolean)) return ''
        if (preparation) {
          const remaining = references.filter((_, index) => results[index])
          await preparation.ready(remaining.every(item => 'cancel' in item) ? remaining : undefined)
        }
        return results.filter((value, index) => {
          const reference = references[index]!
          return value && (!('cancel' in reference) || !reference.cancel.signal.aborted)
        }).join(' ')
      }, preparation, insert, images)
      if (failures.length > 1 && isCurrent()) {
        const last = failures[failures.length - 1]!
        feedback.report(Object.assign(new Error(last.message, { cause: last }), { detail: failures.map(error => error.message).join('\n') }))
      }
      if (failures.length && isCurrent() && singlePaste && !retainImage) throw failures[0]
    } finally {
      for (const image of images) {
        target.images.delete(image.cancel)
        image.cancel.abort()
      }
      if (preparation) await preparation.finish()
    }
  }
  const pasteImage = Object.assign((file: File, insert: ComposerInsert) => {
    void feedback.run(() => insertFiles([file], insert, true))
  }, { insertionScope: scope })
  const dropFiles = (files: readonly File[], insert: ComposerInsert) => {
    feedback.dismiss()
    void insertFiles(files, insert, false).catch(error => { if (isCurrent()) feedback.report(error) })
  }
  const chooseFiles = () => feedback.run(async () => {
    const resource = requireFileResource()
    if (resource.hostId !== 'local') {
      if (onRemoteFiles) { onRemoteFiles(); return }
      throw new Error('The original project file browser is unavailable. Your draft is kept.')
    }
    await insertResolved(async () => {
      const chooser = defaultPath ? { defaultPath } : resource.workspacePath ? { defaultPath: resource.workspacePath } : undefined
      const paths = await api.ui.chooseFiles(chooser, document)
      return paths?.length ? formatFileReferences(paths, resource) : null
    })
  }, 'choose-files')
  const shortcutKey = JSON.stringify([scope, document?.windowId, document?.documentGeneration])
  const shortcutFocus = useRef<{ key: string; element: HTMLElement; editor: ComposerInsertionHandle | null } | null>(null)
  async function attachCapture(resolve: () => Promise<string | null>, documentKey?: string): Promise<void> {
    if (!isCurrent()) return
    const originalEditor = insertion.current
    const preparation = beginImageInsertion()
    const assertTarget = () => {
      if (!isCurrent() || insertion.current !== originalEditor || documentKey !== undefined && shortcut.current.key !== documentKey)
        throw new Error('The original message editor changed; your drafts were not replaced.')
    }
    let savedPath: string | null = null
    try {
      await insertResolved(async () => {
        if (!retainImage) requireLocal()
        savedPath = await resolve()
        if (!savedPath) return null
        assertTarget()
        let text = '@' + savedPath
        if (sessionControl || retainImage) {
          const data = await api.ui.readPastedImage(savedPath)
          assertTarget()
          const match = data?.dataUrl.match(/^data:(image\/[^;]+);base64,(.+)$/u)
          if (!match && retainImage) throw new Error('The original captured image bytes are unavailable for upload. No remote reference was inserted.')
          if (match) text = await selectedImage(savedPath, Uint8Array.from(atob(match[2]!), char => char.charCodeAt(0)), match[1]!)
        }
        await preparation.ready()
        assertTarget()
        return text
      }, preparation)
    } catch (cause) {
      if (savedPath) throw new Error(`Screenshot insertion into the original draft was not confirmed. The image is saved at ${savedPath}. ${presentError(cause)} Check the original draft and reference this image there if needed.`, { cause })
      throw cause
    } finally { await preparation.finish() }
  }
  const capture = (mode?: import('../../../shared/screenshot-source').ScreenshotCaptureMode, options?: import('../../../shared/screenshot-source').ScreenshotCaptureOptions) =>
    attachCapture(() => api.ui.captureScreenshot(mode, options), shortcutKey)
  const shortcut = useRef({ key: shortcutKey, enabled: false, document, attachCapture })
  shortcut.current = { key: shortcutKey, enabled: shortcutActive && !disabled && (hostId === 'local' || Boolean(retainImage)) && Boolean(document), document, attachCapture }
  const shortcutTarget = useMemo(() => ({ prepare() {
    const current = shortcut.current, focus = shortcutFocus.current
    if (current.key !== shortcutKey || !current.enabled || !current.document || !focus || focus.key !== shortcutKey ||
      focus.editor !== insertion.current || !focus.element.isConnected || focus.element.getAttribute('contenteditable') !== 'true' ||
      !focus.element.ownerDocument.hasFocus() || !focus.element.contains(focus.element.ownerDocument.activeElement)) return null
    let deliver!: (path: string | null) => void
    const image = new Promise<string | null>(resolve => { deliver = resolve })
    // Calling insert now pins the maintained editor's bookmark before any native UI opens.
    const inserted = current.attachCapture(() => image, shortcutKey)
    void inserted.catch(() => {}) // Main consumes this same outcome in complete; never replay it.
    return { document: current.document, complete(path: string | null) { deliver(path); return inserted } }
  } }), [shortcutKey])
  useEffect(() => () => releaseScreenshotTarget(shortcutTarget), [shortcutTarget])
  useEffect(() => { if (!shortcut.current.enabled) releaseScreenshotTarget(shortcutTarget) }, [shortcutTarget, shortcutActive, disabled, hostId, retainImage])
  const claimScreenshotTarget = (event?: { target: EventTarget | null }) => {
    const element = event?.target as HTMLElement | null | undefined
    if (element?.nodeType !== 1) return
    // HTML editing semantics identify the actual message input; toolbar focus is not input focus.
    const editable = element.closest<HTMLElement>('[contenteditable="true"]')
    if (editable && shortcut.current.enabled) {
      shortcutFocus.current = { key: shortcutKey, element: editable, editor: insertion.current }
      selectScreenshotTarget(shortcutTarget)
    } else selectScreenshotTarget(null)
  }
  const relativeReferencePath = (path: string) => logicalDirectory && (path === logicalDirectory || path.startsWith(logicalDirectory + '/'))
    ? path.slice(logicalDirectory.length + 1) : path
  const referencePaths = (paths: readonly string[]) => feedback.run(() => insertResolved(() =>
    formatFileReferences(paths.map(relativeReferencePath))))
  return { pasteImage, dropFiles, chooseFiles, capture, referencePaths, claimScreenshotTarget, preparingImage: images?.target === target }
}
