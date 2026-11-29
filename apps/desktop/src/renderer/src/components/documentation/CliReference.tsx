import type { AgentMuxCliHelpEntry as Entry } from '@agentmux/core/cli-help'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { TextInput } from '@agentmux/client-ui/input'
import { ContentCopyButton } from '@agentmux/client-ui/components/ContentCopyButton'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../lib/api'
import { isImeCompositionKeyDown, useImeEnterGestureOwnership } from '../../lib/ime-composition-keyboard-event'
import { commandWords, indexCliReference } from './cli-reference-search'
import './cli-reference.css'

const batch = 40

function useNarrowReference() {
  const container = useRef<HTMLElement>(null)
  const [narrow, setNarrow] = useState(false)
  useLayoutEffect(() => {
    const host = container.current!
    const measure = () => {
      const width = host.getBoundingClientRect().width
      setNarrow(width > 0 && width <= 620)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    return () => observer.disconnect()
  }, [])
  return { container, narrow }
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
  const name = commandWords(entry.path)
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
    {!full && !group && <section className="cli-ref__syntax">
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
  // Drilling into a child changes only the preview. The list keeps its query, cursor, page and scroll.
  const [readingPath, setReadingPath] = useState<string>()
  const { container, narrow } = useNarrowReference()
  const ime = useImeEnterGestureOwnership()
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
  const { byPath, search } = useMemo(() => indexCliReference(entries ?? []), [entries])
  const results = useMemo(() => search(query), [search, query])
  const selected = results[index]
  const showList = !narrow || !readingPath
  const detail = readingPath ? byPath.get(readingPath) : narrow ? undefined : selected
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [selected])
  useLayoutEffect(() => {
    if (preview.current) preview.current.scrollTop = 0
  }, [detail])
  useLayoutEffect(() => {
    const node = preview.current
    if (readingPath && node && !node.contains(node.ownerDocument.activeElement)) node.focus({ preventScroll: true })
  }, [readingPath])
  const change = (value: string) => {
    setIndex(0)
    setLimit(batch)
    setQuery(value)
    setReadingPath(undefined)
    if (list.current) list.current.scrollTop = 0
  }
  const choose = (position: number) => {
    setIndex(position)
    setReadingPath(results[position]!.path)
  }
  return <section ref={container} className="cli-ref" aria-label="CLI command reference" data-narrow={narrow}>
    <div className="cli-ref__search">
      <SemanticIcon name="action.search" size={16} aria-hidden="true" />
      <TextInput ref={input} data-cli-search role="combobox" aria-autocomplete="list" aria-label="Search CLI commands"
        placeholder="Search commands, options or purpose" value={query}
        aria-controls={selected ? id : undefined} aria-expanded={showList && Boolean(selected)}
        aria-activedescendant={showList && selected ? id + '-' + index : undefined}
        onFocus={() => setReadingPath(undefined)}
        onChange={event => change(event.currentTarget.value)}
        onCompositionStart={() => ime.setComposing(true)} onCompositionEnd={() => ime.setComposing(false)}
        onKeyUp={ime.onKeyUp} onBlur={ime.reset}
        onKeyDown={event => {
          if (ime.ownsKeyDown(event) || ime.isComposing() || isImeCompositionKeyDown(event)) return
          if (!selected || event.altKey || event.ctrlKey || event.metaKey) return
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
        <div className="cli-ref__results" hidden={!showList}>
          <div ref={list} className="cli-ref__list" role="listbox" id={id} aria-label="Matching commands">
            {results.slice(0, limit).map((entry, position) =>
              <button key={entry.path} id={id + '-' + position} type="button" role="option" tabIndex={-1}
                aria-selected={position === index} aria-setsize={results.length} aria-posinset={position + 1} onClick={() => choose(position)}>
                <span><code>{commandWords(entry.path)}</code>{entry.kind === 'group' && <small>{entry.children.length}</small>}</span>
                <span>{entry.summary}</span>
              </button>)}
          </div>
          {results.length > limit && <Button onClick={() => setLimit(n => n + batch)}>Show more results</Button>}
          <div className="cli-ref__hint"><kbd>↑</kbd><kbd>↓</kbd> Select <kbd>↵</kbd> View</div>
        </div>
        {detail && <article ref={preview} tabIndex={-1} className="cli-ref__preview" aria-label={commandWords(detail.path)}
          onFocus={() => setReadingPath(detail.path)}>
          {narrow && <button type="button" className="cli-ref__back" onClick={() => {
            setReadingPath(undefined); input.current?.focus()
          }}><SemanticIcon name="navigation.back" size={14} aria-hidden="true" />Results</button>}
          <Preview key={detail.path} entry={detail} byPath={byPath} select={setReadingPath} />
        </article>}
      </div>}
  </section>
}
