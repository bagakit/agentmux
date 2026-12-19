import type { QuerySummary, StoredInput } from '../lib/focus-query-rounds'

export function CitedText({ text, summary, available, show }: {
  text: string; summary: QuerySummary; available(origin: StoredInput): boolean; show?(origin: StoredInput): void
}) {
  let valid = 0, missing = false
  const parts = text.split(/(\[\d+\])/u).map((part, i) => {
    if (!(i % 2)) return part
    const source = summary.inputs[Number(part.slice(1, -1)) - 1]
    if (!source || !available(source)) {
      missing = true
      return <span key={i} className="citation-missing">{part} <small>Source unavailable</small></span>
    }
    valid++
    if (!show) return part
    return <button key={i} type="button" className="reply-link" title={source.agent.name} aria-label={'View source ' + part} onClick={() => show(source)}>{part}</button>
  })
  return <><p>{parts}</p>{!valid || missing ? <small role="status">Some citations are missing or unavailable. Check the original replies.</small> : null}</>
}
