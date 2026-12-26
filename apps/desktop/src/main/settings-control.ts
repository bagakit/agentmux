import { AgentMuxError, isPageDefaultWrite } from '@agentmux/core/control'
import type { NotesStorageOwner } from './notes-storage-owner.js'
import type { AgentMuxControlRequest, AgentMuxControlResult } from '@agentmux/core'
import type { ConfigOwner } from './config-owner.js'
import { scalarSettings, ownedSettings } from './settings/setting-catalog.js'

function unsupported(key: string): Error {
  return Object.assign(new Error(`Unsupported setting: ${key}. Run amux settings inspect to see the currently supported settings.`), { code: 'UNSUPPORTED_SETTING' })
}

export async function executeSettingsControl(
  request: Extract<AgentMuxControlRequest, { operation: 'settings.get' | 'settings.set' }>,
  owner: ConfigOwner,
  notes?: Pick<NotesStorageOwner, 'inspect' | 'change'>,
  confirmAccess?: (key: string) => Promise<void>
): Promise<Extract<AgentMuxControlResult, { operation: 'settings.get' | 'settings.set' }>> {
  const owned = ownedSettings(notes)
  if (request.operation === 'settings.get') {
    const snapshot = owner.current, settings = scalarSettings(snapshot)
    const matches = (setting: { key: string }) => !request.target || setting.key === request.target || setting.key.startsWith(`${request.target}.`)
    const selected = settings.filter(matches), selectedOwned = owned.filter(matches)
    if (!selected.length && !selectedOwned.length) throw unsupported(request.target ?? '')
    const entries = selected.map((setting) => setting.entry(snapshot))
    const issues: { key: string; code: string; message: string }[] = []
    for (const setting of selectedOwned) {
      try { entries.push(await setting.inspect()) }
      catch (cause) {
        // Asked by exact key, preserve that owner's original failure.
        if (request.target === setting.key) throw cause
        const code = typeof (cause as { code?: unknown })?.code === 'string' ? (cause as { code: string }).code : setting.unavailableCode
        const message = `${cause instanceof Error ? cause.message : String(cause)} The other settings were read; run amux settings inspect ${setting.key} to read it again.`
        issues.push({ key: setting.key, code, message })
      }
    }
    return { operation: request.operation, entries, partial: true, ...(issues.length ? { issues } : {}) }
  }
  const ownedSetting = owned.find(candidate => candidate.key === request.key)
  if (ownedSetting) return { operation: request.operation, requestId: request.requestId, entry: await ownedSetting.apply(request.value, request.requestId) }
  const granting = request.value === 'true' && isPageDefaultWrite(request.operation, request.key)
  const lookup = (current: ConfigOwner['current']) => {
    const setting = scalarSettings(current).find(candidate => candidate.key === request.key)
    if (!setting) throw unsupported(request.key)
    return setting
  }
  // A no-op must never enqueue an enable after a later revocation. Do not hold the save queue during the dialog.
  let changed = false
  const release = granting ? owner.subscribe((saved, previous) => {
    const setting = lookup(saved)
    if (setting.entry(saved).value !== setting.entry(previous).value) changed = true
  }) : undefined
  let saved: ConfigOwner['current']
  try {
    if (granting) {
      const current = await owner.update(value => value)
      const entry = lookup(current).entry(current)
      if (entry.value === true) return { operation: 'settings.set', entry }
      if (!confirmAccess) throw new AgentMuxError('Restore access in the original Desktop settings.', 'CONTROL_PERMISSION_DENIED')
      changed = false
      await confirmAccess(request.key)
    }
    saved = await owner.update(current => {
      if (changed) throw new AgentMuxError('Access changed during confirmation. Review the saved setting.', 'CONTROL_PERMISSION_DENIED')
      return lookup(current).apply(current, request.value)
    })
  } finally { release?.() }
  const settings = scalarSettings(saved), setting = settings.find(candidate => candidate.key === request.key)!
  return { operation: request.operation, entry: setting.entry(saved) }
}
