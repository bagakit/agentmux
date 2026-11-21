import type { RelayMeshDialFailure } from '@agentmux/relay/gateway'

export type MeshConnectionGuidance = { code: string; summary: string; recommendation: string }

export const unobservedMeshDial: MeshConnectionGuidance = {
  code: 'MESH_DIAL_UNOBSERVED',
  summary: 'No failed dial to this gateway has been observed yet.',
  recommendation: 'Check the gateway address and this Mac’s network access, then check the connection again.'
}

export function explainMeshDialFailure(failure: RelayMeshDialFailure): MeshConnectionGuidance {
  if (failure.stage === 'websocket-upgrade') {
    const status = failure.httpStatus
    const summary = `The address refused the WebSocket upgrade (HTTP ${status}).`
    const advice: Partial<Record<number, string>> = {
      401: 'Verify that the published Relay address reaches a Mesh listener and check any authentication enforced before it.',
      403: 'Ask the gateway operator to verify this Mac’s connection code and check the gateway’s access rules.',
      404: 'Check that the address publishes the Mesh listener and that the reverse proxy forwards /mesh with WebSocket upgrades.',
      407: 'Check this Mac’s proxy authentication and whether it can reach the Relay directly.',
      429: 'Check the gateway or proxy rate limits and allow the existing dialer time to retry.'
    }
    const recommendation = advice[status] ?? (status >= 500
      ? 'Check the Relay listener and the proxy’s connection to its upstream service.'
      : status >= 300 && status < 400
        ? 'Use the connection code for the final Relay ingress. Check that its scheme and port match the listener.'
        : 'Ask the gateway operator to check this Relay address and its WebSocket proxy.')
    return { code: `MESH_UPGRADE_HTTP_${status}`, summary, recommendation }
  }
  if (failure.stage === 'mesh-authentication') {
    switch (failure.reason) {
      case 'invalid-protocol':
        return { code: 'MESH_AUTH_INVALID_PROTOCOL', summary: 'WebSocket connected. The Mesh handshake could not be verified.',
          recommendation: 'Compare the original gateway and client fingerprints, Mesh network name, and protocol support on both Cores.' }
      case 'timeout':
        return { code: 'MESH_AUTH_TIMEOUT', summary: 'WebSocket connected. Mesh identity verification timed out.',
          recommendation: 'Check the original gateway’s Mesh service and whether the proxy passes traffic after the upgrade.' }
      case 'closed':
        return { code: 'MESH_AUTH_CLOSED', summary: 'The connection closed before Mesh identity verification completed.',
          recommendation: 'Check the gateway and proxy logs for this attempt, then verify that both devices still use the saved identities.' }
    }
  }
  const code = failure.systemCode
  if (failure.reason === 'timeout' || code === 'ETIMEDOUT') return { code: 'MESH_TRANSPORT_TIMEOUT',
    summary: 'The connection to the gateway address timed out.',
    recommendation: 'Check the route from this Mac, including the VPN or firewall, and confirm the gateway’s published port.' }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return { code: 'MESH_TRANSPORT_DNS',
    summary: 'This Mac could not resolve the gateway hostname.',
    recommendation: 'Check the hostname in the gateway code and this Mac’s DNS or VPN configuration.' }
  if (code === 'ERR_SSL_WRONG_VERSION_NUMBER') return { code: 'MESH_TRANSPORT_TLS_SCHEME',
    summary: 'The TLS exchange could not be established on the published port.',
    recommendation: 'Check that the gateway code uses the scheme and port actually served by the Relay or its TLS proxy.' }
  if (code?.includes('CERT') || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE') return { code: 'MESH_TRANSPORT_TLS_CERTIFICATE',
    summary: 'This Mac could not verify the gateway’s TLS certificate.',
    recommendation: 'Check the published hostname, certificate trust chain and validity, and this Mac’s clock.' }
  if (code === 'ECONNREFUSED') return { code: 'MESH_TRANSPORT_REFUSED', summary: 'The address refused the network connection.',
    recommendation: 'Check that the Relay listener or its proxy is running on the published address and port.' }
  if (code === 'ENETUNREACH' || code === 'EHOSTUNREACH') return { code: 'MESH_TRANSPORT_UNREACHABLE',
    summary: 'This Mac has no working route to the published gateway address.',
    recommendation: 'Connect to the network or VPN that can reach this address and check its routing rules.' }
  if (code === 'EACCES' || code === 'EPERM') return { code: 'MESH_TRANSPORT_DENIED',
    summary: 'This Mac denied the attempted network connection.',
    recommendation: 'Check AgentMux’s Local Network permission and this Mac’s firewall or network policy.' }
  if (code === 'ECONNRESET' || failure.reason === 'closed') return { code: 'MESH_TRANSPORT_CLOSED',
    summary: 'The connection closed before the WebSocket upgrade completed.',
    recommendation: 'Check this Mac’s route and the gateway proxy or listener logs at the recorded time.' }
  return { code: 'MESH_TRANSPORT_UNCONFIRMED', summary: 'The connection did not reach a confirmed WebSocket upgrade.',
    recommendation: 'Check the gateway address and port from this Mac, then compare the gateway and client logs at the recorded time.' }
}

export function explainMeshApplyIssue(issue: { code: string; message: string }): MeshConnectionGuidance {
  const advice: Record<string, string> = {
    MESH_IDENTITY_UNCONFIRMED: 'Recover or inspect the original Mesh identity before configuring its connection.',
    MESH_SAVE_UNCONFIRMED: 'Inspect the original save operation and revision before attempting another change.',
    MESH_SETTINGS_UNAVAILABLE: 'Inspect the original Core’s saved settings and recover that configuration before editing it.',
    MESH_APPLY_UNAVAILABLE: 'Compare the saved and active Mesh revisions and inspect the original Core’s listener and settings.'
  }
  return { code: issue.code, summary: issue.message,
    recommendation: Object.hasOwn(advice, issue.code) ? advice[issue.code]! : 'Inspect this original Core and recheck its current Mesh settings.' }
}
