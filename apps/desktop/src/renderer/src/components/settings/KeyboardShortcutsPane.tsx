import { SearchInput } from '@agentmux/client-ui/input'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { buildCheatSheet, type CheatSheetRow, type CheatSheetGroupId } from '../../lib/shortcut-cheat-sheet'
import { bindingById, type ShortcutBinding } from '../../lib/shortcut-registry'
import { isMacPlatform } from '../../lib/host-platform'
import { api } from '../../lib/api'
import { SCREENSHOT_SHORTCUTS, type ScreenshotShortcutStatuses } from '../../../../shared/screenshot-shortcut'
import '../../styles/settings-keyboard-shortcuts.css'

function scopeDescription(binding: ShortcutBinding): string {
  switch (binding.scope) {
    case 'system': return 'Also available from other apps'
    case 'window': return binding.gate === 'not-in-editable' ? 'Outside text inputs and terminals' : 'Available while typing'
    case 'terminal': return 'When a terminal has focus'
    case 'editor': return 'When an editor has focus'
    case 'launcher': return 'In the prompt input'
    case 'message-tool': return 'In the message editor or its suggestion list'
    case 'browser': return 'When a page or its toolbar has focus'
  }
}

const aliases = new Map(Object.entries({
  '⌘': 'cmd', command: 'cmd', '⌥': 'alt', option: 'alt', '⇧': 'shift', control: 'ctrl',
  '←': 'left', '→': 'right', '↑': 'up', '↓': 'down', escape: 'esc'
}))
const normalizedKey = (key: string) => aliases.get(key) ?? key
const modifiers = new Set(['cmd', 'alt', 'shift', 'ctrl'])
const chord = (keys: string[]) => keys.map(key => normalizedKey(key.toLowerCase())).sort().join(' ')

function groupedRows(rows: CheatSheetRow[]) {
  const grouped = new Map<string, CheatSheetRow[]>()
  for (const row of rows) {
    // These are the two alternate spellings of the same window commands in the registry.
    const id = row.id === 'workbench.previous-tab.arrow' || row.id === 'workbench.next-tab.arrow'
      ? row.id.slice(0, -'.arrow'.length) : row.id
    const previous = grouped.get(id)
    if (previous) previous.push(row)
    else grouped.set(id, [row])
  }
  return [...grouped.values()]
}

export function KeyboardShortcutsPane({ group: groupId }: { group?: CheatSheetGroupId } = {}) {
  const [query, setQuery] = useState('')
  const [selectedGroup, setSelectedGroup] = useState<CheatSheetGroupId | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const isMac = isMacPlatform()
  const [captureStatus, setCaptureStatus] = useState<ScreenshotShortcutStatuses | null>(null)
  const [captureIssue, setCaptureIssue] = useState<string | null>(null)
  useEffect(() => {
    let current = true
    if (isMac) void api.ui.screenshotShortcutStatus().then(status => { if (current) { setCaptureStatus(status); setCaptureIssue(null) } }, error => {
      if (current) setCaptureIssue(`Shortcut registration could not be observed: ${String(error)}. The Capture button remains available.`)
    })
    return () => { current = false }
  }, [isMac])
  const groups = useMemo(() => buildCheatSheet(isMac).filter(group => !groupId || group.id === groupId), [isMac, groupId])
  const primaryKeys = useMemo(() => new Set(groups.flatMap(group => group.rows.map(row =>
    normalizedKey(row.keys.at(-1)!.toLowerCase())))), [groups])
  const terms = query.toLowerCase().replace(/[⌘⌥⇧←→↑↓]/gu, ' $& ').split(/[+\s]+/).filter(Boolean)
  // Expand words such as “command” only when the query describes keys.
  const keys = terms.map(normalizedKey)
  const modifierOnly = keys.every(key => modifiers.has(key))
  const exact = keys.length > 1 && primaryKeys.has(keys.at(-1)!) && keys.slice(0, -1).every(key => modifiers.has(key))
    ? chord(keys) : null
  const visible = groups.filter(group => groupId || !selectedGroup || group.id === selectedGroup).map(group => ({ ...group, rows: group.rows.filter(row => {
    if (exact) return chord(row.keys) === exact
    const text = `${row.label} ${row.description ?? ''} ${group.title} ${row.keys.join(' ')} ${chord(row.keys)}`.toLowerCase()
    return terms.every((term, index) => text.includes(term) || (modifierOnly && text.includes(keys[index]!)))
  }) })).filter(group => group.rows.length > 0)
  const count = visible.reduce((total, group) => total + group.rows.length, 0)
  function clearSearch(): void { setQuery(''); search.current?.focus() }
  function captureRegistration(id: string): string | null {
    const binding = SCREENSHOT_SHORTCUTS.find(binding => binding.id === id)
    if (!binding) return null
    const status = binding.background === 'included' ? captureStatus : captureStatus?.alternate
    return captureIssue ?? (status?.state === 'registered' ? 'Registered with macOS' : status?.message ?? 'Checking system shortcut registration…')
  }

  return <div className="keyboard-shortcuts" data-keyboard-shortcuts>
    <div className="keyboard-shortcuts__intro"><p>Read-only reference for {isMac ? 'macOS' : 'this platform'}.</p></div>
    <div className="keyboard-shortcuts__tools">
      <SearchInput className="keyboard-shortcuts__search" ref={search} aria-label="Find a command or shortcut" clearLabel="Clear shortcut search"
        placeholder="Find a command or shortcut" value={query} onValueChange={setQuery} />
      <span className="keyboard-shortcuts__count" role="status">{count} {count === 1 ? 'binding' : 'bindings'}</span>
    </div>
    {!groupId ? <div className="keyboard-shortcuts__contexts" aria-label="Shortcut context">
      <button type="button" aria-pressed={selectedGroup === null} onClick={() => setSelectedGroup(null)}>All contexts</button>
      {groups.map(group => <button key={group.id} type="button" aria-pressed={selectedGroup === group.id} onClick={() => setSelectedGroup(group.id)}>{group.title}</button>)}
    </div> : null}
    {count === 0 ? <div className="keyboard-shortcuts__empty"><p>No shortcuts match “{query}”.</p><Button type="button" onClick={clearSearch}>Clear search</Button></div> : null}
    {visible.map(group => {
      const captures = group.rows.every(row => SCREENSHOT_SHORTCUTS.some(binding => binding.id === row.id))
      return <section key={group.id} className="keyboard-shortcuts__group" data-shortcut-group={group.id}>
      {!groupId ? <header><h3>{group.title}</h3><p>{scopeDescription(bindingById(group.rows[0]!.id)!)}</p>
        {captures ? <p>Copies the image to the clipboard and attaches it to the focused local message input.</p> : null}
      </header> : null}
      <ul>{groupedRows(group.rows).map(bindings => { const row = bindings[0]!; return <li key={row.id} data-binding-id={bindings.length === 1 ? row.id : undefined} data-tab-selection={row.id.startsWith('workbench.select-tab.') || undefined}>
        <span className="keyboard-shortcuts__label">{row.label}{!captures && row.description ? <small>{row.description}</small> : null}{captureRegistration(row.id) ? <small role="status">{captureRegistration(row.id)}</small> : null}</span>
        <span className="keyboard-shortcuts__alternatives">{bindings.map(binding => <span key={binding.id} data-binding-id={bindings.length === 1 ? undefined : binding.id} className="keyboard-shortcuts__chord">{binding.keys.map((token, index) => <kbd key={index}>{token}</kbd>)}</span>)}</span>
      </li>})}</ul>
    </section>})}
  </div>
}
