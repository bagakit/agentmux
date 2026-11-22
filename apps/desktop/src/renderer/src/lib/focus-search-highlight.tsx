import type { ReactNode } from 'react'

/** Highlight exact literal query occurrences without regex or HTML injection. */
export function highlightSearchText(text: string, query: string | undefined, caseSensitive = false): ReactNode {
  const needle = query?.trim()
  if (!needle || !text) return text
  const haystack = caseSensitive ? text : text.toLocaleLowerCase()
  const target = caseSensitive ? needle : needle.toLocaleLowerCase()
  if (!target || haystack.length !== text.length) return text
  const parts: ReactNode[] = []
  let offset = 0
  while (offset < text.length) {
    const found = haystack.indexOf(target, offset)
    if (found < 0) {
      parts.push(text.slice(offset))
      break
    }
    if (found > offset) parts.push(text.slice(offset, found))
    parts.push(<mark key={found} className="focus-search-highlight">{text.slice(found, found + target.length)}</mark>)
    offset = found + target.length
  }
  return parts.length > 1 || (parts.length === 1 && typeof parts[0] !== 'string') ? parts : text
}
