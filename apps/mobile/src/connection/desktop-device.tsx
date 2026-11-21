const target = new URLSearchParams(location.hash.slice(1))
if (location.protocol === 'file:' && target.get('observe') === '1') {
  Object.assign(window, {
    async readPairedDeviceLocation(link: string) {
      const { readPairedDeviceLocation } = await import('./desktop-device-location')
      return await readPairedDeviceLocation(link)
    },
  })
} else {
  void import('./desktop-device-workface')
}
