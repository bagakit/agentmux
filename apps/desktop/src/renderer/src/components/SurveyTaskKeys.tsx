import { useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import type { SurveyDeriveRecord } from '../../../shared/survey-derive-history'
import { isMacPlatform } from '../lib/host-platform'
import type { TaskBatches } from './SurveyTaskBatch'
import '../styles/survey-task-keys.css'

const Keyboard = semanticIconComponent('object.keyboard')

function TaskKeyHelp({ id }: { id: string }) {
  const primary = isMacPlatform() ? '⌘' : 'Ctrl'
  return <section id={id} className="survey-task-help" aria-label="Survey shortcuts" tabIndex={0}>
    <strong>Task rows</strong>
    <span>Search tasks</span><kbd>/</kbd>
    <span>From search to first result</span><kbd>↓</kbd>
    <span>Back to pages and groups</span><kbd>←</kbd>
    <span>Close help → clear selection → close preview</span><kbd>Esc</kbd>
    <span>Move through results</span><kbd>↑ ↓ · Home End</kbd>
    <span>Open task · Return to list</span><kbd>Enter · Esc</kbd>
    <span>Preview request · Rename</span><kbd>P · F2</kbd>
    <span>Select · Select all saved results</span><kbd>Space · {primary} A</kbd>
    <span>Go to batch actions</span><kbd>B</kbd>
    <strong>Pages and groups</strong>
    <span>Move focus</span><kbd>↑ ↓ · Home End</kbd>
    <span>Toggle selection</span><kbd>{primary} Enter</kbd>
    <span>Select range</span><kbd>Shift Enter</kbd>
    <span>Draft from selected pages or resume</span><kbd>D</kbd>
    <span>Search tasks</span><kbd>T</kbd>
    <span>Expand or collapse group</span><kbd>Enter</kbd>
  </section>
}

// Only task rows own navigation keys. Editing, menus and browser content keep
// their normal keyboard handling, including the IME's final Enter and Escape.
export function useTaskKeys(search: RefObject<HTMLInputElement | null>, batches: TaskBatches,
  eligible: Set<SurveyDeriveRecord>, collapsePreview: (() => void) | undefined) {
  const [help, setHelp] = useState(false)
  const helpId = useId()
  const helpButton = useRef<HTMLButtonElement>(null)
  function toggleHelp() {
    const button = helpButton.current
    if (button?.ownerDocument.activeElement?.id === helpId) button.focus()
    setHelp(!help)
  }
  const batchOrigin = useRef<HTMLElement | null>(null)
  const { selected, confirming, pending } = batches.batch
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const root = event.currentTarget
    const target = event.target as HTMLElement
    if (event.defaultPrevented || !root.contains(target) || isImeOwnedKeyboardEvent(event) || event.altKey) return
    const row = target.matches('.survey-task')
    const primary = event.metaKey !== event.ctrlKey
    const key = event.key
    function handle(run: () => void, repeat = false) {
      event.preventDefault()
      event.stopPropagation()
      if (repeat || !event.repeat) run()
    }
    if (event.metaKey || event.ctrlKey) {
      if (row && primary && !event.shiftKey && key.toLowerCase() === 'a' && eligible.size && !confirming && !pending)
        handle(() => batches.select(new Set(eligible)))
      return
    }
    if (key === 'Escape' && !event.shiftKey) {
      if (help) handle(toggleHelp)
      else if (selected.size && !pending) handle(() => {
        if (target.closest('.survey-task-bulk')) {
          const origin = batchOrigin.current
          if (origin && root.contains(origin)) origin.focus()
          else search.current?.focus()
        }
        batches.cancel()
      })
      else if (collapsePreview) handle(collapsePreview)
      return
    }
    if (target === search.current) {
      if (!event.shiftKey && (key === 'ArrowDown' || key === 'ArrowUp')) {
        const results = root.querySelectorAll<HTMLButtonElement>('.survey-task')
        const first = key === 'ArrowDown' ? results[0] : results[results.length - 1]
        if (first) handle(() => first.focus())
      }
      return
    }
    if (target.closest('input, select, textarea, [contenteditable], [role="combobox"]')) return
    if (key === '?') { handle(toggleHelp); return }
    if (event.shiftKey) return
    if (key === '/') { handle(() => { setHelp(false); search.current?.focus(); search.current?.select() }); return }
    if (!row) return
    if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) {
      const results = [...root.querySelectorAll<HTMLElement>('.survey-task')]
      const here = results.indexOf(target)
      const next = key === 'Home' ? 0 : key === 'End' ? results.length - 1 : here + (key === 'ArrowUp' ? -1 : 1)
      handle(() => (results[next] ?? (next < 0 ? search.current : target))?.focus(), true)
      return
    }
    const entry = target.closest('article')
    if (key === ' ') {
      const checkbox = entry?.querySelector<HTMLInputElement>('input[type="checkbox"]')
      handle(() => checkbox?.click())
    } else if (key === 'F2') {
      const rename = entry?.querySelector<HTMLButtonElement>('.survey-task-edit')
      if (rename) handle(() => rename.click())
    } else if (key === 'p') {
      const preview = entry?.querySelector<HTMLButtonElement>('.survey-task-toggle')
      if (preview) handle(() => preview.click())
    } else if (key === 'b' && selected.size) {
      const button = root.querySelector<HTMLButtonElement>('.survey-task-choices button, .survey-task-confirm button')
      if (button) handle(() => { batchOrigin.current = target; button.focus() })
    }
  }
  return {
    onKeyDown,
    trigger: <button ref={helpButton} type="button" className="survey-icon-button survey-task-key-trigger" aria-label="Keyboard shortcuts"
      title="Keyboard shortcuts (?)" aria-keyshortcuts="?" aria-expanded={help} aria-controls={help ? helpId : undefined} onClick={toggleHelp}>
      <Keyboard size={15} /> Shortcuts <kbd aria-hidden="true">?</kbd>
    </button>,
    guide: help && <TaskKeyHelp id={helpId} />
  }
}
