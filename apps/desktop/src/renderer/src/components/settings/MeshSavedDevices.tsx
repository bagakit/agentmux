import type { Node, NodeProps } from '@xyflow/react'
import { Button } from '@agentmux/client-ui/components/Button'
import { MeshPorts } from './MeshSavedConnections'
import type { SavedDevice } from '../../lib/saved-mesh-devices'

export type DeviceNode = Node<{ locationHint?: string; device: SavedDevice; selected: boolean; dimmed: boolean; choose(id: string): void }, 'device'>

export function SavedDeviceNode({ data }: NodeProps<DeviceNode>) {
  return <><MeshPorts type="target" /><button type="button" className="mesh-explorer-node nopan" data-mesh-device={data.device.serverId}
    aria-pressed={data.selected} data-dimmed={data.dimmed || undefined} onClick={() => data.choose(data.device.id)}>
    <span className="mesh-explorer-node__kind" title={data.locationHint ? 'Estimated from public egress · ' + data.locationHint : undefined}>{data.locationHint ?? 'Device endpoint'}</span>
    <strong title={data.device.serverId}>{data.device.serverId}</strong>
    <span className="mesh-explorer-node__state">Saved access link</span>
  </button></>
}

export function SavedDeviceDetails({ device, location, edit, clear, onView }: {
  device: SavedDevice; location: string; edit?: (() => void) | undefined; clear(): void; onView?: (() => void) | undefined
}) {
  return <aside className="mesh-explorer__detail" aria-label="Selected device endpoint">
    <header><span className="mesh-explorer__eyebrow">Device endpoint</span><Button type="button" onClick={clear}>Clear</Button></header>
    <h4>{device.serverId}</h4><p>{location || 'Location unknown'}</p>
    <div className="mesh-explorer__detail-actions">
      {edit && <Button type="button" onClick={edit}>{location ? 'Edit map location' : 'Set map location'}</Button>}
      {onView && <Button type="button" onClick={onView}>View in Devices</Button>}
    </div>
  </aside>
}
