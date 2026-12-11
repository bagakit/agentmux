import { defineConfig } from 'vitest/config'
import { aliases, installedDependency, root } from '../scripts/fixtures/settings-resource-library/environment.mjs'
import { appendFileSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve, relative } from 'node:path'
const evidence = process.env.AGENTMUX_MESH_UI_EVIDENCE ?? resolve(root, '.local/state/mesh-network-access/ui-tests')
mkdirSync(evidence, { recursive: true })
const mutant = process.env.AGENTMUX_MESH_UI_MUTANT
process.env.AGENTMUX_RESOURCE_LIBRARY_SECTION = 'hosts'
process.env.AGENTMUX_FOCUS_IDENTITY_SLICE = 'mote-avatar'
const edits: Record<string, [string, string, string]> = {
  'space-icons-stale-folder': ['spatial-presentation.ts', 'witness.device === directory.device && witness.inode === directory.inode', 'true'],
  'space-icons-wrong-home': ['renderer/src/components/SpaceFolderIcon.tsx', "local ? 'object.home-directory-local' : 'object.home-directory-remote'", "'object.home-directory-local'"],
  'space-icons-no-image': ['renderer/src/lib/space-folder-images.ts', 'receive({ appearance })', 'receive({ appearance: { ...appearance, icon: null } })'],
  'space-icons-no-budget': ['renderer/src/lib/space-folder-images.ts', 'if (running >= 3) break', 'if (false) break'],
  'device-approval-drops-evidence': ['renderer/src/components/settings/MeshNetworkSettings.tsx', 'configuration, ...(deviceApproval ? { deviceApproval } : {}) },', 'configuration },'],
  'device-approval-needs-endpoint': ['renderer/src/components/settings/MeshIncomingDeviceAccess.tsx', '{!isAllowed ? <Button', "{!isAllowed && endpoint === 'available' ? <Button"],
  'device-revocation-all-keys': ['renderer/src/components/settings/MeshNetworkSettings.tsx', 'allowedClientKeys.filter(key => key !== clientPublicKey)', '[]'],
  'device-revocation-readds-key': ['renderer/src/lib/mesh-settings-draft.ts', 'removeMeshDeviceKeyFromDraft(edit.form, pending.deviceRevocationKey)', 'edit.form'],
  'device-revocation-premature': ['renderer/src/components/settings/MeshIncomingDeviceAccess.tsx', "return adopted ? 'Access revoked'", "return true ? 'Access revoked'"],
  'device-revocation-wrong-receipt': ['renderer/src/components/settings/MeshNetworkSettings.tsx', "result.operation?.operationId === operationId && result.operation.status === 'confirmed'", "result.operation?.status === 'confirmed'"],
  'join-rereads-observed-topology': ['renderer/src/components/settings/MeshNetworkSettings.tsx', 'if (active && signedRevisionToRead) void inspect(undefined, { settingsOnly: true })', 'if (active && signedRevisionToRead) void inspect()'],
  'join-ignores-signed-group': ['renderer/src/components/settings/MeshGroupControls.tsx', 'if (settings && joinView && canInspect && (signed || !sameOwner || issue || suppliedInvitation !== undefined))', 'if (settings && joinView && false)'],
  'foreign-observation': ['renderer/src/components/settings/MeshNetworkSettings.tsx', 'const snapshot = networkSnapshot && (!settings || networkSnapshot.owner.runtimeId === settings.owner.runtimeId && networkSnapshot.owner.ownerInstanceId === settings.owner.ownerInstanceId) ? networkSnapshot : undefined', 'const snapshot = networkSnapshot'],
  'save-on-entry': ['renderer/src/components/settings/MeshNetworkSettings.tsx', "api.mesh.call('settings.mesh.configure', { ...destination, expectedRevision:", "api.mesh.call('settings.mesh.configure', { expectedRevision:"],
  'join-drops-listener': ['renderer/src/components/settings/MeshNetworkSettings.tsx', "role: form.role === 'gateway' ? 'gateway' : 'participant'", "role: 'participant'"],
  'overwrite-listener': ['renderer/src/components/settings/MeshNetworkSettings.tsx', "onClick={() => change({ role: 'gateway' })}", "onClick={() => change({ role: 'gateway', listen: true })}"],
  'lost-independent-read': ['renderer/src/components/settings/MeshNetworkSettings.tsx', '    // Network observation and editable settings are independent capabilities.\n    if (!settingsOnly) void inspectNetwork(controller.signal)', ''],
  'invented-empty-network': ['renderer/src/components/settings/MeshNetworkSettings.tsx', '{hasTopology ? <MeshNetworkMap', '{true ? <MeshNetworkMap'],
  'lost-fence': ['main/mesh-network-ipc.ts', '...(original ? { runtimeFence: original } : {})', ''],
  'lost-draft': ['renderer/src/lib/mesh-settings-draft.ts', 'form: later ? edit.form : form', 'form'],
  'join-skips-save': ['renderer/src/components/settings/MeshGatewayJoin.tsx', 'change(code); onConnect(submit, trimmed)', 'change(code)'],
  'join-false-connected': ['renderer/src/components/settings/MeshGatewayJoin.tsx', "peer.peerId === gateway?.peerId && peer.state === 'connected'", "peer.state === 'connected'"],
  'join-check-refreshes-settings': ['renderer/src/components/settings/MeshGatewayJoin.tsx', 'onClick={() => void checkConnection()}', 'onClick={onCheck}'],
  'join-check-drops-in-flight': ['renderer/src/components/settings/MeshNetworkSettings.tsx', "if (inFlight?.scope === scope && !inFlight.signal?.aborted) return inFlight.promise", "if (inFlight?.scope === scope && !inFlight.signal?.aborted) return Promise.resolve(false)"],
  'join-check-hides-dial-evidence': ['renderer/src/components/settings/MeshGatewayJoin.tsx', "{guidance.summary} {guidance.recommendation}", ""],
  'join-check-drops-mote': ['renderer/src/components/settings/MeshGatewayJoin.tsx', 'hidden={!canHandOff}', 'hidden={true}'],
  'join-duplicates-code-label': ['renderer/src/components/settings/MeshGatewayJoin.tsx', '{!configured ? <span>Gateway connection code</span> : null}', '<span>Gateway connection code</span>'],
  'join-drops-gateway': ['renderer/src/components/settings/MeshNetworkSettings.tsx', 'setAuthoredWorkbench({ meshGatewayRuntimeId: owner.runtimeId })', 'setAuthoredWorkbench({ meshGatewayRuntimeId: owner.runtimeId, meshGatewayCode: "" })'],
  'join-uses-stale-draft': ['renderer/src/components/settings/MeshNetworkSettings.tsx', 'const baseline = connection ? settings : saved', 'const baseline = saved'],
  'peer-approval-draft-only': ['renderer/src/components/settings/MeshPeerPairing.tsx', 'if (onApprove) onApprove(code, next)', 'if (onApprove) onAdd(meshPeerFormPatch(form, code, next, ownPeerId, allowNewNetwork))'],
  'lost-unknown': ['renderer/src/components/settings/MeshNetworkSettings.tsx', "if (!notApplied) return { ...value, pending: { ...value.pending, phase: 'unknown' } }", 'if (false) return value'],
  'wrong-method': ['renderer/src/lib/mesh-network-client.ts', 'preload.call(method, params,', "preload.call('mesh.inspect' as typeof method, params,"],
  'relocation': ['renderer/src/components/settings/ClusterNodeSettingsPane.tsx', '<LocalIncomingConnections config={config} active={active && shown} />', 'null'],
  'local-only-visibility': ['renderer/src/components/settings/ClusterNodeSettingsPane.tsx', "const tailcatUnavailable = request?.field === 'incoming' && request.hostId !== undefined && request.hostId !== local?.id", 'const tailcatUnavailable = false'],
  'incoming-scope': ['renderer/src/components/settings/LocalIncomingConnections.tsx', 'onAllowedClientsTextChange={text => listener.setAllowedText(local.id, text)}', "onAllowedClientsTextChange={text => listener.setAllowedText('hosts', text)}"],
  'independent-save': ['renderer/src/components/settings/LocalIncomingConnections.tsx', "await api.hosts.configureTailcat({ hostId: 'local', expected: expected ?? null, candidate: next ?? null })", 'await Promise.resolve()'],
  'active-removal': ['renderer/src/components/settings/HostTailcatListenerFields.tsx', '<TailcatKeyPreparation active={active} host={host}', '<TailcatKeyPreparation host={host}'],
  'readActive-removal': ['renderer/src/components/MoteActionChooser.tsx', 'visible={active} readActive={active}', 'visible={active}'],
  'static-preserve': ['renderer/src/components/SpaceObjectIcon.tsx', 'active={readActive}', 'active={visible !== false}'],
  'rejected-entry-retained': ['renderer/src/components/SpaceObjectIcon.tsx', 'void entry.promise.catch(() => { if (activeMoteAvatarReads.get(key) === entry) activeMoteAvatarReads.delete(key) })', 'void entry.promise.catch(() => { if (entry.consumers === 0 && activeMoteAvatarReads.get(key) === entry) activeMoteAvatarReads.delete(key) })'],
  'legacy-redirect': ['renderer/src/components/SettingsNavigation.tsx', "return { ...request, section: 'network-node', hostId: localId }", 'return request'],
  'wrong-view': ['renderer/src/components/settings/ClusterNodeSettingsPane.tsx', "if (field === 'incoming') return 'incoming'", "if (field === 'incoming') return 'mesh-configuration'"],
  'first-Host-substitution': ['renderer/src/components/SettingsNavigation.tsx', 'const localId = hostId ?? (locals.length === 1 ? locals[0]?.id : undefined)', 'const localId = hostId ?? hosts[0]?.id'],
  'focus-before-reveal': ['renderer/src/components/SettingsPanel.tsx', 'focusTarget.focus({ preventScroll: true })', 'void focusTarget'],
  'space-host-ignores-binding': ['renderer/src/components/space-device-directory.ts', 'bound.set(machine.runtimeId, row)', 'void row'],
  'space-mesh-skip-exhausted': ['renderer/src/lib/space-device-read.ts', 'if (exhausted) run(false)', 'void exhausted'],
  'space-mesh-skip-route-check': ['renderer/src/components/MeshSpaceNavigation.tsx', "if (retrying) recheck()", 'void retrying'],
  'space-history-files': ['renderer/src/components/ProjectFilesTool.tsx', 'current && current !== selected ?', 'false ?'],
  'space-same-path-alias': ['renderer/src/lib/use-original-folder-labels.ts', 'resource.hostId, resource.id, resource.path', 'resource.hostId, "other", resource.path'],
  'space-mesh-local-files': ['renderer/src/components/file-tree/useWorkspaceFileTree.ts', 'originalSpaceWorkspace(state, workspaceId, currentCoreSpatialGraph())', 'state.config?.workspaces.find(value => value.id === workspaceId)'],
  'space-mesh-local-zones': ['renderer/src/components/ProjectFilesTool.tsx', 'isOriginalSourceWorkspaceProjection(props.workspace.id)', 'false'],
  'space-mesh-browse-denied': ['renderer/src/components/MeshSpaceNavigation.tsx', "(cause as { code?: string } | null)?.code !== 'INVALID_CONTROL_REQUEST'", 'false'],
  'space-mesh-guess-workspace': ['renderer/src/components/MeshSpaceNavigation.tsx', 'if (folderGroups(matches).length > 1) return', 'if (false) return'],
  'space-mesh-index-no-spaces': ['main/runtime-controller.ts', "include: ['spaces']", "include: ['zones']"],
  'space-mesh-loses-retry': ['renderer/src/components/MeshSpaceNavigation.tsx', 'retry={() => setAttempt(value => value + 1)}', 'retry={() => {}}'],
  'space-mesh-hides-source': ['renderer/src/components/WorkspaceSidebar.tsx', 'actions={meshAction}', 'actions={null}'],
  'space-device-eager-read': ['renderer/src/components/MeshSpaceNavigation.tsx', 'active && expanded && selected?.route', 'active && selected?.route'],
  'native-space-hides-unrouted': ['renderer/src/components/mesh-space-directory.ts', 'if (routed.has(id))', 'if (!detail.route || routed.has(id))'],
  'native-space-opens-history': ['renderer/src/components/MeshSpaceNavigation.tsx', 'active && expanded && selected?.route', 'active && expanded && selected'],
  'native-space-drops-projection': ['renderer/src/components/MeshSpaceNavigation.tsx', 'store.openOriginalSpaceLocation(folder)', 'void folder'],
}
if (mutant && !edits[mutant]) throw Error('Unknown Mesh UI mutant')
const targetedIncludes: Record<string, string[]> = {
  'space-icons-stale-folder': ['apps/desktop/test/mesh-native-space.test.ts'],
  'space-icons-wrong-home': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
  'space-icons-no-image': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
  'space-icons-no-budget': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
  'device-approval-drops-evidence': ['apps/desktop/test/mesh-device-access-ui.test.tsx'],
  'device-approval-needs-endpoint': ['apps/desktop/test/mesh-device-access-ui.test.tsx'],
  'device-revocation-all-keys': ['apps/desktop/test/mesh-device-access-ui.test.tsx'],
  'device-revocation-readds-key': ['apps/desktop/test/mesh-device-access-ui.test.tsx'],
  'device-revocation-premature': ['apps/desktop/test/mesh-device-access-ui.test.tsx'],
  'device-revocation-wrong-receipt': ['apps/desktop/test/mesh-device-access-ui.test.tsx'],
  'join-rereads-observed-topology': ['apps/desktop/test/mesh-settings.test.tsx'],
  'join-ignores-signed-group': ['apps/desktop/test/mesh-settings.test.tsx'],
  'join-skips-save': ['apps/desktop/test/mesh-settings.test.tsx'],
  'join-false-connected': ['apps/desktop/test/mesh-settings.test.tsx'],
  'join-check-refreshes-settings': ['apps/desktop/test/mesh-settings.test.tsx'],
  'join-check-drops-in-flight': ['apps/desktop/test/mesh-settings.test.tsx'],
  'join-check-hides-dial-evidence': ['apps/desktop/test/mesh-settings.test.tsx'],
  'join-check-drops-mote': ['apps/desktop/test/tailcat-mote-assistance.test.tsx'],
  'join-duplicates-code-label': ['apps/desktop/test/mesh-settings.test.tsx'],
  'join-drops-gateway': ['apps/desktop/test/mesh-settings.test.tsx'],
  'join-uses-stale-draft': ['apps/desktop/test/mesh-settings.test.tsx'],
  'peer-approval-draft-only': ['apps/desktop/test/mesh-settings.test.tsx'],
  'save-on-entry': ['apps/desktop/test/mesh-settings.test.tsx'],
  'join-drops-listener': ['apps/desktop/test/mesh-settings.test.tsx'],
  'lost-fence': ['apps/desktop/test/mesh-network-ipc.test.ts'], 'wrong-method': ['apps/desktop/test/mesh-network-ipc.test.ts'],
  'lost-draft': ['apps/desktop/test/mesh-settings.test.tsx'], 'lost-unknown': ['apps/desktop/test/mesh-settings.test.tsx'],
  relocation: ['apps/desktop/test/host-tailcat-settings.test.tsx', 'apps/desktop/test/tailcat-connection-draft.test.tsx'],
  'local-only-visibility': ['apps/desktop/test/settings-section-routing.test.tsx'],
  'incoming-scope': ['apps/desktop/test/host-tailcat-settings.test.tsx', 'apps/desktop/test/tailcat-connection-draft.test.tsx'],
  'independent-save': ['apps/desktop/test/host-tailcat-settings.test.tsx', 'apps/desktop/test/tailcat-connection-draft.test.tsx'],
  'active-removal': ['apps/desktop/test/tailcat-connection-draft.test.tsx'],
  'readActive-removal': ['apps/desktop/test/tailcat-connection-draft.test.tsx'],
  'static-preserve': ['apps/desktop/test/focus-timeline-identity.test.tsx'],
  'rejected-entry-retained': ['apps/desktop/test/mote-avatar-read-retry.test.tsx'],
  'legacy-redirect': ['apps/desktop/test/settings-section-routing.test.tsx'],
  'wrong-view': ['apps/desktop/test/settings-section-routing.test.tsx'],
  'first-Host-substitution': ['apps/desktop/test/settings-section-routing.test.tsx'],
  'focus-before-reveal': ['apps/desktop/test/settings-section-routing.test.tsx'],
  'space-host-ignores-binding': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
  'space-mesh-skip-exhausted': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
  'space-mesh-skip-route-check': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
  'space-history-files': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
  'space-same-path-alias': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
  'space-mesh-local-files': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
  'space-mesh-local-zones': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
  'space-mesh-browse-denied': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
  'space-mesh-guess-workspace': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
  'space-mesh-index-no-spaces': ['apps/desktop/test/mesh-native-space.test.ts'],
  'space-mesh-loses-retry': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
  'space-mesh-hides-source': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
  'space-device-eager-read': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
  'native-space-hides-unrouted': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
  'native-space-opens-history': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
  'native-space-drops-projection': ['apps/desktop/test/mesh-native-space-ui.test.tsx'],
}
export default defineConfig({ root, define: { __AGENTMUX_WEB_PREVIEW__: 'true' }, resolve: { alias: [
  { find: '@agentmux/terminal-semantics/headless', replacement: resolve(root, 'packages/terminal-semantics/dist/headless.js') }, ...aliases
] }, plugins: [{ name: 'mesh-ui-consumed', enforce: 'pre', resolveId: installedDependency,
  transform(input, id) {
    if (!id.startsWith(root + '/') || id.includes('/node_modules/') || id.includes('?') || !/\.[cm]?[jt]sx?$/u.test(id)) return
    const path = relative(root, id), sha = (text: string) => createHash('sha256').update(text).digest('hex')
    appendFileSync(resolve(evidence, 'consumed.jsonl'), JSON.stringify({ path, sha256: sha(input) }) + '\n')
    if (!mutant || !id.endsWith('/src/' + edits[mutant]![0])) return
    const [, from, to] = edits[mutant]!
    if (input.split(from).length !== 2) throw Error('Mutation must bind once in actual loaded product source')
    const output = input.replace(from, to)
    appendFileSync(resolve(evidence, 'mutation.jsonl'), JSON.stringify({ mutant, path, before: sha(input), after: sha(output) }) + '\n')
    return { code: output, map: null }
  } }], test: { include: mutant ? targetedIncludes[mutant]! : ['apps/desktop/test/mesh-native-space.test.ts', 'apps/desktop/test/mesh-native-space-ui.test.tsx', 'apps/desktop/test/mesh-settings.test.tsx', 'apps/desktop/test/mesh-device-access-ui.test.tsx', 'apps/desktop/test/mesh-network-ipc.test.ts', 'apps/desktop/test/host-settings-navigation.test.tsx', 'apps/desktop/test/settings-host-disclosure.test.tsx', 'apps/desktop/test/settings-section-routing.test.tsx', 'apps/desktop/test/host-tailcat-settings.test.tsx', 'apps/desktop/test/host-tailcat-pairing.test.tsx', 'apps/desktop/test/tailcat-connection-draft.test.tsx', 'apps/desktop/test/settings-save-feedback.test.tsx', 'apps/desktop/test/settings-connections.test.tsx', 'apps/desktop/test/settings-resource-library.test.tsx', 'apps/desktop/test/node-owner-target.test.tsx', 'apps/desktop/test/tailcat-mote-assistance.test.tsx', 'apps/desktop/test/tailcat-setup-context.test.ts', 'apps/desktop/test/settings-close-continuity.test.tsx', 'apps/desktop/test/network-node-settings.test.tsx', 'apps/desktop/test/node-publication-navigation.test.tsx', 'apps/desktop/test/host-tailcat-settings-product.test.tsx', 'apps/desktop/test/settings-tailcat-listener-cli.test.ts', 'packages/core/test/tailcat-key-rpc.test.ts', 'apps/desktop/test/focus-timeline-identity.test.tsx', 'apps/desktop/test/mote-avatar-read-retry.test.tsx'], environment: 'node', pool: 'forks', maxWorkers: 1, fileParallelism: false, testTimeout: 90000, hookTimeout: 90000 } })
