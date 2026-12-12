import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { SessionSnapshot } from '../../../shared/contracts'
import { browserAnnotationDisplayNumbers, type BrowserAnnotation } from '../lib/browser-annotations'
import { composerSubmitMode } from '../lib/composer-submit-mode'

const ThemeActionCreateConversationIcon = semanticIconComponent('action.create-conversation')
const ThemeActionRemoveIcon = semanticIconComponent('action.remove')
const ThemeActionAddToDraftIcon = semanticIconComponent('action.add-to-draft')


export function BrowserAnnotationsPanel({
  annotations,
  currentNavigationByBrowserId,
  agentSessions,
  onDelete,
  onClear,
  onAddToComposer
}: {
  annotations: BrowserAnnotation[]
  currentNavigationByBrowserId: Readonly<Record<string, string>>
  agentSessions: Array<Extract<SessionSnapshot, { kind: 'agent' }>>
  onDelete(browserId: string, annotationId: string): void
  onClear(): void
  onAddToComposer(sessionId: string, annotations: BrowserAnnotation[]): void
}) {
  const eligibleAgents = useMemo(() => agentSessions.filter((session) => composerSubmitMode(session).canType), [agentSessions])
  const [targetSessionId, setTargetSessionId] = useState('')
  const target = eligibleAgents.find(session => session.id === targetSessionId)
  const numbers = useMemo(() => browserAnnotationDisplayNumbers(annotations), [annotations])
  const currentAnnotations = annotations.filter((annotation) => (
    currentNavigationByBrowserId[annotation.browserId] === annotation.navigationId
  ))

  useEffect(() => {
    if (eligibleAgents.some(({ id }) => id === targetSessionId)) return
    setTargetSessionId(eligibleAgents.length === 1 ? eligibleAgents[0]!.id : '')
  }, [eligibleAgents, targetSessionId])

  return (
    <section className="browser-annotations" aria-label="Browser annotations">
      <header><ThemeActionCreateConversationIcon size={14} /><span><strong>Element annotations</strong><small>Add current-page notes to an Agent’s draft.</small></span></header>
      {annotations.length === 0 ? (
        <p>Select an element in a Browser tab, then add an annotation.</p>
      ) : (
        <div className="browser-annotations__list">
          {annotations.map((annotation, index) => {
            const current = currentNavigationByBrowserId[annotation.browserId] === annotation.navigationId
            return (
              <article key={annotation.id} className={current ? '' : 'stale'}>
                <b>{numbers[index]}</b>
                <span>
                  <strong>{annotation.selection.accessibleName || `<${annotation.selection.tagName}>`}</strong>
                  <small>{current ? annotation.note || annotation.selection.selector : 'Page changed · annotation is stale'}</small>
                </span>
                <button type="button" aria-label="Delete annotation" onClick={() => onDelete(annotation.browserId, annotation.id)}><ThemeActionRemoveIcon size={12} /></button>
              </article>
            )
          })}
        </div>
      )}
      {annotations.length > 0 ? (
        <div className="browser-annotations__handoff">
          <label>
            <span>Agent Composer</span>
            <select value={targetSessionId} onChange={(event) => setTargetSessionId(event.target.value)}>
              <option value="">Choose an Agent…</option>
              {eligibleAgents.map((session) => <option key={session.id} value={session.id}>{session.label}</option>)}
            </select>
          </label>
          <div>
            <Button type="button" onClick={onClear}>Clear all</Button>
            <Button
              variant="primary"
              type="button"
              disabled={!target || currentAnnotations.length === 0}
              onClick={() => { if (target) onAddToComposer(target.id, currentAnnotations) }}
            >
              <ThemeActionAddToDraftIcon size={12} /> Add to Composer
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  )
}
