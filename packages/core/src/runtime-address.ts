import { inspectSessionRuntimeAddress } from './agent-session-database.js'

export type SessionRuntimeAddress = { runtimeId: string; signerPublicKey: string | null }
export type SessionSignerReplacement = { operationId: string; runtimeId: string; previousKey: string | null; publicKey: string }

export async function inspectRuntimeAddress(path: string): Promise<string | null> {
  return (await inspectSessionRuntimeAddress(path))?.runtimeId ?? null
}
