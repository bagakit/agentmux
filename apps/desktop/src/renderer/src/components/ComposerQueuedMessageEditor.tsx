import { InlineComposer } from '@agentmux/client-ui/components/InlineComposer'
import { expandComposerInput, restoreComposerInput } from '@agentmux/client-ui/composer-semantic-reference'
import { queuedImageReader } from './QueuedMessageBody'
import { ComposerTextarea } from '@agentmux/client-ui/input'
import { ActionFeedback } from '@agentmux/client-ui/components/ActionFeedback'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { ComposerEditFooter } from '@agentmux/client-ui/components/ComposerEditFooter'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ComposerQueuedMessage, QueuedImageEdit } from '../lib/queued-message'

export type EditQueuedMessage = (id: string, expectedText: string, nextText: string, images?: QueuedImageEdit) => Promise<void>
const editorLabel = '编辑待发消息'

/** Local edit draft; the queue owner rechecks identity, original text and admission on Save. */
export function ComposerQueuedMessageEditor({ entry, onSave, onCancel, status, tools, positionedByList = false }: {
  entry: ComposerQueuedMessage
  onSave: EditQueuedMessage
  onCancel: () => void
  status?: ReactNode
  tools?: ReactNode
  positionedByList?: boolean
}) {
  const fieldId = useId()
  const editorRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [original] = useState(entry)
  const images = original.inputImages?.length ? original.inputImages : undefined
  const readPastedImage = images && queuedImageReader(original)
  const [text, setText] = useState(() => restoreComposerInput(original.text, images))
  const [composing, setComposing] = useState(false)
  const canSave = entry.editable && !composing && !!text.trim()
  const [expanded, setExpanded] = useState(false)
  const inFlight = useRef(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useLayoutEffect(() => {
    if (!positionedByList) editorRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [positionedByList, error, entry.editable])
  const input = () => textareaRef.current ?? editorRef.current?.querySelector<HTMLElement>('[role="textbox"]')
  // The rich editor becomes editable again after the failed save has rendered.
  useEffect(() => {
    const editor = editorRef.current
    if (error && !saving && editor && editor.ownerDocument.activeElement === editor && !editor.closest('[hidden]')) {
      input()?.focus({ preventScroll: true })
    }
  }, [error, saving])
  const save = async () => {
    if (inFlight.current || !canSave) return
    inFlight.current = true
    // Save and the rich input both become disabled. Keep focus here only until the user moves it.
    const editor = editorRef.current
    if (editor?.contains(editor.ownerDocument.activeElement)) editor.focus({ preventScroll: true })
    setSaving(true); setError(null)
    try {
      if (images) {
        const next = expandComposerInput(text)
        await onSave(entry.id, original.text, next.text, { expected: images, next: next.inputImages })
      } else await onSave(entry.id, original.text, text)
      onCancel()
    } catch (failure) {
      setError(presentError(failure))
    } finally { inFlight.current = false; setSaving(false) }
  }
  return <div ref={editorRef} tabIndex={-1} className="composer-queued-editor" data-editing-id={entry.id} onKeyDown={event => {
    // Arrow/Home/End and Enter belong to this text draft, never floating queue navigation or Send.
    event.stopPropagation()
    if (!composing && !isImeOwnedKeyboardEvent(event) && event.key === 'Escape' && !saving) { event.preventDefault(); onCancel() }
  }}>
    <div className="composer-queued-editor__heading">
      <label htmlFor={images ? undefined : fieldId}>{editorLabel}</label>
      {status}
    </div>
    {images ? <div className="composer composer-queued-editor__images" id={fieldId} data-expanded={expanded || undefined}>
      <InlineComposer aria-label={editorLabel} {...(error ? { 'aria-description': error } : {})}
        {...(readPastedImage ? { readPastedImage } : {})}
        value={text} onValueChange={setText} onCompositionActivity={setComposing} disabled={saving}
        placeholder="" autoFocus onKeyDown={() => {}} />
    </div> : <ComposerTextarea variant="compact" expanded={expanded} syntax="markdown" id={fieldId} ref={textareaRef} autoFocus={!positionedByList} aria-label={editorLabel}
      aria-describedby={error ? `${fieldId}-save-error` : undefined} rows={3} value={text} onValueChange={setText} readOnly={saving} />}
    <ActionFeedback bounded tabIndex={error ? 0 : undefined}>
      {!entry.editable ? <span role="status">原消息已锁定，编辑稿仍可复制。</span> : null}
      {error ? <span id={`${fieldId}-save-error`} role="alert">{error}</span> : entry.editable
        ? <span role="status">{saving ? <><SemanticIcon name="status.loading" animation="spin" size={13} /> 正在保存待发消息</>
          : '保存修改后仍需单独发送。'}</span> : null}
    </ActionFeedback>
    <ComposerEditFooter leading={<>
      {tools}
      <Button aria-controls={fieldId} aria-expanded={expanded} onMouseDown={event => {
        if (event.button === 0 && input() === event.currentTarget.ownerDocument.activeElement) event.preventDefault()
      }} onClick={() => setExpanded(current => !current)}>
        {expanded ? '收起正文' : '展开正文'}
      </Button>
    </>}>
      <Button onClick={onCancel} disabled={saving}>取消</Button>
      <Button variant="primary" aria-label="保存待发消息" aria-busy={saving} disabled={saving || !canSave} onClick={() => { void save() }}>保存</Button>
    </ComposerEditFooter>
  </div>
}
