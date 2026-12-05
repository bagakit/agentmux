import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { api } from '../lib/api'
import { DeviceHomeError, deviceFolderPath } from '../lib/device-home-feedback'
import { openSourceDirectoryProject, sourceProjectKey } from '../lib/source-directory-project'
import type { SourceFolderRequest } from '../lib/source-files-workbench'
import { beginDeviceNavigation, useAppStore } from '../store'
import { DeviceSectionHeader } from './DeviceSectionHeader'
import { HostFolderDialog } from './HostFolderDialog'

const DeviceIcon = semanticIconComponent('object.display')

/** An explicitly chosen Mesh route can provide directory operations without an
 * SSH Host. Use the same original directory inspection and receipt as Files. */
export function OriginalDeviceHeader({ hostId, runtimeId, label, hint, actions, count, navigationId, filtering, expanded, onUnavailable }: {
  hostId: string | undefined; runtimeId: string; label: string; hint: string; actions: ReactNode
  count: number; navigationId: string; filtering: boolean; expanded: boolean; onUnavailable(): void
}) {
  const [dialog, setDialog] = useState<{ hostId: string; pending?: SourceFolderRequest }>()
  const operation = useRef<AbortController | undefined>(undefined)
  const cancel = () => operation.current?.abort()
  useLayoutEffect(() => cancel, [hostId, runtimeId])
  async function open(input: string, confirm?: SourceFolderRequest) {
    if (!hostId || dialog && hostId !== dialog.hostId) throw Error('Check the original device path before opening this folder.')
    cancel()
    const controller = new AbortController()
    operation.current = controller
    const target = { hostId, expectedRuntimeId: runtimeId }
    const { current, release } = beginDeviceNavigation(controller.signal)
    controller.signal.addEventListener('abort', release, { once: true })
    try {
      const path = await deviceFolderPath(input, async () => {
        const style = await api.spaceMounts.call('pathStyle', target, controller.signal)
        if (style?.runtimeId !== runtimeId) throw new DeviceHomeError('read', { code: 'DEVICE_HOME_TARGET_MISMATCH' })
        return style.home
      })
      if (!current()) return
      const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path
      const result = await openSourceDirectoryProject(undefined, target, path, name, current,
        confirm && { request: confirm, register: true }).catch(error => {
        if (!dialog) throw new DeviceHomeError('open', error)
        throw error
      })
      if (result === 'registration-required' && current()) {
        return useAppStore.getState().sourceFilesInputs.folderRequests[sourceProjectKey(runtimeId, path)]
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error
    } finally {
      controller.signal.removeEventListener('abort', release)
      release()
      if (operation.current === controller) operation.current = undefined
    }
  }
  return <>
    <DeviceSectionHeader label={label} navigationId={navigationId} count={count} icon={<DeviceIcon size={14} />}
      labelHint={{ name: label, detail: hint + '\n~ opens this device’s home.' }} actions={actions}
      expanded={expanded} filtering={filtering} onToggle={() => useAppStore.getState().toggleProjectGroup(navigationId)}
      openHome={async () => {
        if (!hostId) return onUnavailable()
        const pending = await open('~')
        if (pending) setDialog({ hostId, pending })
      }}
      createLabel={'Open Folder on ' + label} onCreate={async () => hostId ? setDialog({ hostId }) : onUnavailable()} />
    {dialog ? <HostFolderDialog hostId={dialog.hostId} label={label} openDirectory={open} pending={dialog.pending}
      onClose={() => { cancel(); setDialog(undefined) }} /> : null}
  </>
}
