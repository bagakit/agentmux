import { AgentMuxError } from './errors.js'

// Private, local-only opt-in. The SDK owns the intent's lifetime and a single
// budget across discovery and submission. Only RPC knows whether it wrote.
export const promptOpening = Symbol('hosted prompt opening')
export type RetryOpening = (error: unknown) => Promise<boolean>
export type PromptOpening = { [promptOpening]?: RetryOpening }

// Owner discovery is shared with unrelated readers. Keep transport evidence
// on the exact local request. A wire refusal or a reused carrier Error cannot
// grant another caller a retry, nor can the leader consume a follower's budget.
const interrupted = new WeakMap<object, () => boolean>()
export function noteInterruptedOwnerRead(request: object, current: () => boolean): void {
  interrupted.set(request, current)
}
export function interruptedOwnerRead(request: object): boolean {
  return interrupted.get(request)?.() === true
}

// Only the local route selector or an unopened lease can prove this for a
// single call. An identical error after channel.send is an unknown outcome.
export function relayOpeningFailure(method: string, retry: RetryOpening | undefined, error: Error | undefined): Error | undefined {
  if (!retry || method !== 'runtime.invoke' || !(error instanceof AgentMuxError) || error.code !== 'CONTROL_UNAVAILABLE') return error
  const failure = new AgentMuxError('The Relay could not connect before sending this prompt.',
    'AGENT_PROMPT_PREPARATION_FAILED', JSON.stringify({ code: error.code, message: error.message }),
    { disposition: 'not_applied', confirmedInputBytes: 0 })
  Object.defineProperty(failure, 'cause', { value: error, configurable: true })
  return failure
}

export function hostedPromptOpening(signal: AbortSignal, current: () => boolean): PromptOpening {
  const pauses = [100, 300, 900]
  let next = 0
  return { [promptOpening]: async error => {
    if (signal.aborted || !current() || !(error instanceof AgentMuxError) ||
        error.code !== 'CONTROL_UNAVAILABLE' && (error.code !== 'CONTROL_CONNECTION_FAILED' || error.detail !== undefined)) return false
    const pause = pauses[next++]
    if (pause === undefined) return false
    await new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
      const timer = setTimeout(done, pause)
      signal.addEventListener('abort', done, { once: true })
    })
    return !signal.aborted && current()
  } }
}
