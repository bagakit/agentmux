import type { ComponentProps } from 'react'
import type { ActivityView } from '../../src/renderer/src/components/ActivityView'
import type { SessionHistoryReference } from '../../src/shared/contracts'
import { createSpeakerResolver } from '@agentmux/client-ui/conversation-speaker'

type Props = ComponentProps<typeof ActivityView>
/** Fixture parameters for the real common Activity. No component, page, cache or alternate reader. */
export function activityReadingProps({ control, visible = true, readingKey, label, onClose, returnLabel, describeSpeaker,
  ...content }: Pick<Props, 'workspaceRoot' | 'homeDir' | 'openWorkspaceFile' | 'readPastedImage' | 'openHttpLink' | 'onSelectAnnotation' | 'renderMessageActions'> & {
  control: SessionHistoryReference & { kind?: 'agent'; run?: { runId: string } }
  visible?: boolean
  readingKey?: string
  label?: string
  onClose?: (() => void) | undefined
  returnLabel?: string
  describeSpeaker?: Props['describeSpeaker']
}): Props {
  return { ...content, sessionId: control.agentSessionId, executionHostId: control.hostId, capability: 'complete-events',
    conversationReading: { reference: control, identity: readingKey ?? control.run?.runId ?? control.agentSessionId,
      enabled: visible, opened: true, ...(onClose ? { onClose } : {}), ...(returnLabel ? { returnLabel } : {}) },
    describeSpeaker: describeSpeaker ?? createSpeakerResolver({ currentSession: { id: control.agentSessionId, label: label ?? 'Original Agent' } }) }
}

/** Deliver the original sticky header's first layout in tests of visible reading rows. */
export class ReadingRulerResizeObserver {
  private ruler: Element | null = null

  constructor(private readonly callback: ResizeObserverCallback) {}

  observe(element: Element): void {
    if (!element.matches('.activity-ruler')) return
    this.ruler = element
    queueMicrotask(() => {
      if (this.ruler !== element) return
      this.callback([{ target: element, borderBoxSize: [{ inlineSize: 500, blockSize: 64 }] } as ResizeObserverEntry], this)
    })
  }

  unobserve(element: Element): void {
    if (this.ruler === element) this.ruler = null
  }

  disconnect(): void {
    this.ruler = null
  }
}
