import { AgentMuxError } from './errors.js'
import { expandCliOptionAssignments } from './cli-option-assignments.js'
import { readControlJsonInput } from './cli-json-input.js'
import { parseMeshNetworkParams, type MeshNetworkMethod } from './mesh-network.js'
import { isMeshGroupMethod } from './mesh-group-rpc.js'
import type { AgentMuxCliCommand } from './agentmux-cli-commands.js'

const meshCommands: readonly AgentMuxCliCommand[] = ([
  ['settings.mesh.inspect', '[--operation-id ID] [--input FILE|-]', 'Read this original Core’s private Mesh configuration and original save receipt.'],
  ['settings.mesh.configure', '--input FILE|-', 'Compare and durably save this Core’s Mesh configuration; inspect live adoption separately.'],
  ['mesh.networks', '[--input FILE|-]', 'List the Mesh domains owned by this Core.'],
  ['mesh.inspect', '[--peer PEER_ID] [--device-access] [--input FILE|-]', 'Read this Core’s network and optionally verified device access candidates or the selected peer’s last outbound connection failure.'],
  ['mesh.group.link', '--input FILE|-', 'Resolve a signed group publisher to the exact original endpoint and current route.'],
  ['mesh.group.inspect', '[--input FILE|-]', 'Inspect the original group directory and pending admission requests.'],
  ['mesh.group.create', '--input FILE|-', 'Establish the group from this original Core and sign its first directory.'],
  ['mesh.group.join', '--input FILE|-', 'Submit or resume the original admission at a chosen group entry.'],
  ['mesh.group.approve', '--input FILE|-', 'Approve a pending applicant by its original operation and peer.'],
  ['mesh.group.revoke', '--input FILE|-', 'Withdraw the original applicant or member.'],
  ['mesh.group.renew', '--input FILE|-', 'Extend the original signed directory validity.'],
  ['mesh.link', '--input FILE|-', 'Choose this Mesh ingress for an original complete offer without changing its publisher or device key.'],
] as const).map(([method, usage, summary]) => ({
  method, usage: '[--host ID --expected-runtime ID] ' + (method === 'mesh.networks' ? '' : '[--domain ID] ') + usage, summary,
  flags: { '--host': 'value', '--expected-runtime': 'value', '--input': 'data', ...(method === 'mesh.networks' ? {} : { '--domain': 'value' as const }), ...(method === 'settings.mesh.inspect' ? { '--operation-id': 'data' as const } : {}), ...(method === 'mesh.inspect' ? { '--peer': 'value' as const, '--device-access': 'boolean' as const } : {}) },
  details: 'All JSON inputs accept optional target:{hostId,expectedRuntimeId}. Select a saved operator Host with paired --host/--expected-runtime or JSON target, never both. The entry validates its original caller; the selected Core independently authorizes its saved operator carrier. Device/delegated access grants no remote operator permission. ' + (isMeshGroupMethod(method) ? ({
    'mesh.group.link': 'JSON {networkId,peerId,runtimeId,serverId,daemonPublicKeyB64}. Select the exact descriptor from mesh inspect and keep the original target after route failure.',
    'mesh.group.inspect': 'Optional JSON {target?,domain?}. Select the domain once, with --domain or JSON domain. Returns the original Core, signed group directory and pending requests for the operator.',
    'mesh.group.create': 'JSON {operationId,expectedRevision,configuration,validUntil}. Supply gateway settings with empty members and peers. Validity is an explicit absolute Unix time in milliseconds.',
    'mesh.group.join': 'JSON {operationId,expectedRevision,configuration,invitation:{authorityPublicKey,entryPeerId,entry:{endpoint,useTls},issuer?}}. Supply the original group name, empty members and peers. A gateway joining as an entry also requires the original management ingress in issuer.',
    'mesh.group.approve': 'JSON {operationId,peerId}. Use the original request shown by mesh group inspect.',
    'mesh.group.revoke': 'JSON {operationId,peerId}. Use the original request and the exact original peer.',
    'mesh.group.renew': 'JSON {validUntil}. Supply a later absolute Unix time in milliseconds.',
  })[method] : method === 'mesh.link' ? 'JSON input: {offer: ORIGINAL_CONNECTION_OFFER, ingress?: {endpoint,useTls}}. Select an address explicitly advertised by this gateway. The complete returned offer/url keeps the original serverId and daemonPublicKeyB64. Consume it with the existing --endpoint CLI or directly authorized device SDK. A path is no business or owner grant. Read amux mesh --skill.' :
    method === 'mesh.networks' ? 'Read the configured domains and live adoption on the original user operator transport. Pass a domain with --domain or JSON {domain} on subsequent Mesh commands.' :
    method === 'settings.mesh.inspect' ? 'Use JSON {"observationOnly":true} to read an unknown save receipt without reconfirming it or adopting a new network revision. The default inspection can reconfirm the original save.' :
    method === 'mesh.inspect' ? 'Use --device-access or JSON {deviceAccess:true} in a signed domain to read network.deviceAccessCandidates: the verified peer, original Runtime and native device public key. Membership and a route alone do not establish a candidate. The displayed fingerprint identifies the key; approval is a separate operation at the receiving device. Use --peer PEER_ID or JSON {peerId} to read the selected peer’s last outbound failure. This read never opens a new connection. Read amux mesh --skill.' :
    'Configure JSON: {expectedRevision,operationId,configuration:{role:"disabled"|"participant"|"gateway",networkId,members:[{peerId,publicKey}],peers:[{peerId,endpoints:[{endpoint:"host:port",useTls:boolean}]}],endpointAccess:{allowedClientKeys:[BASE64_RPC_CLIENT_PUBLIC_KEY]},publishers:[{serverId,tokenHash}],advertisedIngress?:[{endpoint,useTls}],listen?:{host,port,tls?:{keyPath,certPath}}}}. Start by copying settings.mesh.inspect.configuration and revision. For a minimal participant, keep peers/publishers/allowedClientKeys/advertisedIngress empty and add this response identity as the sole member; choose role=participant and a networkId. Gateway role borrows explicitly configured HTTP when listen is absent; otherwise configure listen, and set explicit advertisedIngress separately. Core supplies the private network key/epoch. Automatic Host publication uses its original device identity, and endpointAccess pins its independently generated RPC client public keys before authorization. Keep the original operation ID after an unknown save and inspect it; never replay it. Network identity and Core Runtime identity are separate. Active adoption is mesh.inspect, independently from disk acknowledgement. To approve a verified candidate, add only its clientPublicKey to the saved configuration and include deviceApproval:{authorityPublicKey,peerId,runtimeId,epoch,revision,keyFingerprint} from mesh inspect --device-access. The receiving Core rechecks the current candidate before the original save. Read amux mesh --skill.'),
  parse: async (original: readonly string[]) => {
    const args = expandCliOptionAssignments(original)
    const flags = new Map<string, string>()
    for (let i = 0; i < args.length;) {
      const flag = args[i++]!
      if (method === 'mesh.inspect' && flag === '--device-access' && !flags.has(flag)) {
        flags.set(flag, 'true')
        continue
      }
      const value = args[i++]
      if (!['--host', '--expected-runtime', '--input', ...(method === 'mesh.networks' ? [] : ['--domain']), ...(method === 'settings.mesh.inspect' ? ['--operation-id'] : []), ...(method === 'mesh.inspect' ? ['--peer'] : [])].includes(flag) || value === undefined || flags.has(flag)) throw new AgentMuxError('Use each original Mesh option once.', 'INVALID_CLI_ARGUMENT')
      flags.set(flag, value)
    }
    if ((['settings.mesh.configure', 'mesh.link'].includes(method) || isMeshGroupMethod(method) && method !== 'mesh.group.inspect') && !flags.has('--input')) throw new AgentMuxError('Use --input with the complete original Mesh request.', 'INVALID_CLI_ARGUMENT')
    const input = parseMeshNetworkParams(method, flags.has('--input') ? await readControlJsonInput(flags.get('--input')!, 'Original Mesh request') : {})
    if (flags.has('--host') !== flags.has('--expected-runtime') || input.target && flags.has('--host')) throw new AgentMuxError('Select the Mesh owner with both Host and Runtime once, in flags or JSON.', 'INVALID_CLI_ARGUMENT')
    if (flags.has('--host')) input.target = { hostId: flags.get('--host')!, expectedRuntimeId: flags.get('--expected-runtime')! }
    if (flags.has('--domain')) {
      if ('domain' in input) throw new AgentMuxError('Select the Mesh domain once, in flags or JSON.', 'INVALID_CLI_ARGUMENT')
      Object.assign(input, { domain: flags.get('--domain') })
    }
    if (flags.has('--operation-id')) {
      if (method !== 'settings.mesh.inspect' || 'operationId' in input) throw new AgentMuxError('Select the original Mesh operation once, in flags or JSON.', 'INVALID_CLI_ARGUMENT')
      Object.assign(input, { operationId: flags.get('--operation-id') })
    }
    if (flags.has('--peer')) {
      if ('peerId' in input) throw new AgentMuxError('Select the Mesh peer once, in flags or JSON.', 'INVALID_CLI_ARGUMENT')
      Object.assign(input, { peerId: flags.get('--peer') })
    }
    if (flags.has('--device-access')) {
      if ('deviceAccess' in input) throw new AgentMuxError('Select device access candidates once, in flags or JSON.', 'INVALID_CLI_ARGUMENT')
      Object.assign(input, { deviceAccess: true })
    }
    return parseMeshNetworkParams(method as MeshNetworkMethod, input) as unknown as Record<string, unknown>
  },
}))

const settingsInspect = meshCommands.find(command => command.method === 'settings.mesh.inspect')!
export const MESH_NETWORK_CLI_COMMANDS: readonly AgentMuxCliCommand[] = [
  ...meshCommands,
  { ...settingsInspect, method: 'mesh.code', rpcMethod: settingsInspect.method, summary: 'Copy this Core’s public network pairing code.',
    details: 'Read the selected operator Core’s saved network name, peer identity and advertised addresses. Share result.code with a device joining this network.' },
  { method: 'mesh.code.read', local: true, usage: 'CODE', positionalData: 1, summary: 'Preview a Mesh pairing code offline.',
    details: 'Show the network name, peer identity and advertised addresses before adding the peer.',
    parse: async args => {
      if (args.length !== 1 || !args[0]?.startsWith('amux-mesh:')) throw new AgentMuxError('Use mesh code read CODE with a complete Mesh pairing code.', 'INVALID_CLI_ARGUMENT')
      return { code: args[0] }
    } }
]
