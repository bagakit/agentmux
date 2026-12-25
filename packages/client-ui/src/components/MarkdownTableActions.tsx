import { useState } from 'react'
import type { BlockNode, InlineNode } from '../lib/agent-markdown.js'
import { useContentCopyAction } from '../lib/use-content-copy-action.js'
import { useClientUiPlatform, useMarkdownCopyText, type ClientUiPlatform, type MarkdownPngBlock } from '../platform.js'
import { SemanticIcon } from '../theme/icons.js'
import * as DropdownMenu from './DropdownMenu.js'
import { MarkdownPngButton } from './MarkdownPngButton.js'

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

const formats = {
  markdown: { label: '复制 Markdown 源码', icon: 'file.text', hint: '默认', name: '源码' },
  png: { label: '复制为图片', icon: 'object.image', hint: 'PNG', name: '图片' },
  tsv: { label: '复制到电子表格', icon: 'file.spreadsheet', hint: 'TSV', name: '表格' }
} as const
type Format = keyof typeof formats

export function MarkdownTableActions({ node, visible, onExport }: {
  node: MarkdownTableNode
  visible: boolean
  onExport: NonNullable<ClientUiPlatform['previewMarkdownPng']>
}) {
  const platform = useClientUiPlatform()
  const copy = useContentCopyAction(node.source, useMarkdownCopyText(), visible, 1600)
  const [format, setFormat] = useState<Format>('markdown')
  const pending = copy.state === 'copying'
  const block = (): MarkdownPngBlock => ({ kind: 'table', align: node.align, rows: tableRows(node) })
  function copyAs(next: Format) {
    if (pending) return
    setFormat(next)
    if (next === 'png') {
      void copy.copy(signal => platform.prepareMarkdownPngCopy!(block(), signal))
    } else if (next === 'tsv') {
      void copy.copy(async () => tableRows(node).map(row => row.map(spreadsheetCell).join('\t')).join('\n'))
    } else {
      void copy.copy(node.source)
    }
  }

  return <div className="md-table-actions" data-reading-find-exclude>
    <div className="md-table-copy">
      <button type="button" className="content-copy" data-copy-state={copy.state}
        aria-label={formats.markdown.label} title={formats.markdown.label}
        aria-disabled={pending || undefined} aria-busy={pending || undefined} onClick={() => copyAs('markdown')}>
        <SemanticIcon name={copy.state === 'copied' ? 'action.confirm' : copy.state === 'failed' ? 'status.failed' : 'action.copy'} size={14} aria-hidden="true" />
      </button>
      <DropdownMenu.Root key={node.source} modal={false}>
        <DropdownMenu.Trigger asChild>
          <button type="button" className="content-copy md-table-formats" aria-label="更多复制格式" title="更多复制格式">
            <SemanticIcon name="control.select-open" size={12} aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="agent-dropdown-menu--action-list" aria-label="复制表格" align="start" sideOffset={4} collisionPadding={8}>
            {(Object.keys(formats) as Format[]).map(key => {
              if (key === 'png' && !platform.prepareMarkdownPngCopy) return null
              const item = formats[key]
              return <DropdownMenu.Item key={key} className="agent-dropdown-menu__action" disabled={pending} onSelect={() => copyAs(key)}>
                <SemanticIcon name={item.icon} size={14} aria-hidden="true" />
                {item.label}<span className="md-table-format-hint">{item.hint}</span>
              </DropdownMenu.Item>
            })}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
    <MarkdownPngButton kind="table" onExport={onExport} block={block} />
    <div className="md-table-feedback" role="status" aria-live="polite">
      {copy.state === 'failed' ? <button type="button" className="content-copy" onClick={() => copyAs(format)}>
        重试{formats[format].name}
      </button> : pending ? '正在复制' : copy.state === 'copied' ? '已复制' + formats[format].name : null}
    </div>
  </div>
}
