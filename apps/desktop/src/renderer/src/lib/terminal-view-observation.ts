import type { AgentMuxTerminalViewObservation } from '@agentmux/core/control'

export type TerminalViewIdentity = { regionId: string; sessionId: string; runId: string }
type ObservationReader = (identity: TerminalViewIdentity) => AgentMuxTerminalViewObservation | undefined
export type TerminalInputGeometry = {
  readOverlapTop(popup: DOMRect): number | undefined
  subscribe(onChange: () => void): () => void
}
type Reader = { observation: ObservationReader; inputGeometry?: TerminalInputGeometry }
type Region = { reader?: Reader; consumers: Set<() => void>; checkpointReading?: { save(): Promise<void>; pending(): boolean } }

// This client owns callbacks only. Buffer, mode and input facts remain in the mounted terminal.
const readers = new Map<string, Region>()
function regionOwner(regionId: string): Region {
  let region = readers.get(regionId)
  if (!region) { region = { consumers: new Set() }; readers.set(regionId, region) }
  return region
}
function notifyConsumers(region: Region) {
  for (const changed of region.consumers) {
    try { changed() } catch { /* A presentation observer cannot interrupt terminal registration. */ }
  }
}
function releaseEmptyRegion(regionId: string, region: Region) {
  if (!region.reader && !region.checkpointReading && !region.consumers.size && readers.get(regionId) === region) readers.delete(regionId)
}

export function registerTerminalViewObservation(
  identity: TerminalViewIdentity,
  read: () => AgentMuxTerminalViewObservation | undefined,
  inputGeometry?: TerminalInputGeometry
): () => void {
  const { regionId, sessionId, runId } = identity
  const region = regionOwner(regionId)
  const observation: ObservationReader = (target) => {
    if (target.sessionId !== sessionId || target.runId !== runId) return undefined
    const observed = read()
    return observed?.runId === runId ? observed : undefined
  }
  const reader: Reader = { observation, ...(inputGeometry ? { inputGeometry: {
    readOverlapTop: popup => read()?.runId === runId ? inputGeometry.readOverlapTop(popup) : undefined,
    subscribe: onChange => read()?.runId === runId
      ? inputGeometry.subscribe(() => { if (region.reader === reader && read()?.runId === runId) onChange() })
      : () => {}
  } } : {}) }
  region.reader = reader
  notifyConsumers(region)
  return () => {
    if (region.reader !== reader) return
    delete region.reader
    notifyConsumers(region)
    releaseEmptyRegion(regionId, region)
  }
}

/** A member owns its Region reading without exposing a local terminal observer or input geometry. */
export function registerTerminalReadingCheckpoint(regionId: string, save: () => Promise<void>, pending = () => false): () => void {
  const checkpoint = { save, pending }
  const region = regionOwner(regionId)
  region.checkpointReading = checkpoint
  return () => {
    if (region.checkpointReading !== checkpoint) return
    delete region.checkpointReading
    releaseEmptyRegion(regionId, region)
  }
}

/** A controlled Desktop transition captures only its mounted terminal Regions. */
export async function checkpointTerminalViewReadings(): Promise<void> {
  await Promise.all([...readers.values()].map(region => region.checkpointReading?.save()))
}

export function terminalViewReadingsPending(): boolean {
  for (const region of readers.values()) if (region.checkpointReading?.pending()) return true
  return false
}

export function readTerminalViewObservation(identity: TerminalViewIdentity): AgentMuxTerminalViewObservation | undefined {
  try {
    return readers.get(identity.regionId)?.reader?.observation(identity)
  } catch {
    // An unavailable client projection is unknown; it cannot diagnose or interrupt the Run.
    return undefined
  }
}

/** Presentation only: one mounted Region and its actual terminal element, never all Sessions. */
export function readTerminalInputOverlapTop(identity: TerminalViewIdentity, popup: DOMRect): number | undefined {
  const region = readers.get(identity.regionId), reader = region?.reader
  try {
    const top = reader?.observation(identity) ? reader.inputGeometry?.readOverlapTop(popup) : undefined
    return region?.reader === reader ? top : undefined
  } catch { return undefined }
}

export function observeTerminalInputGeometry(identity: TerminalViewIdentity, onChange: () => void): () => void {
  const { regionId } = identity
  const region = regionOwner(regionId)
  let stop = () => {}
  const rebind = () => {
    stop()
    try { stop = region.reader?.observation(identity) ? region.reader.inputGeometry?.subscribe(onChange) ?? (() => {}) : () => {} }
    catch { stop = () => {} }
    onChange()
  }
  region.consumers.add(rebind)
  rebind()
  return () => { if (!region.consumers.delete(rebind)) return; stop(); releaseEmptyRegion(regionId, region) }
}
