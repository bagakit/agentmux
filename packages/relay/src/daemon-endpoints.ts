// Copyright (c) 2025-present Mohamed Boudra. Apache-2.0.
// Adapted from Paseo 3c6e4e39ec57fc1ecec35cd848ba259893d5e298: local imports and AgentMux RPC metadata.
export interface HostPortParts {
  host: string;
  port: number;
  isIpv6: boolean;
}

export type RelayRole = "server" | "client";

function parsePort(portStr: string, context: string): number {
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${context}: port must be between 1 and 65535`);
  }
  return port;
}

export function parseHostPort(input: string): HostPortParts {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("Host is required");
  }

  // IPv6: [::1]:6767
  if (trimmed.startsWith("[")) {
    const match = trimmed.match(/^\[([^\]]+)\]:(\d{1,5})$/);
    if (!match) {
      throw new Error("Invalid host:port (expected [::1]:6767)");
    }
    const host = match[1].trim();
    if (!host) throw new Error("Host is required");
    const port = parsePort(match[2], "Invalid host:port");
    return { host, port, isIpv6: true };
  }

  const match = trimmed.match(/^(.+):(\d{1,5})$/);
  if (!match) {
    throw new Error("Invalid host:port (expected localhost:6767)");
  }
  const host = match[1].trim();
  if (!host) throw new Error("Host is required");
  const port = parsePort(match[2], "Invalid host:port");
  return { host, port, isIpv6: false };
}

export function buildRelayWebSocketUrl(params: {
  endpoint: string;
  useTls: boolean;
  serverId: string;
  role: RelayRole;
  originPeerId?: string;
  /**
   * Per-connection routing identifier used by the daemon to open server data sockets.
   * Clients should NOT provide this — the relay assigns a routing ID on connect.
   */
  connectionId?: string;
  version?: "2" | 2;
}): string {
  // A compact link inherits URL.host, which omits the scheme's default port.
  const endpoint = params.endpoint.trim();
  if (!endpoint || /[\s\\/?#@]|:$/u.test(endpoint)) {
    throw new Error("Invalid Relay endpoint");
  }
  const protocol = params.useTls ? "wss" : "ws";
  const url = new URL(`${protocol}://${endpoint}/ws`);
  if (url.port === "0") throw new Error("Invalid Relay port");
  url.searchParams.set("serverId", params.serverId);
  url.searchParams.set("role", params.role);
  url.searchParams.set("v", "2");
  if (params.connectionId) {
    url.searchParams.set("connectionId", params.connectionId);
  }
  if (params.originPeerId) url.searchParams.set("originPeerId", params.originPeerId);
  return url.toString();
}

