import { AgentComposer } from './AgentComposer.js'
import { useComposerSurface } from './ComposerBinding.js'

export { ComposerHost, ComposerSource, useComposerConnection, type ComposerConnection, type SubmitFrozenComposerInput } from './ComposerBinding.js'

/** Its AgentComposer and editor have one stable position throughout every body/source transition. */
export function ComposerSurface({ className }: { className?: string }) {
  const surface = useComposerSurface()
  return <div className={className} hidden={!surface.active} inert={!surface.active}>
    <AgentComposer key={surface.ownerKey} {...surface.props} active={surface.active} />
  </div>
}
