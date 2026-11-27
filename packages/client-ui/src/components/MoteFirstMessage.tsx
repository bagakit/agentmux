import { agentPromptSubmissionOutcome, type MoteMainSetupResult } from '@agentmux/core/mote-dialogue'
import { ConversationMessage } from './ConversationMessage.js'
import { HUMAN_SPEAKER_ID } from '../lib/conversation-speaker.js'
import '../styles/mote-first-message.css'

/** What the original start receipt says about this first message, from the owner's own records only. */
/** `held` is a draft kept on this device until the main conversation is read; nothing has been sent yet. */
export type MoteFirstMessageStage = 'held' | 'sending' | 'delivered' | 'unconfirmed'

/** Use the original setup receipt and pending submission to describe this first message. */
export function moteFirstMessageStage(
  result: Partial<Pick<MoteMainSetupResult, 'record' | 'deferredInput'>> | null,
  busy: boolean,
  operationId: string
): MoteFirstMessageStage {
  const query = result?.record?.moteMain?.deferredInput
  if (!result) return busy ? 'sending' : 'unconfirmed'
  if (query?.operationId !== operationId) return 'unconfirmed'
  const outcome = agentPromptSubmissionOutcome(result.deferredInput?.record ?? null)
  return outcome === 'admitted' || outcome === 'terminal-confirmed' ? 'delivered' : 'unconfirmed'
}

/**
 * The first message of a Main that is still being created, drawn where the conversation will draw it:
 * the person's own message in the conversation's message row, with one line under it about the Main.
 * It is only a presentation of the frozen first message; the original start owns creation and delivery.
 */
export function MoteFirstMessage({ messageId, prompt, name, stage, action, statusText, showPrompt = true }: {
  messageId: string; prompt: string; name: string | undefined; stage: MoteFirstMessageStage
  statusText?: string | undefined
  /** Before the existing draft owner transfers custody, its Composer still shows this exact text once. */
  showPrompt?: boolean | undefined
  /** The one in-band way forward for an unconfirmed stage, such as checking the same request. */
  action?: { label: string; onClick(): void; disabled?: boolean } | undefined
}) {
  const label = (typeof name === 'string' ? name.trim() : '') || 'Mote'
  // A held message is not in any conversation yet: it reads as a quiet note waiting to go, not as a sent message.
  if (stage === 'held') return <section className="mote-first-message" data-stage={stage} aria-label="待发送的消息">
    <p className="mote-first-message__held-text">{prompt}</p>
    <p className="mote-first-message__status" role="status" aria-live="polite">
      <span className="mote-first-message__mark" aria-hidden="true" /><span>接上主对话后发出</span>
      {action ? <button type="button" className="mote-first-message__inline-action" disabled={action.disabled} onClick={action.onClick}>{action.label}</button> : null}
    </p>
  </section>
  return <section className="mote-first-message" data-stage={stage} aria-label="首条消息">
    {showPrompt ? <ConversationMessage messageId={messageId} content={prompt} speaker={{ role: 'human', id: HUMAN_SPEAKER_ID }} showInputSource={false} /> : null}
    <p className="mote-first-message__status" role="status" aria-live="polite">
      <span className="mote-first-message__mark" aria-hidden="true" />
      <span>{statusText ?? (stage === 'unconfirmed' ? '送达尚未确认，不会重复发送' : stage === 'delivered' ? `${label} 已收到，正在接上主对话…` : `${label} 正在准备…`)}</span>
      {stage !== 'delivered' && action ? <button type="button" disabled={action.disabled} onClick={action.onClick}>{action.label}</button> : null}
    </p>
  </section>
}
