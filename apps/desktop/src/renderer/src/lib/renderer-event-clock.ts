/** Only the original Window's trusted native event supplies a Renderer event clock. */
export function trustedRendererEventTimestamp(event: Pick<MouseEvent, 'isTrusted' | 'view' | 'timeStamp'>, view: Window): number | null {
  return event.isTrusted && event.view === view ? event.timeStamp : null
}

export type WorkfaceClickTiming = { start: number; eventTimestamp: number | null }

export function workfaceClickTiming(event: MouseEvent): WorkfaceClickTiming {
  return { start: performance.now(), eventTimestamp: trustedRendererEventTimestamp(event, window) }
}
