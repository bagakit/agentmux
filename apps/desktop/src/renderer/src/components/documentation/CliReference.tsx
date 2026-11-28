import type { AgentMuxCliHelpEntry as Entry } from '@agentmux/core/cli-help'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { TextInput } from '@agentmux/client-ui/input'
import { ContentCopyButton } from '@agentmux/client-ui/components/ContentCopyButton'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../lib/api'
import { isImeCompositionKeyDown } from '../../lib/ime-composition-keyboard-event'
import './cli-reference.css'

const words = (path: string) => path.replaceAll('.', ' ')
const batch = 40

function search(entries: readonly Entry[], query: string) {
  const phrase = words(query.trim().toLowerCase()).split(/\s+/u)
    .filter(token => token && !['amux', '--help', '-h', '--full'].includes(token)).join(' ')
  if (!phrase) return entries.filter(item => !item.path.includes('.')).sort((a, b) => a.path.localeCompare(b.path))
  const tokens = phrase.split(' ')
  const hits = []
  for (const item of entries) {
    const name = words(item.path)
    const text = name + ' ' + item.summary.toLowerCase() + ' ' + (item.usage ?? '').toLowerCase() + ' ' + (item.options ?? []).join(' ')
    if (tokens.every(token => text.includes(token))) {
      const rank = name === phrase ? 0 : name.startsWith(phrase + ' ') ? 1 : name.startsWith(phrase) ? 2 : name.includes(phrase) ? 3 : 4
      hits.push({ item, rank })
    }
  }
  return hits.sort((a, b) => a.rank - b.rank).map(result => result.item)
}

// Mount with a new key for each selected path and disclosure level. Late reads cannot replace a newer selection.
function ReferenceText({ path, full }: { path: string; full: boolean }) {
  const [attempt, setAttempt] = useState(0)
  const [text, setText] = useState<string | null>()
  useEffect(() => {
    let current = true
    void api.ui.readCliHelp(path, full).then(value => {
      if (current) setText(value ?? (full ? null : ''))
    }, () => { if (current) setText(null) })
    return () => { current = false }
  }, [path, full, attempt])
  if (text === null) return <p role="alert">Could not load the command notes. <Button onClick={() => {
    setText(undefined)
    setAttempt(n => n + 1)
  }}>Retry</Button></p>
  if (text === undefined) return <p role="status">Reading help…</p>
  return text && <pre className="cli-ref__notes">{text}</pre>
}

function Preview({ entry, byPath, select }: {
  entry: Entry
  byPath: Map<string, Entry>
  select(path: string): void
}) {
  const [full, setFull] = useState(false)
  const name = words(entry.path)
  const invocation = 'amux ' + name
  const syntax = invocation + (entry.usage ? ' ' + entry.usage : '')
  const help = 'amux --help ' + (full ? '--full ' : '') + name
  const group = entry.kind === 'group'
  return <>
    <div className="cli-ref__kind">
      <span>{group ? 'Group' : 'Command'}</span>
      <Button aria-expanded={full} onClick={() => setFull(value => !value)}>{full ? 'Show overview' : 'Show full help'}</Button>
    </div>
    <div className="cli-ref__heading">
      <h3>{invocation}</h3>
      <ContentCopyButton label="Copy help command" actionLabel="Copy help command" text={help} identity={entry.path} />
    </div>
    {!full && <p className="cli-ref__summary">{entry.summary}</p>}
    {!full && entry.usage && <section className="cli-ref__syntax">
      <div><h4>Usage</h4><ContentCopyButton label="Copy syntax" actionLabel="Copy syntax" text={syntax} identity={entry.path} /></div>
      <pre>{syntax.split(/(\S*--[a-z][\w-]*\S*)/gu).map((part, i) => i % 2 ? <span key={i}>{part}</span> : part)}</pre>
    </section>}
    {!full && entry.children.length > 0 && <section>
      <h4>Subcommands</h4>
      <div className="cli-ref__children">{entry.children.map(path => {
        const child = byPath.get(path)!
        return <button type="button" key={path} onClick={() => select(path)}>
          <code>{path.slice(entry.path.length + 1)}</code>
          <span>{child.summary}</span>
          <SemanticIcon name="navigation.disclosure" size={14} aria-hidden="true" />
        </button>
      })}</div>
    </section>}
    <ReferenceText key={String(full)} path={entry.path} full={full} />
    {!full && <code className="cli-ref__guide">amux {entry.module} --skill</code>}
  </>
}

