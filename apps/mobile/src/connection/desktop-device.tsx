import './desktop-device-location'
import { readPairedDeviceNode } from './desktop-device-node'

const target = new URLSearchParams(location.hash.slice(1))
if (location.protocol === 'file:' && target.get('observe') === '1') {
  Object.assign(window, { readPairedDeviceNode })
} else {
  void import('./desktop-device-workface')
}
