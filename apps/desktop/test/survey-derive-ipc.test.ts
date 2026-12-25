// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'
import { surveyDeriveRecordKey, type SurveyDeriveRecord } from '../src/shared/survey-derive-history'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  bridge.invoke.mockReset()
})

it('admits Derive references only from the original Desktop document without a Host call', async () => {
  const desktop = await owningBridge()
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false)
  try {
    const route = vi.spyOn(desktop.runtime, 'callOriginalCore')
    const { api } = await import('../src/renderer/src/lib/api')
    const profile = 'dRft35RmB27a'
    const record: SurveyDeriveRecord = { target: { hostId: 'local', sessionId: 'original', presentationSessionId: 'presentation' },
      agentName: 'Research', label: 'Compare', operationId: 'one', createdAt: 1, citations: false, pageCount: 1,
      promptHash: 'a'.repeat(64), materialStart: 1, materialLength: 13 }
    const add = { kind: 'add' as const, record }
    const remove = { kind: 'remove' as const, key: surveyDeriveRecordKey(record) }
    const { sender, workbenchUserState } = desktop
    const handler = bridge.handlers.get('ui:surveyDeriveHistory')!
    expect(() => handler({ sender, senderFrame: {} }, profile, add)).toThrow('Untrusted application')
    expect(await api.ui.surveyDeriveHistory(profile)).toEqual([])
    expect(await api.ui.surveyDeriveHistory(profile, add)).toEqual([record])
    expect(() => handler({ sender: {}, senderFrame: sender.mainFrame }, profile, remove)).toThrow('Untrusted application')
    const invalid = { ...record, prompt: 'This body must stay in the original input queue.' }
    await expect(api.ui.surveyDeriveHistory(profile, { kind: 'add', record: invalid })).rejects.toThrow('Invalid Derive')
    expect(await workbenchUserState.surveyDeriveHistory(profile)).toEqual([record])
    const rename = { kind: 'rename' as const, expected: record, title: '  A human title  ' }
    expect(() => handler({ sender, senderFrame: {} }, profile, rename)).toThrow('Untrusted application')
    for (const extra of [{ ...rename, prompt: 'foreign' }, { ...rename, expected: invalid }]) {
      await expect(api.ui.surveyDeriveHistory(profile, extra)).rejects.toThrow('Invalid Derive')
    }
    expect(await api.ui.surveyDeriveHistory(profile, rename)).toEqual([{ ...record, title: 'A human title' }])
    expect(await api.ui.surveyDeriveHistory(profile, remove)).toEqual([])
    expect(await api.ui.surveyDeriveHistory(profile, rename)).toEqual([])
    expect(await workbenchUserState.surveyDeriveHistory(profile)).toEqual([])
    expect(route).not.toHaveBeenCalled()
  } finally { await desktop.dispose() }
}, 60_000)
