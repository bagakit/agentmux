import { AutohandIcon, KiloIcon } from '../assets/agent-icons/monochrome.js'
import {
  BUILT_IN_AGENT_PROVIDER_IDS,
  builtInAgentProviderLabel,
  type AgentProviderId,
  type BuiltInAgentProviderId
} from '@agentmux/core/provider-id'
import { SemanticIcon } from '../theme/icons.js'
import type { SemanticIconId } from '../theme/icon-catalog.js'
import type { ReactNode } from 'react'
const agentIcon = (file: string, source: string) => ({ source, resource: '@agentmux/client-ui/agent-icons/' + file })
// Keep asset references static for both bundlers and the static projection. See agent-icons/NOTICE.md.
const artwork: Readonly<Partial<Record<BuiltInAgentProviderId, ReturnType<typeof agentIcon>>>> = {
  'amp': agentIcon('amp.png', new URL('../../src/assets/agent-icons/amp.png', import.meta.url).href),
  'antigravity': agentIcon('antigravity.png', new URL('../../src/assets/agent-icons/antigravity.png', import.meta.url).href),
  'auggie': agentIcon('auggie.png', new URL('../../src/assets/agent-icons/auggie.png', import.meta.url).href),
  'cline': agentIcon('cline.png', new URL('../../src/assets/agent-icons/cline.png', import.meta.url).href),
  'codebuddy': agentIcon('codebuddy.png', new URL('../../src/assets/agent-icons/codebuddy.png', import.meta.url).href),
  'cursor': agentIcon('cursor.png', new URL('../../src/assets/agent-icons/cursor.png', import.meta.url).href),
  'devin': agentIcon('devin.png', new URL('../../src/assets/agent-icons/devin.png', import.meta.url).href),
  'dsh': agentIcon('dsh.png', new URL('../../src/assets/agent-icons/dsh.png', import.meta.url).href),
  'gemini': agentIcon('gemini.png', new URL('../../src/assets/agent-icons/gemini.png', import.meta.url).href),
  'goose': agentIcon('goose.png', new URL('../../src/assets/agent-icons/goose.png', import.meta.url).href),
  'grok': agentIcon('grok.png', new URL('../../src/assets/agent-icons/grok.png', import.meta.url).href),
  'hermes': agentIcon('hermes.png', new URL('../../src/assets/agent-icons/hermes.png', import.meta.url).href),
  'kiro': agentIcon('kiro.png', new URL('../../src/assets/agent-icons/kiro.png', import.meta.url).href),
  'mimo-code': agentIcon('mimo-code.png', new URL('../../src/assets/agent-icons/mimo-code.png', import.meta.url).href),
  'minimax-code': agentIcon('minimax-code.png', new URL('../../src/assets/agent-icons/minimax-code.png', import.meta.url).href),
  'mistral-vibe': agentIcon('mistral-vibe.png', new URL('../../src/assets/agent-icons/mistral-vibe.png', import.meta.url).href),
  'muse': agentIcon('muse.png', new URL('../../src/assets/agent-icons/muse.png', import.meta.url).href),
  'omp': agentIcon('omp.png', new URL('../../src/assets/agent-icons/omp.png', import.meta.url).href),
  'qoder': agentIcon('qoder.png', new URL('../../src/assets/agent-icons/qoder.png', import.meta.url).href),
  'qwen-code': agentIcon('qwen-code.png', new URL('../../src/assets/agent-icons/qwen-code.png', import.meta.url).href),
  'traex': agentIcon('traex.png', new URL('../../src/assets/agent-icons/traex.png', import.meta.url).href)
}

/**
 * 展示名。取值层在 Core 的 node-free `agent-provider-id.ts`（那张表由
 * `provider-conformance.test.ts` 逐 id 双向钉在各 catalog 的 label 上）。
 *
 * 这里刻意只保留这个名字、不保留一份表：此前 Desktop、主进程默认表与 Web 预览各有一份取值，
 * 前两份靠手抄恰好一致，预览那份是算的且对 `traex` / `opencode` 两家算错。而当时的守卫只断言
 * `agentProviderLabel(id) !== id`——判据比缺陷粗一档，`Traex` 也满足它。
 */
