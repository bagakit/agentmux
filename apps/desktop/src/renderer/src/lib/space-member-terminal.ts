import type { RuntimeEvent, SessionControl, TerminalAttachResult } from '../../../shared/contracts'
import type { SpaceMemberTarget } from '@agentmux/core/space-member'
import type { SpaceMountMemberSurface } from '../../../shared/space-mount'
import { createRunServiceProjection } from './run-service-projection'
import type { TerminalSessionSource } from './terminal-session-source'

/** Adapts one fixed Main member handle to the existing Terminal reader; no global lookup. */
export function spaceMemberTerminalSource(surface: SpaceMountMemberSurface, target: SpaceMemberTarget | import('../../../shared/project-terminal').ProjectTerminalMember['target'],
  subscribe: (listener: (event: RuntimeEvent) => void) => () => void,
  initial?: { attachment: TerminalAttachResult | undefined; reading: TerminalSessionSource['initialReading'] }): TerminalSessionSource {
  const expectedRun = 'runId' in target ? target.runId : target.expectedRun.runId
  const assertControl = (control: SessionControl | undefined) => {
    if (!control || control.hostId !== surface.initial.hostId || control.run.runId !== expectedRun ||
        ('runId' in target ? control.kind !== 'terminal' || control.runId !== target.runId
          : control.kind !== 'agent' || control.agentSessionId !== target.agentSessionId))
      throw new Error('This view targets another original Session or Run. The original member reader is kept.')
  }
  return {
    get initialReading() { return initial?.reading },
    services: createRunServiceProjection(),
    refresh: async control => { assertControl(control); return await surface.call('read', {}) },
    sessions: {
      attach: async (control, afterByte, reading) => {
        assertControl(control)
        const attachment = initial?.attachment
        initial = undefined
        if (attachment && (afterByte ?? 0) === 0) return attachment
        if (attachment) await surface.call('detach', { attachmentId: attachment.attachmentId })
        return await surface.call('attach', { afterByte: afterByte ?? 0, ...(reading ? { reading } : {}) })
      },
      refreshAttachment: async (control, attachmentId, afterByte, reading) => {
        assertControl(control)
        if (attachmentId === null && reading) return await surface.call('attach', { afterByte, reading })
        return await surface.call('refreshAttachment', { attachmentId, afterByte })
      },
      replay: (attachmentId, afterByte, throughByte) => surface.call('replay', { attachmentId, afterByte, ...(throughByte === undefined ? {} : { throughByte }) }),
      detach: attachmentId => surface.call('detach', { attachmentId }),
      resize: (attachmentId, cols, rows) => surface.call('resize', { attachmentId, cols, rows }),
      write: async (control, data, source = 'user', observation) => { assertControl(control); await surface.call('write', { data, source, ...(observation ? { observation } : {}) }) },
      paste: async (control, text, terminalData, observation) => { assertControl(control); await surface.call('paste', { text, terminalData, ...(observation ? { observation } : {}) }) },
      onEvent: (listener, control) => { assertControl(control); return subscribe(listener) }
    }
  }
}
