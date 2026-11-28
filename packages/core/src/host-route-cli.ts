import { expandCliOptionAssignments } from './cli-option-assignments.js'
import { AgentMuxError } from './errors.js'
import type { AgentMuxCliCommand } from './agentmux-cli-commands.js'
import { parseHostRouteParams } from './host-route.js'
import { readControlJsonInput } from './cli-json-input.js'

const ROUTE_IDENTITY = 'Route IDs and edges belong to their original Core. Use exact Runtime and key pins. A configured connection grants no transit permission.'
const ROUTE_ACCESS = 'Each receiver must approve the immediate delegator, original actor, destination and exact method. runtime.invoke requires an allowed inner method. Never supply credentials, a principal or an arbitrary endpoint.'
const ROUTE_REQUEST = 'JSON {routeId,adoptedRoute,requestId,call:{method,params,runtimeFence?,workfaceAccess?},expectedActor?}. Copy the exact route from route choices. Keep business operation IDs in params. The requestId only correlates replies. ' + ROUTE_ACCESS
const ROUTE_HELP = {
  'route.identity': ROUTE_IDENTITY,
  'route.inspect': 'Read back the original configuration, revision and operationId. Only configure can acknowledge the durability of its own save. ' + ROUTE_IDENTITY,
  'route.edges': ROUTE_IDENTITY,
  'route.edge.inspect': 'Select the exact edgeId from route edges. ' + ROUTE_IDENTITY,
  'route.choices': 'Use the saved agentTarget for route executors and the unchanged adoptedRoute for call or watch. ' + ROUTE_IDENTITY,
  'route.executors': 'JSON {agentTarget:{hostId,runtimeId,adoptedRoute},executorId?,refresh?,view?}. Copy agentTarget from route choices. refresh defaults to false. Set view to "outpost" for declared Agent adapters. ' + ROUTE_ACCESS,
  'route.configure': 'JSON {expectedRevision,operationId,configuration:{routes,grants,relayEdges?}}. Read the current revision and complete arrays with route inspect. Preserve unchanged entries. After an unknown reply, inspect the same original owner and operationId without replaying the save. ' + ROUTE_ACCESS,
  'route.call': ROUTE_REQUEST + ' Keep unknown operations and inspect the original owner. Never replay, reroute or substitute a new Session.',
  'route.watch': ROUTE_REQUEST + ' Select a streaming method. Reader cancellation or revocation does not stop an admitted operation or a healthy Run.'
}

/** Business configuration and exact-call consumers; receive/endorsement is an SDK carrier. */
export const HOST_ROUTE_CLI_COMMANDS: readonly AgentMuxCliCommand[] = (['route.identity', 'route.inspect', 'route.edges', 'route.edge.inspect', 'route.choices', 'route.executors', 'route.configure', 'route.call', 'route.watch'] as const).map(method => ({
  method, usage: method === 'route.identity' || method === 'route.inspect' || method === 'route.edges' || method === 'route.choices' ? '' : method === 'route.edge.inspect' ? '--edge EDGE' : '--input FILE|-',
  summary: method === 'route.identity' ? 'Read this actual Core route signing identity.' : method === 'route.inspect' ? 'Read this Core configured routes, receiver grants and observed original save operation.' : method === 'route.edges' ? 'List this original owner\'s safe saved outgoing edges and actual source-qualified actor; no connections or writes.' : method === 'route.edge.inspect' ? 'Observe one exact saved edge\'s peer signing identity without trusting it or saving a route.' : method === 'route.choices' ? 'Read safe saved routes with original Agent targets; no receiver grants, discovery or writes.' : method === 'route.executors' ? 'Read the adopted target\'s Executor inventory as the current viewer. Launch checks project permissions and native tools.' : method === 'route.configure' ? 'Explicitly save original route/receiver policy with exact revision and operation ID; user/device only.' : method === 'route.call' ? 'Call one finite original method over an explicitly adopted configured chain; never retries.' : 'Observe one original method over its explicitly adopted configured chain.',
  ...(method === 'route.watch' ? { stream: true } : {}),
  details: ROUTE_HELP[method],
  parse: async args => {
    args = expandCliOptionAssignments(args)
    if (method === 'route.edge.inspect') {
      if (args.length !== 2 || args[0] !== '--edge') throw new AgentMuxError('Use route edge inspect --edge EDGE; read --help.', 'INVALID_CLI_ARGUMENT')
      return parseHostRouteParams(method, { edgeId: args[1] })
    }
    const read = method === 'route.identity' || method === 'route.inspect' || method === 'route.edges' || method === 'route.choices'
    if (read ? args.length !== 0 : args.length !== 2 || args[0] !== '--input') throw new AgentMuxError('Use the exact route command arguments; read --help.', 'INVALID_CLI_ARGUMENT')
    return parseHostRouteParams(method, read ? {} : await readControlJsonInput(args[1]!, 'Original route request')) as Record<string, unknown>
  },
}))
