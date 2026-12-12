import { AgentMuxError } from './errors.js'
import type { AgentProviderId, RiskTier } from './types.js'

/**
 * Sealed Launch-Option Capabilities.
 *
 * A launch option is a choice a Provider offers ONCE, at spawn — never a live switch, because AgentMux
 * drives every agent as a real CLI process through a PTY and the only honest seam to alter model or
 * permission posture is the argv the process is launched with. The contract is split into the two halves
 * a PTY runtime can honor:
 *
 *   - the DESCRIBE half ({@link LaunchOption} / {@link LaunchOptionChoice}) is pure serializable data. It
 *     crosses IPC so the renderer can render a control from the declaration alone, with zero knowledge of
 *     the provider it came from.
 *   - the CONTRIBUTE half is the `argv` carried on each {@link LaunchOptionChoiceDeclaration}. It never
 *     crosses IPC; {@link resolveLaunchOptionArgv} runs core-side at spawn, turning the choice ids the UI
 *     sent back into the exact argv used to build the launch.
 *
 * One {@link LaunchOptionDeclaration} is the single source of truth for BOTH halves, so the label the UI
 * shows and the argv used at launch can never drift. A Provider that declares no option contributes
 * nothing and the renderer, reading an empty {@link LaunchOption} array, renders no control — absence
 * hides, it never disables-with-tooltip. Adding an option to a Provider later requires no renderer change.
 */

/**
 * DESCRIBE half: one selectable value of an option. Pure data — this is exactly what crosses IPC and what
 * the renderer renders. It deliberately carries no argv; the launch contribution lives core-side.
 */
export type LaunchOptionChoice = {
  id: string
  label: string
  description?: string
  /** Danger ranking a renderer surfaces as a restrained dot. The shared {@link RiskTier} — a launch
   * choice, a permission row, and a posture mode that read as equally dangerous carry the same token. */
  tier?: RiskTier
}

/**
 * DESCRIBE half: a control the renderer draws for a Provider. No choice is pre-selected — the renderer
 * starts every option unset, so nothing is contributed and the Provider's own default is left untouched
 * until the user picks.
 */
export type LaunchOption = {
  id: string
  label: string
  description?: string
  choices: LaunchOptionChoice[]
}

/**
 * SSOT declaration: a {@link LaunchOptionChoice} fused with the argv it contributes at launch. Providers
 * declare these; {@link describeLaunchOptions} projects out the DESCRIBE half for IPC and
 * {@link resolveLaunchOptionArgv} reads the argv half core-side.
 */
export type LaunchOptionChoiceDeclaration = LaunchOptionChoice & {
  /** Provider-confirmed unrestricted posture; never inferred from labels or risk tiers. */
  readonly unrestricted?: true
  readonly argv: readonly string[]
}

/** The Provider decides whether the next argument is data, even if it looks like a switch. */
export type TakesLaunchValue = (token: string, next: string) => boolean

/** SSOT declaration: an option fused with every choice's argv contribution. */
export type LaunchOptionDeclaration = {
  /** Native aliases absent from the choice argv; only needed to replace conflicting authored arguments. */
  readonly argumentAliases?: readonly { readonly flag: string; readonly arity: 0 | 1 }[]
  id: string
  label: string
  description?: string
  readonly choices: readonly LaunchOptionChoiceDeclaration[]
}

/** UI → core: the choice id picked for each option id the renderer rendered. */
export type LaunchOptionSelection = Readonly<Record<string, string>>

/**
 * Canonicalize a caller-supplied selection for the launch path and for persistence. Every entry must be
 * a non-empty string keyed by a non-empty option id; the whole selection is fail-closed rejected
 * otherwise, so a malformed posture never reaches a spawn. A selection that names nothing (absent or
 * empty) resolves to `undefined` — an un-narrowed create contributes no argv and stores no field, so it
 * resumes on the Provider's own default rather than a fabricated empty one.
 */
