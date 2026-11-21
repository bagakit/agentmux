import '../styles/preview-common.css'
import { useEffect, useMemo, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { DATA_PREVIEW_MAX_COLUMNS } from '../engines/file-data-preview'
import type { StructuredDataKind } from '../engines/data-parse'
import { requestStructuredPreview } from '../engines/data-structured-request'
import type { DataNode, DataRecord, StructuredPreview } from '../engines/data-model'
import { FilePreviewState } from './FilePreviewState'
import '../styles/file-data-preview.css'
import './StructuredDataPreview.css'

const ThemeNavigationBackIcon = semanticIconComponent('navigation.back')
const ThemeNavigationDisclosureIcon = semanticIconComponent('navigation.disclosure')


const PAGE_SIZE = 50
const ENTRY_BATCH = 100

type ReadyPreview = Extract<StructuredPreview, { status: 'ready' }>
type BranchAddress = { line: number; path: readonly string[] }
type BranchPosition = { open?: boolean; limit?: number }
type Branches = ReadonlyMap<string, { address: BranchAddress; position: BranchPosition }>
type TreeReading = {
  address: BranchAddress
  branches: Branches
  update(address: BranchAddress, change: BranchPosition): void
}

function branchKey(address: BranchAddress): string {
  return JSON.stringify([address.line, ...address.path])
}

function keyedChildren(children: DataNode[]) {
  const occurrences = new Map<string, number>()
  return children.map(node => {
    const label = JSON.stringify([node.label ?? null, node.type])
    const occurrence = occurrences.get(label) ?? 0
    occurrences.set(label, occurrence + 1)
    return { node, key: label + ':' + occurrence }
  })
}

function retainBranches(branches: Branches, parsed: ReadyPreview): Branches {
  if (!branches.size) return branches
  const records = new Map(parsed.records.map(record => [record.line, record]))
  function branchStillPossible({ line, path }: BranchAddress): boolean {
    const record = records.get(line)
    // Unreadable or bounded-away data has no absence receipt.
    if (!record) return parsed.truncated
    let node = record.node
    if (!node) return record.diagnostics.length > 0
    if (node.type !== path[0]) return node.omitted === true
    for (const step of path.slice(1)) {
      const child: DataNode | undefined = node.children && keyedChildren(node.children).find(item => item.key === step)?.node
      if (!child) return node.omitted === true
      node = child
    }
    return Boolean(node.children) || node.omitted === true
  }
  const retained = new Map([...branches].filter(([, value]) => branchStillPossible(value.address)))
  return retained.size === branches.size ? branches : retained
}

export function DataTree({ node, depth = 0, reading }: { node: DataNode; depth?: number; reading?: TreeReading }) {
  const [local, setLocal] = useState<BranchPosition>({})
  const position = reading ? reading.branches.get(branchKey(reading.address))?.position : local
  const { open = depth === 0, limit = ENTRY_BATCH } = position ?? {}
  const update = (change: BranchPosition) => {
    if (reading) reading.update(reading.address, change)
    else setLocal(previous => ({ ...previous, ...change }))
  }
  const label = node.label !== undefined ? <span className="json-key">{node.label}<span className="json-punctuation">: </span></span> : null
  if (!node.children) return <div className="json-entry json-entry--value">{label}<span className={`json-value json-value--${node.type}`}>{node.text}</span></div>
  return <details className="json-entry" open={open} onToggle={event => {
    if (event.currentTarget.open !== open) update({ open: event.currentTarget.open })
  }}>
    <summary onClick={reading ? event => { event.preventDefault(); update({ open: !open }) } : undefined}>
      {label}<span className="json-punctuation">{node.type}</span><span className="json-count">{node.children.length}{node.omitted ? '+' : ''} entries</span>
    </summary>
    {open ? <div className="json-children">
      {depth >= 40 ? <p className="file-data-preview__notice">Use Source to read deeper nesting.</p> : keyedChildren(node.children.slice(0, limit)).map(({ node: child, key }, index) =>
        <DataTree key={reading ? key : index} node={child} depth={depth + 1} {...(reading ? { reading: {
          ...reading, address: { line: reading.address.line, path: [...reading.address.path, key] }
        } } : {})} />)}
      {depth < 40 && node.children.length > limit ? <button className="small-button" onClick={() => update({ limit: limit + ENTRY_BATCH })}>Show more entries</button> : null}
      {node.omitted ? <p className="file-data-preview__notice">Some entries exceed the preview budget. The complete source remains editable.</p> : null}
    </div> : null}
  </details>
}

function textValue(node?: DataNode): string {
  if (!node) return '—'
  if (node.children) return `${node.type} · ${node.children.length}${node.omitted ? '+' : ''} entries`
  return node.text ?? ''
}

function RecordsTable({ records, allRecords }: { records: DataRecord[]; allRecords: DataRecord[] }) {
  const columns = useMemo(() => [...new Set(allRecords.flatMap(record => record.node?.type === 'object'
    ? record.node.children?.map(child => child.label ?? '') ?? [] : []))], [allRecords])
  const fields = columns.slice(0, DATA_PREVIEW_MAX_COLUMNS)
  const hasValues = allRecords.some(record => record.node && record.node.type !== 'object')
  return <>
    {columns.length > fields.length ? <p className="file-data-preview__notice">Only the first {DATA_PREVIEW_MAX_COLUMNS} fields are shown. Use Tree or Source for all fields.</p> : null}
    <table><thead><tr><th scope="col" className="file-data-preview__row-number">Line</th>
      {fields.map(field => <th scope="col" key={field}>{field}</th>)}{hasValues ? <th scope="col">Value</th> : null}<th scope="col">Status</th>
    </tr></thead><tbody>{records.map(record => <tr key={record.line}>
      <th scope="row" className="file-data-preview__row-number">{record.line}</th>
      {fields.map(field => <td key={field}><span className="file-data-preview__cell">{textValue(record.node?.children?.find(child => child.label === field))}</span></td>)}
      {hasValues ? <td><span className="file-data-preview__cell">{record.node?.type !== 'object' ? textValue(record.node) : '—'}</span></td> : null}
      <td><span className="file-data-preview__cell">{record.diagnostics.map(item => `Column ${item.column}: ${item.message}`).join(' ') || 'Valid'}</span></td>
    </tr>)}</tbody></table>
  </>
}

type StructuredReaderProps = { content: string; kind: StructuredDataKind; visible?: boolean; ownerKey?: string }

export function StructuredDataPreview({ content, kind, visible = true, ownerKey = '' }: StructuredReaderProps) {
  return <StructuredReader key={JSON.stringify([kind, ownerKey])} content={content} kind={kind} visible={visible} />
}

function pageCount(parsed: ReadyPreview): number {
  return Math.max(1, Math.ceil(parsed.records.length / PAGE_SIZE))
}

function StructuredReader({ content, kind, visible }: Omit<StructuredReaderProps, 'ownerKey'> & { visible: boolean }) {
  const [mode, setMode] = useState<'tree' | 'table'>('tree')
  const [page, setPage] = useState(0)
  const [document, setDocument] = useState(0)
  const [branches, setBranches] = useState<Branches>(() => new Map())
  const updateBranch = (address: BranchAddress, change: BranchPosition) => setBranches(previous => {
    const key = branchKey(address)
    const position = { ...previous.get(key)?.position, ...change }
    return new Map(previous).set(key, { address, position })
  })
  const request = useMemo(() => ({ content, kind, visible }), [content, kind, visible])
  const [result, setResult] = useState<{ request: typeof request; parsed: StructuredPreview } | null>(null)
  useEffect(() => {
    if (!visible) return
    let cancelled = false
    const lifetime = new AbortController()
    // Admit work after paint; cleanup cancels queued work and prevents late imports/results publishing.
    const timer = setTimeout(() => { void requestStructuredPreview(kind, content, lifetime.signal).then(parsed => {
      if (cancelled) return
      if (parsed.status === 'ready') {
        setPage(previous => Math.min(previous, pageCount(parsed) - 1))
        setDocument(previous => Math.min(previous, Math.max(0, parsed.records.length - 1)))
        setBranches(previous => retainBranches(previous, parsed))
      }
      setResult({ request, parsed })
    }, () => {
      if (!cancelled) setResult({ request, parsed: { status: 'invalid', message: 'Unable to read this preview. The complete source remains editable.' } })
    }) }, 0)
    return () => { cancelled = true; lifetime.abort(); clearTimeout(timer) }
  }, [request, visible, kind, content])
  if (!visible) return null
  if (result?.request !== request) return <FilePreviewState title="Reading structured data" detail="The source remains editable." />
  if (result.parsed.status !== 'ready') return <FilePreviewState error={result.parsed.status === 'invalid'} title={result.parsed.status === 'too-large' ? 'Structured preview limit' : 'Data needs attention'} detail={result.parsed.message} />

  const { parsed } = result
  const pages = pageCount(parsed)
  const records = parsed.records.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
  const selected = parsed.records[document]
  const jsonl = kind === 'jsonl'
  return <section className="file-data-preview" aria-label={`${kind.toUpperCase()} preview`}>
    <div className="file-data-preview__bar"><span>{kind.toUpperCase()} · Read-only preview</span>
      {jsonl ? <div role="group" aria-label="Record view"><button className="small-button" aria-pressed={mode === 'tree'} onClick={() => setMode('tree')}>Tree</button><button className="small-button" aria-pressed={mode === 'table'} onClick={() => setMode('table')}>Table</button></div>
        : kind === 'yaml' && parsed.records.length > 1 ? <label>Document <select aria-label="YAML document" value={document} onChange={event => setDocument(Number(event.target.value))}>{parsed.records.map((item, index) => <option key={index} value={index}>{index + 1} · line {item.line}{item.diagnostics.length ? ' · needs attention' : ''}</option>)}</select></label> : null}
    </div>
    {parsed.diagnostics.length ? <div className="structured-preview__diagnostic" role="status">{parsed.diagnostics.length} {parsed.diagnostics.length === 1 ? 'issue' : 'issues'} · Source is unchanged.</div> : null}
    <div className={mode === 'table' && jsonl ? 'file-data-preview__scroll' : 'json-content'} tabIndex={0} aria-label="Structured content">
      {jsonl && mode === 'table' ? <RecordsTable records={records} allRecords={parsed.records} /> : (jsonl ? records : selected ? [selected] : []).map(record => <div className="structured-preview__record" key={record.line}>
        {jsonl ? <div className="structured-preview__line">Line {record.line}</div> : null}
        {record.diagnostics.map((item, index) => <p key={index} className="structured-preview__diagnostic">Line {item.line}, column {item.column}: {item.message}</p>)}
        {record.node ? <DataTree node={record.node} reading={{ address: { line: record.line, path: [record.node.type] }, branches, update: updateBranch }} /> : null}
      </div>)}
      {!parsed.records.length ? <p className="file-data-preview__notice">No records in this document.</p> : null}
    </div>
    <footer className="file-data-preview__bar"><span>{parsed.records.length.toLocaleString()} {jsonl ? 'records' : 'documents'}{parsed.truncated ? ' · preview limit reached; use Source for the rest' : ''}</span>
      {jsonl ? <div className="file-preview__controls" role="group" aria-label="Record pages"><button className="icon-button" aria-label="Previous record page" disabled={page === 0} onClick={() => setPage(page - 1)}><ThemeNavigationBackIcon size={13} /></button><output>{page + 1} / {pages}</output><button className="icon-button" aria-label="Next record page" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}><ThemeNavigationDisclosureIcon size={13} /></button></div> : null}
    </footer>
  </section>
}
