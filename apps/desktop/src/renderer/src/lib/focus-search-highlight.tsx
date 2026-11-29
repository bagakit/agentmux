import type { ReactNode } from 'react'

/** Highlight exact literal query occurrences without regex or HTML injection. */
export function highlightSearchText(text: string, needle: string | undefined, caseSensitive = false): ReactNode {
  if (!needle || !text) return text
  const haystack = caseSensitive ? text : text.toLocaleLowerCase()
  const target = caseSensitive ? needle : needle.toLocaleLowerCase()
  if (!target || haystack.length !== text.length) return text
  const ranges: [number, number][] = []
  for (let at = haystack.indexOf(target); at >= 0; at = haystack.indexOf(target, at + target.length)) {
    ranges.push([at, at + target.length])
  }
  return highlightSearchRanges(text, ranges)
}

export function highlightSearchRanges(text: string, ranges: readonly [number, number][]): ReactNode {
  if (!ranges.length) return text
  const parts: ReactNode[] = []
  let offset = 0
  for (const [start, end] of ranges) {
    if (start > offset) parts.push(text.slice(offset, start))
    parts.push(<mark key={start} className="focus-search-highlight">{text.slice(start, end)}</mark>)
    offset = end
  }
  if (offset < text.length) parts.push(text.slice(offset))
  return parts
}
