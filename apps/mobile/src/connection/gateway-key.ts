import { exportPublicKey } from '@agentmux/relay/e2ee'
import { relayDeviceKeyFingerprint } from '@agentmux/core/public-rpc-relay'
import { getDeviceWorkface } from '../recovery/device-workface'
import { deviceRelayIdentity, existingDeviceRelayIdentity } from './relay-identity'

export async function readPublicKey() {
  const store = getDeviceWorkface()
  const { host, recordId } = store.snapshotIdentity()
  if (store.snapshot().issue) throw Error('设备记录暂时无法核对，请先恢复原记录。')
  const pair = host ? await existingDeviceRelayIdentity() : await deviceRelayIdentity()
  if (!pair || host?.deviceKeyFingerprint && host.deviceKeyFingerprint !== relayDeviceKeyFingerprint(pair.publicKey) ||
    store.recordIdentity() !== recordId) throw Error('无法核对原设备身份。请恢复原网页的设备记录。')
  return exportPublicKey(pair.publicKey)
}