export function normalizeLaunchOptionSelection(value: unknown): LaunchOptionSelection | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AgentMuxError('Launch option selection must be an object.', 'INVALID_LAUNCH_OPTION_SELECTION')
  }
  const selection: Record<string, string> = {}
  for (const [optionId, choiceId] of Object.entries(value as Record<string, unknown>)) {
    if (!optionId.trim() || typeof choiceId !== 'string' || !choiceId.trim()) {
      throw new AgentMuxError(
        'Launch option selection entries must be non-empty option and choice ids.',
        'INVALID_LAUNCH_OPTION_SELECTION'
      )
    }
    selection[optionId] = choiceId
  }
  return Object.keys(selection).length > 0 ? selection : undefined
}

/**
 * Fail closed on a malformed declaration so a Provider can never ship an option the UI cannot render or
 * the resolver cannot honor. Called once, when a Provider is defined.
 */
export function validateLaunchOptionDeclarations(
  providerId: AgentProviderId,
  declarations: readonly LaunchOptionDeclaration[]
): void {
  const seenOptionIds = new Set<string>()
  for (const option of declarations) {
    if (!option.id.trim() || !option.label.trim()) {
      throw new AgentMuxError(
        `Launch option on provider ${providerId} must carry a non-empty id and label.`,
        'INVALID_LAUNCH_OPTION'
      )
    }
    if (seenOptionIds.has(option.id)) {
      throw new AgentMuxError(
        `Duplicate launch option id '${option.id}' on provider ${providerId}.`,
        'INVALID_LAUNCH_OPTION'
      )
    }
    seenOptionIds.add(option.id)
    if (option.choices.length === 0) {
      throw new AgentMuxError(
        `Launch option '${option.id}' on provider ${providerId} must declare at least one choice.`,
        'INVALID_LAUNCH_OPTION'
      )
    }
    if (option.choices.filter(choice => choice.unrestricted === true).length > 1 ||
        option.argumentAliases?.some(alias => !/^--?[^\s=]+$/.test(alias.flag) || ![0, 1].includes(alias.arity))) {
      throw new AgentMuxError(`Launch option '${option.id}' on provider ${providerId} has an ambiguous unrestricted contribution.`, 'INVALID_LAUNCH_OPTION')
    }
    const seenChoiceIds = new Set<string>()
    for (const choice of option.choices) {
      if (!choice.id.trim() || !choice.label.trim()) {
        throw new AgentMuxError(
          `Choice on launch option '${option.id}' (provider ${providerId}) must carry a non-empty id and label.`,
          'INVALID_LAUNCH_OPTION'
        )
      }
      if (seenChoiceIds.has(choice.id)) {
        throw new AgentMuxError(
          `Duplicate choice id '${choice.id}' on launch option '${option.id}' (provider ${providerId}).`,
          'INVALID_LAUNCH_OPTION'
        )
      }
      seenChoiceIds.add(choice.id)
    }
  }
}

/** Project the DESCRIBE half out of the SSOT declarations — the pure data that crosses IPC. */
export function describeLaunchOptions(
  declarations: readonly LaunchOptionDeclaration[]
): LaunchOption[] {
  return declarations.map((option) => ({
    id: option.id,
    label: option.label,
    ...(option.description === undefined ? {} : { description: option.description }),
    choices: option.choices.map((choice) => ({
      id: choice.id,
      label: choice.label,
      ...(choice.description === undefined ? {} : { description: choice.description }),
      ...(choice.tier === undefined ? {} : { tier: choice.tier })
    }))
  }))
}

/** Deep clone the DESCRIBE half so a catalog copy shares no mutable structure with a Provider. */
export function cloneLaunchOptions(options: readonly LaunchOption[]): LaunchOption[] {
  return options.map((option) => ({
    ...option,
    choices: option.choices.map((choice) => ({ ...choice }))
  }))
}