export const agentProviderLabel = builtInAgentProviderLabel

function FxIcon({ size }: { size: number }) {
  // Official monochrome glyph from https://fx.sh/
  return (
    <svg fill="currentColor" height={size} width={size} viewBox="166.241 0 155.861 156" xmlns="http://www.w3.org/2000/svg">
      <path d="M237.89 0C243.18 0 249.38 1.42 253.03 3.07L255.09 4.01L250.08 18.63L247.68 17.75C244.9 16.72 241.94 15.8 238.49 15.8C234.98 15.8 232.79 16.56 231.08 18.32C229.23 20.23 227.63 23.64 226.23 29.76L226.23 29.76L226.23 29.76L225.14 34.85H241.67L260.43 34.95L260.69 34.95L260.84 35.17L278.85 61.63L296.74 34.95H320.87L291.68 76.74L322.1 119.75H299.33L299.18 119.55L241.14 40.48L239.35 49.4H222.07L205.69 127.21C203.93 135.71 201.19 142.84 196.78 147.87C192.27 153.01 186.2 155.75 178.34 155.75C174.18 155.75 170.75 155.11 167.91 154.11L166.24 153.52V137.18L166.9 137.4L169.53 138.28C172.18 139.16 174.41 139.8 177.14 139.8C178.53 139.8 179.7 139.53 180.73 138.98C181.76 138.43 182.68 137.6 183.52 136.44C185.3 133.99 186.72 130.13 187.9 124.67L203.76 49.4H189.87L191.76 39.44L192.04 39.35L206.82 34.47L208.15 28.64C210.52 18.21 213.77 10.94 218.71 6.32C223.74 1.61 230.13 0 237.89 0ZM273.99 99.08L260.07 120.25H234.54L261 82.02L273.99 99.08Z" />
    </svg>
  )
}

function CodexIcon({ size }: { size: number }) {
  // Geometry is the OpenAI mark for Codex.
  return (
    <svg fill="currentColor" fillRule="evenodd" height={size} width={size} viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
      <path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z" />
    </svg>
  )
}

function ClaudeIcon({ size }: { size: number }) {
  // Geometry and brand fill are the Claude mark.
  return (
    <svg height={size} width={size} viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
      <path d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z" fill="#D97757" fillRule="nonzero" />
    </svg>
  )
}

function PiIcon({ size }: { size: number }) {
  // Geometry is the pi.dev mark.
  return (
    <svg height={size} width={size} viewBox="0 0 800 800" xmlns="http://www.w3.org/2000/svg">
      <path fill="currentColor" fillRule="evenodd" d="M165.29 165.29 H517.36 V400 H400 V517.36 H282.65 V634.72 H165.29 Z M282.65 282.65 V400 H400 V282.65 Z" />
      <path fill="currentColor" d="M517.36 400 H634.72 V634.72 H517.36 Z" />
    </svg>
  )
}

function KimiIcon({ size }: { size: number }) {
  // Geometry is the Moonshot Kimi mark: the wordmark glyph in currentColor plus the one #027AFF
  // brand accent dot (the mark's signature — kept as the sole color, the way ClaudeIcon keeps its
  // brand fill rather than flattening to currentColor).
  return (
    <svg height={size} width={size} viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" xmlns="http://www.w3.org/2000/svg">
      <path d="M17.962 1.844h-4.326l-3.425 7.81H5.369V1.878H1.5V22h3.87v-8.477h6.824a3.025 3.025 0 002.743-1.75V22h3.87v-8.477a3.87 3.87 0 00-3.588-3.86v-.01h-2.125a3.94 3.94 0 002.323-2.12l2.545-5.689z" />
      <path fill="#027AFF" d="M19.738 5.776c.163-.209.306-.4.457-.585.07-.087.064-.153-.004-.244-.655-.861-.717-1.817-.34-2.787.283-.73.909-1.072 1.674-1.145.477-.045.945.004 1.379.236.57.305.902.77 1.01 1.412.086.512.07 1.012-.075 1.508-.257.878-.888 1.333-1.753 1.448-.718.096-1.446.108-2.17.157-.056.004-.113 0-.178 0z" />
    </svg>
  )
}

