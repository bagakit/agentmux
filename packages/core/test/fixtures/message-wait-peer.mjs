// A second journal owner with no shared observer map or in-process queue lock.
import { DurableAgentMuxMessageQueue } from '../../dist/agent-global-message-queue.js'

const [path, serialized] = process.argv.slice(2)
const queue = new DurableAgentMuxMessageQueue(path)
const ref = JSON.parse(serialized)
const receipt = await queue.stopInputWaiting(ref, 'peer-stop', false)
if (receipt.outcome !== 'stopped-before-dispatch') throw new Error('Expected a pre-dispatch stop')
const next = await queue.reenableInputWaiting(ref)
process.stdout.write(JSON.stringify(next))
