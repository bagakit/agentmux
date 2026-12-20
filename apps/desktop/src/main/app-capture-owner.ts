import type { AppCapturePort, AppCaptureMethod, AppCaptureParamsMap, AppCaptureResultMap, AppCaptureContext } from '@agentmux/core/control'
import type { AppCaptureSource } from './app-capture.js'
import type { AppRecordingOwner } from './app-recording.js'

/** Page actions and capture share one Desktop presentation owner. */
export function createAppCapturePort(source: Pick<AppCaptureSource, 'capture'> & Partial<Pick<AppCaptureSource, 'scroll'>>, recordings: AppRecordingOwner): AppCapturePort {
  return { ...(source.scroll ? { scroll: source.scroll.bind(source) } : {}),
    async call<M extends AppCaptureMethod>(method: M, input: AppCaptureParamsMap[M], context: AppCaptureContext): Promise<AppCaptureResultMap[M]> {
      context.signal?.throwIfAborted(); await context.assertCurrent?.()
      if (method === 'app.capture') return await source.capture((input as AppCaptureParamsMap['app.capture']).target, context) as AppCaptureResultMap[M]
      return await recordings.call(method as Exclude<AppCaptureMethod, 'app.capture'>,
        input as AppCaptureParamsMap[Exclude<AppCaptureMethod, 'app.capture'>], context) as AppCaptureResultMap[M]
    } }
}
