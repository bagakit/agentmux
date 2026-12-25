import { z } from 'zod'
import type { WorkspaceLayout, WorkbenchViewLayout } from '@agentmux/layout'
import { desktopMainSurfaceSchema, desktopObservationSchema, surveySelectionSchema } from './desktop-focus-observation.ts'
import { parseSurveyOrganization, parseSurveyPinnedReferences } from '@agentmux/core/control'

const id = z.string().min(1)
const nullableId = id.nullable()
const contentDigest = z.string().regex(/^[a-f0-9]{64}$/u)
const spatialRevision = z.number().int().positive().nullable()
const workbenchUserStateReceipt = z.object({ path: id, contentDigest, sizeBytes: z.number().int().nonnegative(),
  diskDurability: z.literal('confirmed'), confirmedAt: z.number().finite().nonnegative() }).strict()
const workbenchUserStateObservation = z.object({ path: id, availability: z.enum(['present', 'missing', 'unconfirmed']),
  contentDigest: contentDigest.nullable(), sizeBytes: z.number().int().nonnegative().nullable(),
  diskDurability: z.enum(['confirmed', 'unconfirmed']), confirmedAt: z.number().finite().nonnegative().nullable(),
  lastConfirmedWrite: workbenchUserStateReceipt.nullable(),
  lastFailure: z.object({ operation: z.enum(['read', 'write']), phase: z.enum(['request', 'before-replace', 'after-replace']).nullable(),
    code: z.string().max(128).nullable(), observedAt: z.number().finite().nonnegative() }).strict().nullable()
}).strict()
const run = z.object({ runId: id }).strict()
const control = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('agent'), hostId: id, agentSessionId: id, run }).strict(),
  z.object({ kind: z.literal('terminal'), hostId: id, runId: id, run }).strict()
])
// The public layout trees share their algebra; only leaf identity differs.
function layoutTree(key: 'groupId' | 'regionId'): z.ZodType {
  const leaf = z.object({ type: z.literal('leaf'), [key]: id }).strict()
  const node: z.ZodType = z.lazy(() => z.union([leaf, z.object({
    type: z.literal('split'), direction: z.enum(['horizontal', 'vertical']),
    ratio: z.number().finite().gt(0).lt(1), first: node, second: node
  }).strict()]))
  return node
}
const regionTree = layoutTree('regionId') as z.ZodType<WorkbenchViewLayout['root']>
const groupTree = layoutTree('groupId') as z.ZodType<WorkspaceLayout['root']>
const regionBase = { regionId: id, workspaceId: id }
const sessionRegion = { ...regionBase, sessionId: id, phase: z.enum(['launching', 'attached']), control: control.nullable(), processState: z.enum(['running', 'exited', 'interrupted']).nullable() }
const branchComparison = z.object({
  snapshot: z.object({ hostId: id, repoPath: id, mode: z.enum(['two-point', 'merge-base']), baseBranch: id,
    targetBranch: id, baseOid: id, targetOid: id, comparisonBaseOid: id }).strict(),
  file: z.object({ path: id, origPath: nullableId }).strict()
}).strict()
const commitComparison = z.object({
  kind: z.literal('commit'),
  snapshot: z.object({ hostId: id, repoPath: id, commitOid: id, parentOid: nullableId }).strict(),
  file: z.object({ path: id, origPath: nullableId }).strict()
}).strict()
const comparison = z.union([branchComparison, commitComparison])
const region = z.discriminatedUnion('kind', [
  z.object({ ...sessionRegion, kind: z.literal('agent') }).strict(),
  z.object({ ...sessionRegion, kind: z.literal('terminal') }).strict(),
  z.object({ ...regionBase, kind: z.literal('launcher') }).strict(),
  z.object({ ...regionBase, kind: z.literal('file'), path: id }).strict(),
  z.object({ ...regionBase, kind: z.literal('git'), scope: z.object({ hostId: id, repoPath: id, workspacePath: id }).strict(),
    selection: z.object({ commitOid: id, parentOid: nullableId }).strict().nullable() }).strict(),
  z.object({ ...regionBase, kind: z.literal('git-diff'), comparison }).strict(),
  z.object({ ...regionBase, kind: z.literal('browser'), browserId: id, url: z.string(), title: z.string(),
    profileId: z.string().nullable(), mode: z.enum(['normal', 'private']).optional(), navigationId: id.nullable(),
    nativeOwner: z.literal('unconfirmed').optional(), error: z.string().nullable(), loading: z.boolean() }).strict()
    .refine(region => (region.nativeOwner === 'unconfirmed') === (region.navigationId === null), 'An unconfirmed Browser owner has no confirmed navigation identity.')
])
/** Exact stored client preferences; catalog availability never filters this observation. */
const survey = z.object({
  collectedZoneIds: z.array(id).refine(ids => new Set(ids).size === ids.length, 'Survey membership contains duplicate Zone IDs.'),
  pageReferences:z.array(z.object({regionId:id,browserId:id}).strict()),
  pinIssue: z.string().optional(),
  pinnedReferences: z.unknown().optional().transform((value, context) => {
    if (value === undefined) return undefined
    try { return parseSurveyPinnedReferences(value, 'CONTROL_PROTOCOL_ERROR') }
    catch (error) { context.addIssue({ code: 'custom', message: error instanceof Error ? error.message : 'Invalid Survey pins.' }); return z.NEVER }
  }),
  organization: z.unknown().transform((value, context) => {
    try { return parseSurveyOrganization(value, 'CONTROL_PROTOCOL_ERROR') }
    catch (error) { context.addIssue({ code: 'custom', message: error instanceof Error ? error.message : 'Invalid Survey organization.' }); return z.NEVER }
  }),
  selection: surveySelectionSchema
}).strict()
const sourceTabProjection = z.object({
  tabId: id, workspaceId: id,
  source: z.object({ runtimeId: id, ownerInstanceId: id, spaceId: id, zoneId: id, workspaceId: id, tabId: id,
    revision: z.number().int().nonnegative() }).strict(),
  regions: z.array(z.object({ regionId: id, sourceRegionId: id }).strict()).nonempty()
}).strict()
export const desktopWorkbenchObservationSchema = z.object({
  loading: z.boolean(),
  startupProgress: z.union([
    z.object({ step: z.enum(['saved-workspace', 'runtime', 'layout']) }).strict(),
    z.object({ step: z.enum(['sessions', 'browsers']), current: z.number().int().nonnegative(), total: z.number().int().nonnegative() }).strict()
  ]),
  startupAgentAvailability: z.object({ hostId: id, current: z.number().int().nonnegative(),
    total: z.number().int().nonnegative().nullable(), pending: z.boolean() }).strict().nullable().optional(),
  activeWorkspaceId: nullableId, mainSurface: desktopMainSurfaceSchema,
  focus: z.object({ executionSessionId: nullableId, pmoSessionId: nullableId }).strict(),
  // Older producers do not observe these preferences. Absence remains unknown, never an empty list.
  survey: survey.optional(),
  // Missing older facts stay unknown; observation never flushes or manufactures an ACK.
  persistence: z.object({ userStatePending: z.boolean(), userStateContentDigest: contentDigest.nullable(),
    // Save stall facts; absent from older producers, where they remain unknown.
    spatial: z.object({ revision: spatialRevision, aligned: z.boolean(),
      pendingSince: z.number().int().nonnegative().nullable().optional(), lastConfirmedAt: z.number().int().nonnegative().nullable().optional(),
      stalled: z.boolean().optional(), lastFailureCode: z.string().max(128).nullable().optional(),
      conflicts: z.number().int().nonnegative().optional() }).strict() }).strict().optional(),
  desktop: desktopObservationSchema,
  // Client-private source display, separate from the answering Core's local selection.
  // Missing on older producers means unknown; DOM input facts confer no Session authority.
  mountedSpace: z.object({
    target: z.object({ hostId: id, reference: z.object({ runtimeId: id, spaceId: id }).strict() }).strict().nullable(),
    selection: z.object({ groupId: id, tabId: id, regionId: id }).strict().nullable(),
    presentation: z.enum(['visible', 'hidden', 'pending', 'unknown']),
    input: z.object({ kind: z.enum(['textarea', 'input', 'content-editable', 'other', 'none', 'unknown']),
      connected: z.boolean().optional(), visible: z.boolean().optional(), inert: z.boolean().optional() }).strict()
  }).strict().nullable().optional(),
  // Absence from older producers or from the confirmed set supplies no Source authority.
  sourceTabProjections: z.array(sourceTabProjection).optional(),
  tabs: z.array(z.object({ id, workspaceId: id, topicId: id.optional(), titleRegionId: id, name: z.string().optional(),
    layout: z.object({ root: regionTree, activeRegionId: id }).strict(), regions: z.array(region) }).strict()),
  layouts: z.record(z.string(), z.object({ root: groupTree, activeGroupId: id, groups: z.array(z.object({
    id, activeTabId: nullableId, tabOrder: z.array(id), recentTabIds: z.array(id)
  }).strict()) }).strict())
}).strict()
export const desktopPackageIdentitySchema = z.object({
  schema: z.literal('agentmux.package-identity.v1'), sourceCommit: id, sourceTree: id,
  appVersion: id, platform: id, arch: id
}).strict()
export const desktopLoadedRendererSchema = z.object({
  kind: z.enum(['bundled', 'staged']), id: z.string().regex(/^[a-f0-9]{64}$/),
  identity: z.object({ shell: id, ctxmux: id }).strict()
}).strict()
export const desktopWorkbenchStorageObservationSchema = z.object({
  userState: workbenchUserStateObservation.optional(), spatialRevision: spatialRevision.optional(),
  // Retain older raw observations for inspection only. These are never save evidence.
  userData: id.optional(), sessionData: id.optional(), directory: nullableId.optional(),
  localStorage: z.enum(['present', 'missing', 'unconfirmed']).optional(), detail: z.string().nullable().optional()
}).strict()
export const desktopClientObservationSchema = z.object({
  schema: z.literal('agentmux.desktop-client-observation.v1'),
  main: z.object({ pid: z.number().int().positive(), package: desktopPackageIdentitySchema.nullable(),
    renderer: desktopLoadedRendererSchema,
    // Omitted means unobserved. Null means Main observed a conflicting Browser binding.
    browserRestoreDigests: z.record(id, contentDigest.nullable()).optional(),
    // An absent observation is unknown. It never selects a guessed or configured fallback root.
    storage: desktopWorkbenchStorageObservationSchema.optional(),
    runtimes: z.array(z.object({ hostId: id, identity: z.object({ hostId: id, buildIdentity: id,
      protocolVersion: z.number().int().positive(), processId: z.number().int().positive().nullable(), instanceId: id,
      ownership: z.enum(['owned', 'unverified']).optional() }).strict() }).strict()) }).strict(),
  workbench: desktopWorkbenchObservationSchema
}).strict()
export type DesktopPackageIdentity = z.infer<typeof desktopPackageIdentitySchema>
export type DesktopLoadedRenderer = z.infer<typeof desktopLoadedRendererSchema>
/** Loaded artifact facts only; no workbench, filesystem or serving Runtime observation. */
export type DesktopLoadedIdentity = {
  /** Electron's running App version, including when no build stamp is available. */
  appVersion?: string
  package: DesktopPackageIdentity | null
  renderer: DesktopLoadedRenderer | null
}
export type DesktopWorkbenchObservation = z.infer<typeof desktopWorkbenchObservationSchema>
export type DesktopWorkbenchStorageObservation = z.infer<typeof desktopWorkbenchStorageObservationSchema>
export type DesktopClientObservation = z.infer<typeof desktopClientObservationSchema>

/** The current Control owner's strict public observation; never fills missing facts. */
export function parseDesktopClientObservation(value: unknown): DesktopClientObservation {
  return desktopClientObservationSchema.parse(value)
}

// Auxiliary payloads are observations, not installation or Run-preservation authority.
// Retain them verbatim; all facts used by the installer keep their original strict schema.
const desktopInstallObservationSchema = desktopClientObservationSchema.extend({
  workbench: desktopWorkbenchObservationSchema.extend({ startupAgentAvailability: z.unknown().optional(), desktop: z.unknown(),
    // A producer may observe the Survey without observing its page references yet.
    // Keep that subfield absent; provided references and all other Survey facts stay strict.
    survey: survey.extend({ pageReferences: survey.shape.pageReferences.optional() }).optional() })
})
export function parseDesktopClientObservationForInstall(value: unknown) {
  return desktopInstallObservationSchema.parse(value)
}
