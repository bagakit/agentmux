import { Component, type ReactNode } from 'react'
import type { ConversationBodyWork } from '../lib/conversation-body-work.js'

type Props = { work: ConversationBodyWork; preserve: boolean; bodyCommitted?(captured: boolean): void; children: ReactNode }

/** Read the actual position after concurrent rendering, immediately before DOM mutation. */
export class ConversationReadingCommit extends Component<Props, object, boolean> {
  getSnapshotBeforeUpdate(): boolean {
    if (!this.props.preserve) return false
    return this.props.work.capture(true)
  }
  componentDidUpdate(_previous: Props, _state: object, captured: boolean): void {
    if (this.props.bodyCommitted) this.props.bodyCommitted(captured)
    else if (captured) this.props.work.restore()
  }
  render(): ReactNode { return this.props.children }
}
