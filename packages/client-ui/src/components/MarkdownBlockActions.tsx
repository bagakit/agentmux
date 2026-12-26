import { useMemo, useRef, useState } from 'react'
import type { BlockNode, InlineNode } from '../lib/agent-markdown.js'
import { useContentCopyAction } from '../lib/use-content-copy-action.js'
import { useClientUiPlatform, useMarkdownCopyText, type ClientUiPlatform, type MarkdownPngBlock } from '../platform.js'
import { SemanticIcon } from '../theme/icons.js'
import * as DropdownMenu from './DropdownMenu.js'

function tableCellText(nodes: InlineNode[]): string {
  return nodes.map(node => 'children' in node ? tableCellText(node.children) : 'text' in node ? node.text :
    node.kind === 'break' ? '\n' : node.kind === 'image' ? node.alt || node.href : String(node.number)).join('')
}

export type MarkdownTableNode = Extract<BlockNode, { kind: 'table' }>

function tableRows(node: MarkdownTableNode) {
  return [node.header, ...node.rows].map(row => row.map(tableCellText))
}

function spreadsheetCell(value: string) {
  return /["\t\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}

type Block = MarkdownTableNode | Exclude<MarkdownPngBlock, { kind: 'table' }>
const sources = {
  table: { label: '复制 Markdown 源码', icon: 'file.text' },
  code: { label: '复制代码', icon: 'file.code' },
  mermaid: { label: '复制 Mermaid 源码', icon: 'file.diagram' }
} as const
const image = { label: '复制为图片', icon: 'object.image', hint: 'PNG', name: '图片' } as const
const spreadsheet = { label: '复制到电子表格', icon: 'file.spreadsheet', hint: 'TSV', name: '表格' } as const
type Format = 'source' | 'png' | 'tsv'

export function MarkdownBlockActions({ node, visible, onExport }: {
  node: Block
  visible: boolean
  onExport: NonNullable<ClientUiPlatform['previewMarkdownPng']>
}) {
  const platform = useClientUiPlatform()
  const menuButton = useRef<HTMLButtonElement>(null)
  const language = node.kind === 'code' ? node.language : undefined
  // A highlight arriving for this source must not reset its pending receipt.
  const identity = useMemo(() => ({}), [node.kind, node.source, language])
  const copy = useContentCopyAction(identity, useMarkdownCopyText(), visible, 1600)
  const [format, setFormat] = useState<Format>('source')
  const pending = copy.state === 'copying'
  const source = { ...sources[node.kind], hint: '默认', name: '源码' }
  const formats = { source, png: image, tsv: spreadsheet }
  const block = (): MarkdownPngBlock => node.kind === 'table'
    ? { kind: 'table', align: node.align, rows: tableRows(node) }
    : node
  function copyAs(next: Format) {
    if (pending) return
    setFormat(next)
    if (next === 'png') {
      void copy.copy(signal => platform.prepareMarkdownPngCopy!(block(), signal))
    } else if (next === 'tsv' && node.kind === 'table') {
      void copy.copy(async () => tableRows(node).map(row => row.map(spreadsheetCell).join('\t')).join('\n'))
    } else {
      void copy.copy(node.source)
    }
  }

  return <div className="md-block-actions" data-reading-find-exclude>
    <div className="md-block-copy">
      <button type="button" className="content-copy" data-copy-state={copy.state}
        aria-label={source.label} title={source.label}
        aria-disabled={pending || undefined} aria-busy={pending || undefined} onClick={() => copyAs('source')}>
        <SemanticIcon name={copy.state === 'copied' ? 'action.confirm' : copy.state === 'failed' ? 'status.failed' : 'action.copy'} size={14} aria-hidden="true" />
      </button>
      <DropdownMenu.Root key={node.source} modal={false}>
        <DropdownMenu.Trigger asChild>
          <button ref={menuButton} type="button" className="content-copy" aria-label="复制选项与保存图片" title="复制选项与保存图片">
            <SemanticIcon name="control.select-open" size={12} aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="agent-dropdown-menu--action-list" aria-label="复制与保存" align="start" sideOffset={4} collisionPadding={8}>
            {(Object.keys(formats) as Format[]).map(key => {
              if (key === 'png' && !platform.prepareMarkdownPngCopy || key === 'tsv' && node.kind !== 'table') return null
              const item = formats[key]
              return <DropdownMenu.Item key={key} className="agent-dropdown-menu__action" disabled={pending} onSelect={() => copyAs(key)}>
                <SemanticIcon name={item.icon} size={14} aria-hidden="true" />
                {item.label}<span className="md-block-format-hint">{item.hint}</span>
              </DropdownMenu.Item>
            })}
            <DropdownMenu.Separator className="md-block-menu-separator" />
            <DropdownMenu.Item className="agent-dropdown-menu__action" onSelect={() => {
              // The menu item unmounts before the preview can return focus.
              const trigger = menuButton.current
              if (trigger) onExport({ block: block(), trigger })
            }}>
              <SemanticIcon name="action.save-image" size={14} aria-hidden="true" />
              保存图片…<span className="md-block-format-hint">PNG</span>
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
    <div className="md-block-feedback" role="status" aria-live="polite">
      {copy.state === 'failed' ? <button type="button" className="content-copy" onClick={() => copyAs(format)}>
        重试{formats[format].name}
      </button> : pending ? '正在复制' : copy.state === 'copied' ? '已复制' + formats[format].name : null}
    </div>
  </div>
}
