import { DeviceWorkfaceStore } from '../src/recovery/device-workface'

/** Reopen the committed device record without consuming the current page's optimistic projection. */
export function readDeviceWorkface() {
  const { record, issue } = new DeviceWorkfaceStore(() => localStorage).snapshot()
  if (issue) throw new Error(issue)
  return record
}
