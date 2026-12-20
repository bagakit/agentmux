import { createRoot } from 'react-dom/client'
import { mountThemeRuntime, updateThemeSelection, GRAPHITE_THEME, themeValue } from '@agentmux/client-ui/theme'
import type { SettingsPageId } from '../../../src/renderer/src/components/settings/settings-catalog'
import '../../../src/renderer/src/monaco'
import { SettingsPanel } from '../../../src/renderer/src/components/SettingsPanel'
import { useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'
import { resolveUserProfile } from '@agentmux/host/mote-model'
import { fixturePath, fixtureEpoch } from '../../../../../test/fixture-values.mjs'
import '../../../src/renderer/src/styles/index.css'

const calls: unknown[] = []
const host = { id: 'preview-ssh', kind: 'ssh' as const, label: 'Build server', hostname: 'build.invalid', runtimeId: 'original-runtime' }
const tool = { id: 'actions-preview', mode: 'tui' as const, revision: 'original-command', name: 'Workspace shell', icon: 'terminal', enabled: true, statusBar: 'icon' as const, workspacePath: fixturePath('toolkit'), script: '', args: [] }
const originalSave = api.config.save
const base = await api.config.get()
await originalSave({ ...base, hosts: [base.hosts[0]!, host], workspaces: [{ id: 'preview-workspace', name: 'Workspace', hostId: 'local', path: fixturePath('workspace'), kind: 'folder' }], profile: { ...resolveUserProfile(undefined), displayName: 'Workspace author', about: 'Build useful tools with clear interactions.', avatar: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5xkAAAAASUVORK5CYII=' }, appearance: { ...base.appearance, customThemes: { 'custom.action-study': { ...themeValue(GRAPHITE_THEME), name: 'Action study' } } }, toolkit: { tools: [tool] } }, base)
let saveResult: ((failure: boolean) => void) | undefined
api.config.save = async (next, expected) => {
  calls.push({ method: 'config.save', profile: next.profile })
  await new Promise<void>((resolve, reject) => { saveResult = failure => failure ? reject(new Error('Save unavailable. Your draft is retained.')) : resolve() })
  return originalSave(next, expected)
}
const candidate = { digest: 'a'.repeat(64), sourceCommit: 'b'.repeat(40), version: '0.1.0', ownerProtocolVersion: 2, requiredNativeProtocolVersion: 22 }
const current = { state: 'available' as const, observedAt: 1_000, version: '0.1.0', sourceCommit: 'd'.repeat(40), deploymentDigest: 'e'.repeat(64), ownerProtocolVersion: 1, runtimeId: 'original-runtime', ownerInstanceId: 'original-owner', processId: 100, native: { instanceId: 'native-owner', buildId: 'native-build', protocolVersion: 22 } }
const expected = { targetDigest: 'c'.repeat(64), runtimeId: host.runtimeId, ownerInstanceId: 'original-owner', processId: 100, startTicks: '123', candidateDigest: candidate.digest, nativeInstanceId: 'native-owner', nativeProcessId: 101, nativeStartTicks: '456' }
let finishCheck: (() => void) | undefined, holdCheck = false
api.hosts.upgradeCheck = async input => { calls.push({ method: 'hosts.upgradeCheck', input }); if (holdCheck) await new Promise<void>(resolve => { finishCheck = resolve }); return { input, current, eligible: true, reason: 'ready', candidate, expected, detail: 'Original owner is qualified' } }
let finishUpgrade: (() => void) | undefined
api.hosts.upgrade = async (input, expected, operationId) => {
  calls.push({ method: 'hosts.upgrade', input, expected, operationId })
  await new Promise<void>(resolve => { finishUpgrade = resolve })
  return { input, expected, operationId, status: 'completed', stage: 'completed', candidate, detail: 'Original deployment completed', connectionAdoption: {state:'connected',readAt:fixtureEpoch(2)}, updatedAt: fixtureEpoch(2) }
}
api.ui.requestStorageFlush = async () => {}
api.ui.writeClipboardText = async text => { calls.push({ method: 'clipboard', text }) }
api.toolkit.get = async () => ({ schema: 'agentmux.toolkit.v1', kind: 'script', toolId: tool.id, definition: tool, state: 'idle', reason: null, consumerCount: 0, sequence: 1, latestConfirmed: null, admission: null })
api.toolkit.observe = (_id, listener) => { void api.toolkit.get(tool.id).then(listener); return { dispose() {} } }
let revoked = false
const phone = { deviceId: 'preview-phone', name: 'iPhone', createdAt: fixtureEpoch(1), lastSeenAt: fixtureEpoch(1, 30), keyFingerprint: 'sha256:' + 'a1'.repeat(32), online: false }
const otherPhone = { ...phone, deviceId: 'other-phone', lastSeenAt: fixtureEpoch(1, 90), keyFingerprint: 'sha256:' + 'b2'.repeat(32), online: true }
api.deviceManagement.ls = async () => ({ hostId: 'local', devices: revoked ? [otherPhone] : [otherPhone, phone], mobileAccess: { state: 'connected', message: 'Private controlled service' } })
api.deviceManagement.revoke = async input => {
  calls.push({ method: 'device.revoke', input })
  if (input.deviceId !== phone.deviceId || input.expected?.hostId !== 'local' ||
      input.expected.createdAt !== phone.createdAt || input.expected.keyFingerprint !== phone.keyFingerprint) throw new Error('Wrong device selected')
  revoked = true
  return { hostId: 'local', device: { ...phone, revokedAt: fixtureEpoch(2) } }
}
api.connections.hostingTarget = async () => ({ hostId: 'local', runtimeId: 'preview-runtime' })
api.connections.call = async method => { calls.push({ method }); throw new Error('Private preview transport is unavailable. Existing configuration is kept.') }
await useAppStore.getState().initialize()
mountThemeRuntime(window, { appAppearance: 'dark' })
const root = createRoot(document.getElementById('root')!)
function open(section: SettingsPageId) {
  root.render(<SettingsPanel onClose={() => {}} initialSection={section} toolId={tool.id} navigationRequest={section === 'hosts' ? { section: 'hosts', hostId: host.id } : undefined} />)
}
open('profile')
Object.assign(window, { buttonsScene: { ready: true, calls, open, theme: (mode: 'dark' | 'light') => updateThemeSelection({ appAppearance: mode }), finishSave: (failure: boolean) => saveResult?.(failure), finishUpgrade: () => finishUpgrade?.(), finishCheck: () => { holdCheck = false; finishCheck?.() }, holdCheck: () => { holdCheck = true } } })
