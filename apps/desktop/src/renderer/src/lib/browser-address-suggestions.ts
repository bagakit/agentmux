import { resolveBrowserInput } from '../../../shared/browser-address'
import type { BrowserInputHistoryEntry, BrowserInputHistorySnapshot } from '../../../shared/browser-input-history'
export type BrowserAddressSuggestion = {
  text: string; source: 'input' | 'history'; kind: 'address' | 'search' | 'input'
  title: string; detail: string; faviconDataUrl?: string | undefined
}

const classify = (text: string) => {
  try { return resolveBrowserInput(text) }
  catch { return { kind: 'input' as const, url: '' } } // Decoration cannot change a malformed explicit address's submission.
}

function historySuggestion(entry: BrowserInputHistoryEntry) {
  const resolved = classify(entry.text)
  const appearance = resolved.kind === 'address' ? entry.appearance : undefined
  const row: BrowserAddressSuggestion = { text: entry.text, source: 'history', kind: resolved.kind,
    title: appearance?.title || entry.text,
    detail: appearance?.url ?? '',
    ...(appearance?.faviconDataUrl ? { faviconDataUrl: appearance.faviconDataUrl } : {}) }
  return { row, url: resolved.url }
}

// A changed title may remove the active match. Keep it only while its original input still exists.
export function retainSelectedAddress(visible: BrowserAddressSuggestion[], history: BrowserInputHistorySnapshot | null, text: string | null) {
  if (text === null || visible.some(row => row.text === text)) return visible
  const selected = history?.entries.find(entry => entry.text === text)
  return selected ? [...visible, historySuggestion(selected).row] : visible
}

// One selector per immutable history snapshot. Editing and painting consume the same ranking.
export function browserAddressSuggestions(history: BrowserInputHistorySnapshot | null) {
  const rows = (history?.entries ?? []).map(historySuggestion)
  let last: { value: string; entries: BrowserAddressSuggestion[] } | undefined
  return (value: string) => {
    if (last?.value !== value) last = { value, entries: rankSuggestions(rows, value) }
    return last.entries
  }
}

function rankSuggestions(rows: ReturnType<typeof historySuggestion>[], value: string): BrowserAddressSuggestion[] {
  const query = value.trim().toLocaleLowerCase()
  const folded = (text: string) => text.toLocaleLowerCase()
  if (!query) return rows.map(({ row }) => row)
  const matches = rows.filter(({ row }) => [row.text, row.title, row.kind === 'address' ? row.detail : ''].some(text => folded(text).includes(query)))
  if (!matches.some(({ row }) => row.text === value)) {
    const { kind, url } = classify(value)
    matches.push({ url, row: { text: value, source: 'input', kind, title: value, detail: kind === 'search' ? 'Search the web' : 'Open address' } })
  }
  const rank = ({ row, url }: (typeof rows)[number]) => {
    if (row.kind === 'address') {
      const host = URL.parse(url)?.hostname.replace(/^www\./u, '') ?? ''
      if (folded(row.title) === query || folded(host) === query) return 0
      if ([row.title, host, row.text].some(text => folded(text).startsWith(query))) return 1
    }
    if (folded(row.text) === query) return 2
    return folded(row.text).startsWith(query) ? 3 : 4
  }
  const prioritized = matches.map(candidate => ({ row: candidate.row, rank: rank(candidate) })).sort((a, b) => a.rank - b.rank)
  // Keep the strongest site match first, with the person's exact input beside it.
  const direct = prioritized.findIndex(({ row }) => row.text === value)
  if (direct > 1) prioritized.splice(1, 0, ...prioritized.splice(direct, 1))
  return prioritized.map(({ row }) => row)
}