function CopilotIcon({ size }: { size: number }) {
  // Geometry is the GitHub Copilot mark — this Provider is the `copilot` CLI (writes ~/.copilot).
  // Monochrome currentColor, matching the Codex/Pi inline style.
  return (
    <svg height={size} width={size} viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" xmlns="http://www.w3.org/2000/svg">
      <path d="M19.245 5.364c1.322 1.36 1.877 3.216 2.11 5.817.622 0 1.2.135 1.592.654l.73.964c.21.278.323.61.323.955v2.62c0 .339-.173.669-.453.868C20.239 19.602 16.157 21.5 12 21.5c-4.6 0-9.205-2.583-11.547-4.258-.28-.2-.452-.53-.453-.868v-2.62c0-.345.113-.679.321-.956l.73-.963c.392-.517.974-.654 1.593-.654l.029-.297c.25-2.446.81-4.213 2.082-5.52 2.461-2.54 5.71-2.851 7.146-2.864h.198c1.436.013 4.685.323 7.146 2.864zm-7.244 4.328c-.284 0-.613.016-.962.05-.123.447-.305.85-.57 1.108-1.05 1.023-2.316 1.18-2.994 1.18-.638 0-1.306-.13-1.851-.464-.516.165-1.012.403-1.044.996a65.882 65.882 0 00-.063 2.884l-.002.48c-.002.563-.005 1.126-.013 1.69.002.326.204.63.51.765 2.482 1.102 4.83 1.657 6.99 1.657 2.156 0 4.504-.555 6.985-1.657a.854.854 0 00.51-.766c.03-1.682.006-3.372-.076-5.053-.031-.596-.528-.83-1.046-.996-.546.333-1.212.464-1.85.464-.677 0-1.942-.157-2.993-1.18-.266-.258-.447-.661-.57-1.108-.32-.032-.64-.049-.96-.05zm-2.525 4.013c.539 0 .976.426.976.95v1.753c0 .525-.437.95-.976.95a.964.964 0 01-.976-.95v-1.752c0-.525.437-.951.976-.951zm5 0c.539 0 .976.426.976.95v1.753c0 .525-.437.95-.976.95a.964.964 0 01-.976-.95v-1.752c0-.525.437-.951.976-.951zM7.635 5.087c-1.05.102-1.935.438-2.385.906-.975 1.037-.765 3.668-.21 4.224.405.394 1.17.657 1.995.657h.09c.649-.013 1.785-.176 2.73-1.11.435-.41.705-1.433.675-2.47-.03-.834-.27-1.52-.63-1.813-.39-.336-1.275-.482-2.265-.394zm6.465.394c-.36.292-.6.98-.63 1.813-.03 1.037.24 2.06.675 2.47.968.957 2.136 1.104 2.776 1.11h.044c.825 0 1.59-.263 1.995-.657.555-.556.765-3.187-.21-4.224-.45-.468-1.335-.804-2.385-.906-.99-.088-1.875.058-2.265.394zM12 7.615c-.24 0-.525.015-.84.044.03.16.045.336.06.526l-.001.159a2.94 2.94 0 01-.014.25c.225-.022.425-.027.612-.028h.366c.187 0 .387.006.612.028-.015-.146-.015-.277-.015-.409.015-.19.03-.365.06-.526a9.29 9.29 0 00-.84-.044z" />
    </svg>
  )
}