export function CliReference() {
  const [entries, setEntries] = useState<readonly Entry[] | null>()
  const [attempt, setAttempt] = useState(0)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [limit, setLimit] = useState(batch)
  const [reading, setReading] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const preview = useRef<HTMLElement>(null)
  const id = useId()
  useEffect(() => {
    let current = true
    void api.ui.readCliCatalog().then(rows => {
      if (current) setEntries(rows.length ? rows : null)
    }, () => { if (current) setEntries(null) })
    return () => { current = false }
  }, [attempt])
  const byPath = useMemo(() => new Map(entries?.map(entry => [entry.path, entry])), [entries])
  const results = useMemo(() => search(entries ?? [], query), [entries, query])
  const selected = results[index]
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
    if (preview.current) preview.current.scrollTop = 0
  }, [selected])
  useLayoutEffect(() => {
    if (reading) preview.current?.focus({ preventScroll: true })
  }, [reading, selected])
  const change = (value: string) => {
    setIndex(0)
    setLimit(batch)
    setQuery(value)
    setReading(false)
    if (list.current) list.current.scrollTop = 0
  }
  const choose = (position: number) => {
    setIndex(position)
    setReading(true)
  }
  return <section className="cli-ref" aria-label="CLI command reference" data-reading={reading}>
    <div className="cli-ref__search">
      <SemanticIcon name="action.search" size={16} aria-hidden="true" />
      <TextInput ref={input} data-cli-search role="combobox" aria-autocomplete="list" aria-label="Search CLI commands"
        placeholder="Search commands, options or purpose" value={query}
        aria-controls={id} aria-expanded={Boolean(results.length)} aria-activedescendant={selected ? id + '-' + index : undefined}
        onFocus={() => setReading(false)}
        onChange={event => change(event.currentTarget.value)}
        onKeyDown={event => {
          if (isImeCompositionKeyDown(event) || !results.length || event.altKey || event.ctrlKey || event.metaKey) return
          if (event.key === 'Enter') { event.preventDefault(); choose(index) }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const next = Math.max(0, Math.min(results.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))
            if (next >= limit) setLimit(limit + batch)
            setIndex(next)
          }
        }} />
      {query && <button type="button" className="icon-button" aria-label="Clear command search" onClick={() => {
        change(''); input.current?.focus()
      }}><SemanticIcon name="action.close" size={13} aria-hidden="true" /></button>}
      {entries && <span role="status">{results.length} {query.trim() ? results.length === 1 ? 'result' : 'results' : 'modules'}</span>}
    </div>
    {entries === null ? <div className="cli-ref__status" role="alert">Could not read the local command catalog.
      <Button onClick={() => { setEntries(undefined); setAttempt(n => n + 1); input.current?.focus() }}>Retry</Button></div>
      : entries === undefined ? <div className="cli-ref__status" role="status">Reading the command catalog…</div>
      : !selected ? <p className="cli-ref__status">No matching commands. Try a shorter name or an option such as --host.</p>
      : <div className="cli-ref__body">
        <div className="cli-ref__results">
          <div ref={list} className="cli-ref__list" role="listbox" id={id} aria-label="Matching commands">
            {results.slice(0, limit).map((entry, position) =>
              <button key={entry.path} id={id + '-' + position} type="button" role="option" tabIndex={-1}
                aria-selected={position === index} aria-setsize={results.length} aria-posinset={position + 1} onClick={() => choose(position)}>
                <span><code>{words(entry.path)}</code>{entry.kind === 'group' && <small>{entry.children.length}</small>}</span>
                <span>{entry.summary}</span>
              </button>)}
          </div>
          {results.length > limit && <Button onClick={() => setLimit(n => n + batch)}>Show more results</Button>}
          <div className="cli-ref__hint"><kbd>↑</kbd><kbd>↓</kbd> Select <kbd>↵</kbd> View</div>
        </div>
        <article ref={preview} tabIndex={-1} className="cli-ref__preview" aria-label={words(selected.path)}>
          <button type="button" className="cli-ref__back" onClick={() => {
            setReading(false); input.current?.focus()
          }}><SemanticIcon name="navigation.back" size={14} aria-hidden="true" />Results</button>
          <Preview key={selected.path} entry={selected} byPath={byPath} select={path => { change(words(path)); setReading(true) }} />
        </article>
      </div>}
  </section>
}