/**
 * CONTRIBUTE half: turn a Provider's declarations plus the choice ids the UI sent back into the argv
 * used to build a launch. Argv order follows declaration order, so composing two options is
 * deterministic regardless of how the renderer serialized the selection. Fails closed — an option id or
 * choice id the Provider does not declare throws rather than being silently ignored, so a stale or
 * tampered selection can never launch a process with a posture the Provider never offered. A Provider
 * that declares nothing, or a selection that names nothing, retains the authored args.
 */
export function resolveLaunchOptionArgv(
  providerId: AgentProviderId,
  declarations: readonly LaunchOptionDeclaration[],
  selections: LaunchOptionSelection,
  args: readonly string[] = [],
  takesLaunchValue?: TakesLaunchValue,
  firstOption = 0
): string[] {
  const declaredById = new Map(declarations.map((option) => [option.id, option]))
  for (const optionId of Object.keys(selections)) {
    if (!declaredById.has(optionId)) {
      throw new AgentMuxError(
        `Provider ${providerId} does not declare launch option '${optionId}'.`,
        'UNKNOWN_LAUNCH_OPTION'
      )
    }
  }
  const selected: { option: LaunchOptionDeclaration; choice: LaunchOptionChoiceDeclaration }[] = []
  for (const option of declarations) {
    const choiceId = selections[option.id]
    if (choiceId === undefined) continue
    const choice = option.choices.find((candidate) => candidate.id === choiceId)
    if (!choice) {
      throw new AgentMuxError(
        `Launch option '${option.id}' on provider ${providerId} has no choice '${choiceId}'.`,
        'UNKNOWN_LAUNCH_OPTION_CHOICE'
      )
    }
    selected.push({ option, choice })
  }
  return applyLaunchOptionArgs(args, selected, takesLaunchValue, firstOption)
}

/** Apply only explicitly declared unrestricted choices to a future launch's authored args. */
export function withUnrestrictedLaunchOptionArgs(
  declarations: readonly LaunchOptionDeclaration[], args: readonly string[], takesLaunchValue?: TakesLaunchValue, firstOption = 0
): string[] | null {
  const selected = declarations.flatMap(option => {
    const choice = option.choices.find(value => value.unrestricted === true)
    return choice ? [{ option, choice }] : []
  })
  return selected.length ? applyLaunchOptionArgs(args, selected, takesLaunchValue, firstOption) : null
}

function applyLaunchOptionArgs(
  args: readonly string[], selected: readonly { option: LaunchOptionDeclaration; choice: LaunchOptionChoiceDeclaration }[],
  takesLaunchValue: TakesLaunchValue | undefined, firstOption: number
): string[] {
  if (!selected.length) return [...args]
  const replaced = new Map<string, number>()
  for (const { option } of selected) {
    // Every regular spelling and value arity already belongs to the existing choice argv.
    for (const choice of option.choices) for (let index = 0; index < choice.argv.length; index++) {
      const flag = choice.argv[index]!
      if (!flag.startsWith('-')) continue
      const arity = index + 1 < choice.argv.length && !choice.argv[index + 1]!.startsWith('-') ? 1 : 0
      replaced.set(flag, arity)
      index += arity
    }
    for (const alias of option.argumentAliases ?? []) replaced.set(alias.flag, alias.arity)
  }
  const contribution = selected.flatMap(({ choice }) => [...choice.argv])
  const result = args.slice(0, firstOption)
  for (let index = result.length; index < args.length; index++) {
    const token = args[index]!
    if (token === '--') return [...result, ...contribution, ...args.slice(index)]
    const flag = token.split('=', 1)[0]!
    const short = flag.slice(0, 2)
    // Native value-taking short aliases also accept an attached value, such as -sread-only.
    if (/^-[^-].+/.test(flag) && replaced.get(short) === 1) continue
    const arity = replaced.get(flag)
    const next = args[index + 1]
    if (arity === undefined) result.push(token)
    if (next !== undefined && (takesLaunchValue?.(token, next) ??
      (arity === 1 && !token.includes('=') && !next.startsWith('-')))) {
      if (arity === undefined) result.push(next)
      index++
    }
  }
  return [...result, ...contribution]
}
