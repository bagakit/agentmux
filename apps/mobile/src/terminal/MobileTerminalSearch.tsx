import { useLayoutEffect, useRef, useState } from 'react'
import { SearchInput } from '@agentmux/client-ui/input'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { SearchAddon, type ISearchResultChangeEvent } from '@xterm/addon-search'
import type { IBufferRange, Terminal } from '@xterm/xterm'

const highlightLimit = 1000
// Let the addon own the highlight elements. Native cell backgrounds can
// outlive a removed decoration on a still screen after live output.
const decorations = {
  matchOverviewRuler: '#826a3a', activeMatchBorder: '#ecc16a', activeMatchColorOverviewRuler: '#ecc16a'
}

function count({ resultCount, resultIndex }: ISearchResultChangeEvent) {
  if (!resultCount) return '未找到'
  const total = resultCount >= highlightLimit ? `${highlightLimit}+` : resultCount
  return resultIndex < 0 ? `${total} 处` : `${resultIndex + 1}/${total}`
}

// The addon reveals the match in the original PTY grid. The phone may only
// show a slice of that grid, including after a local pinch or horizontal pan.
function revealSelection(canvas: Terminal) {
  const selection = canvas.getSelectionPosition()
  const viewport = canvas.element?.parentElement
  const screen = canvas.element?.querySelector('.xterm-screen')?.getBoundingClientRect()
  if (!selection || !viewport || !screen?.width || !screen.height) return
  const bounds = viewport.getBoundingClientRect()
  const { start, end } = selection
  const width = screen.width / canvas.cols, height = screen.height / canvas.rows
  const x = screen.left - bounds.left + start.x * width
  const y = screen.top - bounds.top + (start.y - canvas.buffer.active.viewportY) * height
  const span = (end.y === start.y ? end.x - start.x : canvas.cols - start.x) * width
  if (x < 0 || x + span > viewport.clientWidth) viewport.scrollLeft = Math.max(0, viewport.scrollLeft + x - Math.max(0, (viewport.clientWidth - span) / 2))
  if (y < 0 || y + height > viewport.clientHeight) viewport.scrollTop = Math.max(0, viewport.scrollTop + y - (viewport.clientHeight - height) / 2)
}

/** Search only the loaded xterm buffer. No Hosted reader or control lease is needed. */
export function MobileTerminalSearch({ canvas, visible, open, close }: {
  canvas: Terminal; visible: boolean; open: boolean; close(): void
}) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState('')
  const [search, setSearch] = useState<SearchAddon | null>(null)
  const match = useRef<IBufferRange | undefined>(undefined)
  useLayoutEffect(() => {
    setSearch(null)
    setResult('')
  }, [canvas, open])
  useLayoutEffect(() => () => search?.dispose(), [search])
  useLayoutEffect(() => {
    if (!search) return
    const sync = () => search.setAutoRefresh(visible && !document.hidden)
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => document.removeEventListener('visibilitychange', sync)
  }, [visible, search])
  if (!open) return null
  function edit(value: string) {
    const previous = match.current
    if (previous) {
      const current = canvas.getSelectionPosition()
      if (current && current.start.x === previous.start.x && current.start.y === previous.start.y &&
        current.end.x === previous.end.x && current.end.y === previous.end.y) canvas.clearSelection()
      match.current = undefined
    }
    setSearch(null)
    setResult('')
    setQuery(value)
  }
  function find(previous: boolean) {
    if (!query || !visible || document.hidden) return
    let addon = search
    try {
      if (!addon) {
        addon = new SearchAddon({ highlightLimit })
        canvas.loadAddon(addon)
        addon.onDidChangeResults(matches => setResult(count(matches)))
      }
      const found = previous ? addon.findPrevious(query, { decorations }) : addon.findNext(query, { decorations })
      match.current = found ? canvas.getSelectionPosition() : undefined
      if (found) revealSelection(canvas)
      setSearch(addon)
    } catch {
      if (!search) addon?.dispose()
      setSearch(null)
      setResult('查找失败')
    }
  }
  return <div className="mobile-terminal-search" role="search" aria-label="在终端中查找">
    <SearchInput autoFocus aria-label="查找已加载的终端输出" placeholder="查找终端输出" clearLabel="清空查找"
      autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="search"
      value={query} onValueChange={edit}
      onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); find(event.shiftKey) }
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
      }} />
    <output aria-live="polite">{result}</output>
    <button type="button" aria-label="上一个匹配" disabled={!query} onClick={() => find(true)}><SemanticIcon name="navigation.up" size={18} /></button>
    <button type="button" aria-label="下一个匹配" disabled={!query} onClick={() => find(false)}><SemanticIcon name="navigation.down" size={18} /></button>
    <button type="button" aria-label="关闭终端查找" onClick={close}>完成</button>
  </div>
}