function OpenCodeIcon({ size }: { size: number }) {
  // Geometry is the opencode mark (packages/identity): the outlined "O" in currentColor with its
  // inner block held back at reduced opacity so the two-tone depth survives while staying one color.
  return (
    <svg height={size} width={size} viewBox="0 0 512 512" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path fill="currentColor" fillOpacity="0.35" d="M320 224V352H192V224H320Z" />
      <path fill="currentColor" fillRule="evenodd" clipRule="evenodd" d="M384 416H128V96H384V416ZM320 160H192V352H320V160Z" />
    </svg>
  )
}

function DroidIcon({ size }: { size: number }) {
  // Geometry is the Factory mark (factory.ai favicon): an eight-blade pinwheel in currentColor.
  // Deliberately not a robot glyph — the neutral fallback is already a robot, so a robot mark here
  // would be indistinguishable from "unrecognized".
  return (
    <svg height={size} width={size} viewBox="0 0 508 508" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
      <path d="M321.997 150.712C321.401 150.568 320.844 150.299 320.363 149.925C319.883 149.551 319.491 149.08 319.215 148.544C318.938 148.008 318.783 147.42 318.76 146.821C318.738 146.22 318.848 145.624 319.084 145.07C327.226 125.716 330.819 110.23 325.021 103.747C309.666 86.5471 248.085 120.749 228.451 132.333C227.925 132.642 227.337 132.837 226.728 132.903C226.118 132.969 225.501 132.906 224.918 132.719C224.336 132.531 223.801 132.223 223.351 131.815C222.902 131.407 222.548 130.909 222.313 130.356C214.06 111.043 205.384 97.6094 196.589 97.0268C173.279 95.4688 154.491 162.187 148.991 183.932C148.844 184.515 148.57 185.06 148.188 185.528C147.805 185.998 147.323 186.381 146.775 186.651C146.227 186.921 145.626 187.072 145.012 187.094C144.399 187.116 143.788 187.009 143.221 186.778C123.406 178.825 107.545 175.316 100.914 180.98C83.305 195.978 118.315 256.126 130.175 275.304C130.492 275.816 130.692 276.391 130.76 276.987C130.829 277.582 130.765 278.186 130.573 278.755C130.381 279.325 130.065 279.847 129.647 280.286C129.228 280.725 128.718 281.07 128.15 281.298C108.384 289.359 94.6306 297.834 94.0272 306.424C92.439 329.192 160.74 347.544 183.01 352.916C183.605 353.061 184.16 353.33 184.64 353.704C185.118 354.077 185.509 354.548 185.785 355.083C186.061 355.618 186.215 356.205 186.237 356.803C186.26 357.402 186.151 357.998 185.916 358.551C177.773 377.905 174.181 393.398 179.979 399.874C195.334 417.074 256.921 382.877 276.556 371.293C277.081 370.984 277.67 370.789 278.28 370.722C278.889 370.655 279.507 370.717 280.09 370.905C280.673 371.093 281.207 371.402 281.657 371.81C282.106 372.219 282.46 372.717 282.694 373.271C290.947 392.578 299.616 406.012 308.417 406.601C331.728 408.153 350.516 341.44 356.009 319.688C356.157 319.106 356.432 318.562 356.816 318.094C357.2 317.625 357.682 317.243 358.231 316.974C358.779 316.705 359.381 316.554 359.995 316.533C360.608 316.511 361.219 316.619 361.786 316.85C381.601 324.803 397.455 328.304 404.093 322.648C421.702 307.65 386.684 247.495 374.825 228.317C374.51 227.804 374.312 227.229 374.245 226.634C374.177 226.039 374.242 225.436 374.434 224.868C374.626 224.299 374.941 223.777 375.358 223.338C375.775 222.899 376.284 222.552 376.85 222.323C396.623 214.261 410.376 205.786 410.973 197.196C412.568 174.428 344.26 156.078 321.997 150.712ZM295.254 128.885C299.734 136.73 276.646 189 259.474 225.561C259.186 226.172 258.715 226.682 258.121 227.024C257.528 227.365 256.842 227.521 256.155 227.47C255.468 227.419 254.814 227.164 254.28 226.739C253.746 226.314 253.358 225.739 253.169 225.093C246.234 201.322 238.306 173.392 229.824 149.683C229.491 148.752 229.508 147.736 229.871 146.817C230.235 145.897 230.921 145.133 231.808 144.662C252.989 133.363 289.234 118.358 295.254 128.885ZM193.746 135.355C202.589 137.807 224.103 190.714 238.424 228.426C238.664 229.056 238.699 229.742 238.527 230.393C238.354 231.044 237.983 231.627 237.461 232.065C236.939 232.503 236.292 232.775 235.608 232.844C234.923 232.913 234.234 232.775 233.632 232.45C211.501 220.453 185.694 206.159 162.529 195.253C161.622 194.823 160.901 194.093 160.493 193.192C160.085 192.292 160.018 191.279 160.303 190.335C167.12 167.736 181.865 132.069 193.746 135.355ZM126.652 210.04C134.676 205.664 188.197 228.216 225.621 244.989C226.248 245.269 226.771 245.73 227.12 246.31C227.47 246.889 227.629 247.56 227.577 248.23C227.524 248.901 227.264 249.54 226.828 250.062C226.393 250.582 225.805 250.962 225.143 251.147C200.813 257.921 172.211 265.664 147.937 273.949C146.985 274.272 145.946 274.255 145.007 273.9C144.067 273.545 143.286 272.876 142.805 272.011C131.257 251.322 115.867 215.92 126.652 210.04ZM133.275 309.188C135.779 300.551 189.952 279.537 228.562 265.548C229.207 265.315 229.91 265.28 230.576 265.448C231.243 265.617 231.84 265.98 232.288 266.49C232.736 266.999 233.015 267.631 233.085 268.299C233.155 268.968 233.015 269.641 232.682 270.23C220.392 291.846 205.758 317.053 194.592 339.672C194.156 340.561 193.409 341.269 192.486 341.668C191.563 342.068 190.525 342.134 189.557 341.853C166.42 335.235 129.905 320.792 133.275 309.188ZM209.739 374.722C205.252 366.884 228.347 314.608 245.519 278.054C245.806 277.442 246.279 276.931 246.872 276.59C247.465 276.249 248.151 276.093 248.838 276.144C249.525 276.194 250.179 276.45 250.713 276.875C251.247 277.3 251.634 277.874 251.824 278.521C258.759 302.285 266.686 330.222 275.169 353.932C275.499 354.862 275.481 355.877 275.117 356.795C274.752 357.713 274.064 358.475 273.178 358.945C252.004 370.223 215.752 385.256 209.76 374.722H209.739ZM311.247 368.252C302.397 365.807 280.883 312.894 266.562 275.182C266.322 274.55 266.285 273.862 266.458 273.21C266.63 272.559 267.003 271.974 267.526 271.536C268.049 271.097 268.697 270.826 269.382 270.758C270.068 270.69 270.759 270.83 271.361 271.157C293.485 283.154 319.299 297.455 342.457 308.362C343.366 308.789 344.089 309.519 344.497 310.42C344.905 311.321 344.971 312.335 344.683 313.28C337.872 335.912 323.128 371.544 311.247 368.252ZM378.341 293.566C370.31 297.949 316.795 275.391 279.365 258.618C278.738 258.338 278.215 257.877 277.866 257.297C277.516 256.718 277.357 256.047 277.409 255.377C277.461 254.706 277.722 254.067 278.158 253.546C278.593 253.025 279.181 252.646 279.843 252.461C304.18 245.687 332.775 237.943 357.049 229.658C358.003 229.335 359.043 229.353 359.984 229.709C360.925 230.065 361.706 230.737 362.188 231.603C373.729 252.285 389.119 287.693 378.341 293.566ZM371.718 194.419C369.207 203.063 315.041 224.077 276.431 238.066C275.784 238.3 275.08 238.335 274.413 238.167C273.746 237.999 273.148 237.635 272.698 237.124C272.249 236.613 271.972 235.98 271.903 235.31C271.833 234.641 271.975 233.966 272.311 233.377C284.594 211.768 299.228 186.554 310.394 163.935C310.833 163.048 311.58 162.343 312.502 161.945C313.425 161.546 314.462 161.481 315.429 161.76C338.566 168.413 375.081 182.815 371.718 194.419Z" />
    </svg>
  )
}

