import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { AutomationSavedFiltersProps } from '@agentmux/client-ui/automation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { filterLimit, nameLimit, readFilters, savedFilter, writeFilters, type FilterList, type SavedFilter } from './saved-filters'
import './saved-filters.css'

const Bookmark = semanticIconComponent('object.bookmark')
const Remove = semanticIconComponent('action.remove')

// The filter toolbar can unmount while a Desktop checkpoint is in flight.
// Keep the request and its original revision with this Automation window.
export function useSavedFilterEditor() {
  const draft = useRef('')
  const [list, setList] = useState<FilterList>()
  const [full, setFull] = useState(false)
  const [busy, setBusy] = useState<'reading' | 'writing'>()
  const [issue, setIssue] = useState<'read' | 'changed' | SavedFilter[]>()

  async function load() {
    setBusy('reading')
    setIssue(undefined)
    try { setList(await readFilters()) }
    catch { setIssue('read') }
    finally { setBusy(undefined) }
  }

  async function save(items: SavedFilter[]) {
    if (!list || busy) return
    setBusy('writing')
    setFull(false)
    try {
      const next = await writeFilters(list, items)
      if (next === 'full') { setFull(true); return }
      if (!next) { setIssue('changed'); return }
      if (items.length > list.items.length) draft.current = ''
      setList(next)
      setIssue(undefined)
      return true
    } catch { setIssue(items) }
    finally { setBusy(undefined) }
  }

  return { draft, list, full, busy, issue, load, save }
}

export function SavedFilters({ value, available, onApply, editor }: AutomationSavedFiltersProps & {
  editor: ReturnType<typeof useSavedFilterEditor>
}) {
  const { draft, list, full, busy, issue, load } = editor
  const panel = useId()
  const nameField = useRef<HTMLInputElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(() => draft.current)
  const [removing, setRemoving] = useState('')
  const trimmed = name.trim()
  useLayoutEffect(() => {
    if (!busy) setName(draft.current)
  }, [busy, draft])

  function editName(next: string) {
    draft.current = next
    setName(next)
  }

  function close() {
    setOpen(false)
    setRemoving('')
    trigger.current?.focus({ preventScroll: true })
  }
  async function save(items: SavedFilter[]) {
    nameField.current?.focus({ preventScroll: true })
    if (await editor.save(items)) setRemoving('')
  }

  const candidate = open && trimmed ? savedFilter(trimmed, value) : undefined
  const reason = !open || !list || issue ? '' :
    list.items.length >= filterLimit ? 'Delete a saved filter to add another.' :
    !value.query.trim() && !value.kind && !value.hostId && !value.target && !value.role ? 'Choose a filter to save on this device.' :
    !available(value) ? 'Original target unavailable. Refresh to check again.' :
    list.items.some(item => item.name.toLowerCase() === trimmed.toLowerCase()) ? 'That name is in use.' :
    candidate && !candidate.success ? 'Check the name and filter values.' : ''
  return <>
    <button type="button" className="aw-saved-toggle" ref={trigger} aria-label="Saved filters" title="Saved filters on this device"
      aria-controls={open ? panel : undefined} aria-expanded={open} data-tone={issue ? 'warn' : undefined}
      onClick={() => {
        if (open) close()
        else { setOpen(true); if (!busy && !issue) void load() }
      }}>
      <Bookmark size={14} aria-hidden />Saved
    </button>
    {open && <section id={panel} className="aw-saved" aria-label="Saved filters on this device"
      onBlur={event => {
        const next = event.relatedTarget as HTMLElement | null
        if (next && next !== trigger.current && !event.currentTarget.contains(next)) {
          setOpen(false)
          setRemoving('')
        }
      }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || isImeOwnedKeyboardEvent(event)) return
        event.preventDefault()
        event.stopPropagation()
        if (removing) { cancel.current?.focus(); setRemoving('') }
        else close()
      }}>
      <form onSubmit={event => {
        event.preventDefault()
        if (candidate?.success && list && !issue && !reason && !busy) void save([candidate.data, ...list.items])
      }}>
        <input ref={nameField} autoFocus type="text" aria-label="Filter name" placeholder="Filter name" value={name} maxLength={nameLimit}
          autoComplete="off" readOnly={!!busy || !!issue} onChange={event => editName(event.currentTarget.value)} />
        <button type="submit" disabled={!trimmed || !list || !!busy || !!issue || !!reason}>Save filter</button>
      </form>
      {issue ? <div role="status" data-tone="warn">
        <span>{issue === 'read' ? 'Could not read saved filters. Your current filters are unchanged.' :
          issue === 'changed' ? 'Saved filters changed. Reload to see the latest list.' :
          'Save unconfirmed. Your current filters are unchanged.'}</span>
        <button type="button" disabled={!!busy} onClick={() => void (Array.isArray(issue) ? save(issue) : load())}>
          {issue === 'changed' ? 'Reload' : 'Retry'}
        </button>
      </div> : <small role="status">{busy ? (busy === 'writing' ? 'Saving…' : 'Loading…') : full ? 'Saved filters are full. Shorten the search or delete a filter.' : reason || 'On this device · Dates are not saved'}</small>}
      {!!list?.items.length && <ul>
        {list.items.map(item => {
          const ready = available(item.filters)
          return <li key={item.name}>
            <button type="button" disabled={!ready} title={item.name} onClick={() => {
              if (available(item.filters)) { close(); onApply(item.filters) }
            }}>
              <span>{item.name}</span>{!ready && <small>Target unavailable</small>}
            </button>
            {removing === item.name && <button type="button" className="aw-saved-delete" disabled={!!busy || !!issue}
              onClick={() => void save(list.items.filter(row => row !== item))}>Delete</button>}
            <button type="button" ref={removing === item.name ? cancel : undefined}
              aria-label={removing === item.name ? 'Cancel' : 'Delete ' + item.name}
              title={removing === item.name ? undefined : 'Delete saved filter'}
              disabled={removing !== item.name && (!!busy || !!issue)}
              onClick={event => {
                event.currentTarget.focus()
                setRemoving(removing === item.name ? '' : item.name)
              }}>
              {removing === item.name ? 'Cancel' : <Remove size={14} aria-hidden />}
            </button>
          </li>
        })}
      </ul>}
    </section>}
  </>
}
