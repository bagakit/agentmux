import type { RelayPublisherGrant } from '@agentmux/relay'
import type { KeyPair } from '@agentmux/relay/e2ee'
import type { AgentMuxRelayDeviceAuthorization } from './rpc-relay-publisher.js'

export type AgentMuxMeshEndpointSource = (signal?: AbortSignal) => Promise<{ serverId: string; keyPair: KeyPair; authorize: AgentMuxRelayDeviceAuthorization }>

export type AgentMuxRelayGatewayConfiguration = {
  publishers: readonly RelayPublisherGrant[]
  /** Omit only to borrow this Core's explicitly configured HTTP listener. */
  listen?: { host: string; port: number; tls?: { key: string; cert: string } }
}
export type AgentMuxRelayGatewaySource = AgentMuxRelayGatewayConfiguration | { configurationPath: string }
export type AgentMuxRelayGatewayObservation = {
  state: 'disabled' | 'starting' | 'listening' | 'unavailable'
  listener?: { host: string; port: number; tls: boolean }
  issue?: { code: string; message: string }
}
export type AgentMuxRelayInspection = { gateway: AgentMuxRelayGatewayObservation }