/**
 * 一个 Provider 的离线身份标记。
 *
 * `providerId` 是**可选**的，因为「这个 Session 归哪个 Provider」本身就可能不存在或查不到：终端
 * Session 没有 Provider（`WorkspaceBoard` 的 `session.providerId` 就是 optional），而按 id 去 store
 * 反查也会在 Session 已退场、store 未装载时落空。缺失时走 `Bot` 兜底，这与未知的自定义 provider
 * 是同一条路——都不冒充某个内置 Agent。
 *
 * 这个签名是可选而不是必填，为的是**不让每个调用方各造一个绕法**：必填时调用方要么在外面写
 * `providerId ? <Icon/> : null`（于是缺失时整枚标记消失，留一个无法解释的空位），要么传 `''`
 * 之类的假值把「不存在」编码成一个合法值。两种都是把同一个判断复制到调用处。
 */
export function AgentProviderArtwork({ providerId, size = 14, renderRaster, renderSemantic }: {
  providerId?: AgentProviderId; size?: number
  /** Static SVG projections inline the same bundled raster; callers cannot supply a source URL. */
  renderRaster?: (source: string, size: number, resource: string) => ReactNode
  renderSemantic?: (name: SemanticIconId, size: number) => ReactNode
}) {
  const raster = ({ source, resource }: ReturnType<typeof agentIcon>) => renderRaster ? renderRaster(source, size, resource)
    : <img src={source} width={size} height={size} alt="" draggable={false} />
  const image = providerId && Object.hasOwn(artwork, providerId) ? artwork[providerId as BuiltInAgentProviderId] : undefined
  if (image) return raster(image)
  let icon: ReactNode
  switch (providerId) {
    case 'codex': icon = <CodexIcon size={size} />; break
    case 'claude': icon = <ClaudeIcon size={size} />; break
    case 'pi': icon = <PiIcon size={size} />; break
    case 'kimi': icon = <KimiIcon size={size} />; break
    case 'droid': icon = <DroidIcon size={size} />; break
    case 'copilot': icon = <CopilotIcon size={size} />; break
    case 'autohand': icon = <AutohandIcon size={size} />; break
    case 'kilo': icon = <KiloIcon size={size} />; break
    case 'fx': icon = <FxIcon size={size} />; break
    case 'opencode2':
    case 'opencode': icon = <OpenCodeIcon size={size} />; break
    default: icon = renderSemantic ? renderSemantic('object.agent', size) : <SemanticIcon name="object.agent" size={size} strokeWidth={1.8} />
  }
  return icon
}

/** The ordinary UI and bounded static projections share one Provider artwork selection. */
export function AgentProviderIcon({ providerId, size = 14 }: { providerId?: AgentProviderId; size?: number }) {
  return (
    <span
      className="agent-provider-icon"
      data-agent-provider={providerId}
      data-agent-provider-known={
        // 判的是「这个 id 是不是一等内置 Provider」，所以取 id 全集而不是标签表——用标签表只是
        // 恰好等价（那两张表由 core 的 conformance 守卫钉成同一批 key），而语义上问的是身份。
        providerId !== undefined && (BUILT_IN_AGENT_PROVIDER_IDS as readonly string[]).includes(providerId)
      }
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <AgentProviderArtwork {...(providerId === undefined ? {} : { providerId })} size={size} />
    </span>
  )
}
