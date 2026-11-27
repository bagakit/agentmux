import type { ReactNode } from 'react'

/** Both pin placements share the same heading. Only a reading card adds a preview. */
export function FocusPinCardContent({ mark, title, metadata, children }: {
  mark: ReactNode; title: ReactNode; metadata?: ReactNode; children?: ReactNode
}) {
  return <>
    <span className="focus-agent-pin__heading">
      {mark}<span className="focus-agent-pin__title">{title}</span>{metadata}
    </span>
    {children}
  </>
}
