import { resolveBrowserInput } from '../../../shared/browser-address'
import type { BrowserInputHistoryEntry, BrowserInputHistorySnapshot } from '../../../shared/browser-input-history'
export type BrowserAddressSuggestion = {
  text: string; source: 'input' | 'history'; kind: 'address' | 'search' | 'input'
  title: string; detail: string; faviconDataUrl?: string | undefined
}

const limit = 8
const classify = (text: string) => {
  try { return resolveBrowserInput(text) }
  catch { return { kind: 'input' as const, url: '' } } // Decoration cannot change a malformed explicit address's submission.
}

function historySuggestion(entry: BrowserInputHistoryEntry) {
  const resolved = classify(entry.text)
  const appearance = resolved.kind === 'address' ? entry.appearance : undefined
  const row: BrowserAddressSuggestion = { text: entry.text, source: 'history', kind: resolved.kind,
    title: appearance?.title || entry.text,
    detail: appearance?.url ?? (resolved.kind === 'search' ? 'Recent search' : resolved.kind === 'address' ? 'Recent address' : 'Recent input'),
    ...(appearance?.faviconDataUrl ? { faviconDataUrl: appearance.faviconDataUrl } : {}) }
  return { row, url: resolved.url }
}

// A late title can move the original choice beyond the visible rows. Only restore
// an entry that still exists in this scope, without re-ranking history on each arrow.
export function retainSelectedAddress(visible: BrowserAddressSuggestion[], history: BrowserInputHistorySnapshot | null, text: string | null) {
  if (text === null || visible.some(row => row.text === text)) return visible
  const selected = history?.entries.find(entry => entry.text === text)
  return selected ? [...visible.slice(0, limit - 1), historySuggestion(selected).row] : visible
}

export function browserAddressSuggestions(history: BrowserInputHistorySnapshot | null, value: string, filtering: boolean): BrowserAddressSuggestion[] {
  const query = value.trim().toLocaleLowerCase()
  const folded = (text: string) => text.toLocaleLowerCase()
  const rows = (history?.entries ?? []).map(historySuggestion)
  if (!filtering || !query) return rows.slice(0, limit).map(({ row }) => row)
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
  return prioritized.slice(0, limit).map(({ row }) => row)
}
