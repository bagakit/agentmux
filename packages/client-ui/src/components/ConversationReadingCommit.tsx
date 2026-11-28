import { Component, type ReactNode } from 'react'
import type { ConversationBodyWork } from '../lib/conversation-body-work.js'

type Props = {
  work: ConversationBodyWork
  preserve: boolean
  /** Frame-level facts that can displace the reader. Body mounts own their explicit commit. */
  layout?: readonly unknown[]
  bodyCommitted?(captured: boolean): void
  children: ReactNode
}

/** Read the actual position after concurrent rendering, immediately before DOM mutation. */
export class ConversationReadingCommit extends Component<Props, object, boolean> {
  getSnapshotBeforeUpdate(previous: Props): boolean {
    if (!this.props.preserve) return false
    const { layout } = this.props, before = previous.layout
    if (layout && before?.length === layout.length &&
      layout.every((value, index) => Object.is(value, before[index]))) return false
    return this.props.work.capture(true)
  }
  componentDidUpdate(_previous: Props, _state: object, captured: boolean): void {
    if (this.props.bodyCommitted) this.props.bodyCommitted(captured)
    else if (captured) this.props.work.restore()
  }
  render(): ReactNode { return this.props.children }
}
