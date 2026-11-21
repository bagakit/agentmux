import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { antigravityAcpTranscriptPath } from '@agentmux/providers/antigravity/native-session'
import { antigravityAcp, acceptsAntigravityV1VersionTwo, isAntigravityQuestionToolCall } from '@agentmux/providers/antigravity/provider'
import type { AcpActorPlan } from '@agentmux/providers/acp/acp-actor'
import { acpActor } from './acp-owner.js'

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const plan = JSON.parse(process.argv[2]!) as AcpActorPlan
    const invocation = antigravityAcp.launch(plan.args, {})
    Object.assign(process.env, invocation.env)
    process.exitCode = await acpActor.run({ ...plan, args: invocation.args }, {
      acceptsV1VersionTwo: acceptsAntigravityV1VersionTwo,
      isQuestionToolCall: isAntigravityQuestionToolCall,
      observePostTurnActivity: true,
      observePromptEnds: true,
      locateTranscript: sessionId => antigravityAcpTranscriptPath(homedir(), plan.args, sessionId)
    })
  } catch { process.exitCode = 1 }
}
