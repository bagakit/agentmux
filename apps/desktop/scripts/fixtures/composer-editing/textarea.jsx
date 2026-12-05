export const label = 'Textarea · React controlled'
export function Peer({ value, onChange }) {
  return <textarea aria-label="Baseline" rows={4} value={value} onChange={event => onChange(event.target.value)} />
}
