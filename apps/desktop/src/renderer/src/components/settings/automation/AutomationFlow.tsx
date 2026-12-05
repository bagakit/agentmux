import '../settings-automation.css'

/** A rule or draft, never a progress indicator for live work. */
export function AutomationFlow({ label, steps }: { label: string; steps: readonly [string, string][] }) {
  return <ol className="automation-flow" aria-label={label}>
    {steps.map(([title, detail]) => <li key={title}><strong>{title}</strong><span>{detail}</span></li>)}
  </ol>
}
