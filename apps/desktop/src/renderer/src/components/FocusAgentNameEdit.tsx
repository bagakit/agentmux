import { useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { Button } from '@agentmux/client-ui/components/Button'
import { TextInput } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { FocusNameEditor, FocusNameSave } from '../lib/focus-name-edit'
import type { FocusContext } from '../lib/focus-context'
import { useFocusRenamePlacement } from '../lib/use-focus-renames'

const SaveIcon = semanticIconComponent('action.confirm'), CancelIcon = semanticIconComponent('action.close')
type Feedback =
  | { kind: 'review' | 'checked'; message: string }
  | { kind: 'confirm'; message: string; operationId: string; version: number; nameRevision: number }

/** One editor holds one original name owner and its last observed revision. */
export function FocusAgentNameEdit({ name, revision, owner, className, context, onClose, children, ...surfaceProps }: {
  name: string; revision: number; owner: FocusNameEditor; className: string
  context: FocusContext; onClose(restoreFocus: boolean): void; children?: (title: ReactNode) => ReactNode
} & Omit<ComponentProps<'div'>, 'children' | 'onClose'>) {
  const outside = useFocusRenamePlacement(context)
  const fallback = useRef<HTMLInputElement | null>(null)
  useLayoutEffect(() => { fallback.current = outside?.current ?? null })
  const [draft, setDraft] = useState(name)
  const [progress, setProgress] = useState<'Saving name…' | 'Checking name…' | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const basis = useRef(revision)
  const editVersion = useRef(0), operation = useRef<object | null>(null)
  const surface = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const feedbackId = useId()
  useLayoutEffect(() => {
    if (input.current) {
      input.current.focus()
      input.current.select()
      input.current.scrollLeft = 0
    }
    return () => { operation.current = null }
  }, [])

  function close() {
    const editor = surface.current
    const focused = Boolean(editor?.contains(editor.ownerDocument.activeElement))
    if (focused) fallback.current?.focus({ preventScroll: true })
    onClose(focused && !fallback.current)
  }

  function settle(result: FocusNameSave, version: number) {
    if (!result.applied) {
      setFeedback({ kind: 'review', message: result.issue ?? 'The name was not applied. Check the current name before saving again.' })
    } else if (result.diskDurability !== 'confirmed') {
      setFeedback({ kind: 'confirm', operationId: result.operationId, version, nameRevision: result.nameRevision,
        message: result.issue ?? 'The name was applied. Its disk save is unconfirmed.' })
    } else {
      basis.current = result.nameRevision
      if (editVersion.current === version) close()
      else setFeedback({ kind: 'checked', message: 'Earlier name saved. Your newer draft is ready to save.' })
    }
  }

  async function run(label: NonNullable<typeof progress>, action: (current: () => boolean) => Promise<void>) {
    if (operation.current) return
    const token = {}
    operation.current = token
    const current = () => operation.current === token
    setProgress(label)
    try { await action(current) }
    catch (error) {
      if (current()) setFeedback(feedback?.kind === 'confirm'
        ? { ...feedback, message: presentError(error) }
        : { kind: 'review', message: presentError(error) })
    }
    finally {
      if (current()) { operation.current = null; setProgress(null) }
    }
  }

  const needsCheck = feedback?.kind === 'review' || feedback?.kind === 'confirm'
  function save() {
    if (needsCheck) return
    const version = editVersion.current
    void run('Saving name…', async current => {
      const result = await owner.save(draft.trim() || null, basis.current)
      if (current()) settle(result, version)
    })
  }
  function check() {
    void run('Checking name…', async current => {
      if (feedback?.kind === 'confirm') {
        const result = await owner.confirm(feedback.operationId)
        if (!current()) return
        if (result.applied && result.diskDurability === 'confirmed' && result.nameRevision !== feedback.nameRevision) {
          setFeedback({ kind: 'review', message: 'Your earlier save was confirmed. The name has changed since then. Check the current name before saving again.' })
        } else settle(result, feedback.version)
      } else {
        const actual = await owner.inspect()
        if (!current()) return
        basis.current = actual.nameRevision
        setFeedback({ kind: 'checked', message: `Current name: ${actual.override ?? 'default'}. Your draft is kept.` })
      }
    })
  }

  const closeLabel = progress || feedback?.kind === 'confirm' ? 'Close rename editor' : 'Cancel rename'
  const title = <span className="focus-context__rename-line">
    <TextInput ref={input} className="focus-context__rename" value={draft} aria-label={`Rename Agent ${name}`}
      aria-describedby={progress || feedback ? feedbackId : undefined}
      onChange={event => { ++editVersion.current; setDraft(event.target.value) }} />
    {!needsCheck ? <IconButton className="focus-context__rename-save" aria-label="Save name" aria-disabled={progress !== null || undefined} onClick={save}>
      <SaveIcon size={14} aria-hidden="true" />
    </IconButton> : null}
    <IconButton aria-label={closeLabel} onClick={close}><CancelIcon size={13} aria-hidden="true" /></IconButton>
  </span>
  return <div {...surfaceProps} ref={surface} className={`${className} focus-context--renaming`} data-session-id={context.id} onKeyDown={event => {
    event.stopPropagation()
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') { event.preventDefault(); close() }
    if (event.key === 'Enter' && event.target === input.current) { event.preventDefault(); save() }
  }}>
    {children ? children(title) : title}
    {outside ? <div className="focus-context__rename-feedback" role="status">Outside current filters</div> : null}
    {progress || feedback ? <div className="focus-context__rename-feedback">
      <span role="status" id={feedbackId}>{progress ?? feedback?.message}</span>
      {needsCheck ? <Button aria-disabled={progress !== null || undefined} onClick={check}>{feedback.kind === 'confirm' ? 'Confirm saved name' : 'Check current name'}</Button> : null}
    </div> : null}
  </div>
}
