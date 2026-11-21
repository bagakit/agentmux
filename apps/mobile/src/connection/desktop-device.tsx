import { readPairedDeviceLocation } from './desktop-device-location'

const target = new URLSearchParams(location.hash.slice(1))
if (location.protocol === 'file:' && target.get('observe') === '1') {
  Object.assign(window, { readPairedDeviceLocation })
} else {
  void import('./desktop-device-workface')
}
