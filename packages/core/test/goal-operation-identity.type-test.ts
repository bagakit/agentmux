import type { AgentMuxRpcParams } from '../src/public-rpc.js'
import type { GoalVerificationTarget } from '@agentmux/demand/discussion'

type Discuss = AgentMuxRpcParams<'goal.discuss'>
type Accept = AgentMuxRpcParams<'goal.accept'>
type Assert<T extends true> = T
type Fits<T, Request> = T extends Request ? true : false
type Check = { goalId: string; mode: 'grounding' }
type Closeout = { goalId: string; mode: 'closeout'; expectedCloseoutBasis: string }
type Review = { goalId: string; expectedAlignmentRevision: number; expectedSubmissionId: string; acceptGaps: false }
type Receipt = { operationId: string }

export type GoalOperationIdentity = [
  Assert<Fits<Check, Discuss>>,
  Assert<Fits<Check & { verificationTarget: GoalVerificationTarget } & Receipt, Discuss>>,
  Assert<Fits<Check & { verificationTarget: GoalVerificationTarget }, Discuss> extends false ? true : false>,
  Assert<Fits<Closeout & Receipt, Discuss>>,
  Assert<Fits<Closeout, Discuss> extends false ? true : false>,
  Assert<Fits<Review, Accept>>,
  Assert<Fits<Review & { finish: true; expectedWorkRound: number } & Receipt, Accept>>,
  Assert<Fits<Review & { finish: true; expectedWorkRound: number }, Accept> extends false ? true : false>,
  Assert<Fits<Review & { finish: true } & Receipt, Accept> extends false ? true : false>,
  Assert<Fits<Review & { expectedWorkRound: number }, Accept> extends false ? true : false>
]
