import { Component, createContext, type ComponentPropsWithoutRef, type ContextType, type ReactNode } from 'react'
import { captureDepartingWorkbenchSlot } from '../lib/workbench-reading-placement'

type SlotProps = Omit<ComponentPropsWithoutRef<'div'>, 'id'> & {
  id?: string | undefined
  generation?: string | number | undefined
  unavailable?: ReactNode
}

const SlotScope = createContext<((node: HTMLDivElement) => () => void) | null>(null)

/** Owns the DOM slots in a layout branch that React is about to replace. */
export class WorkbenchSlotScope extends Component<{ generation: string | number; children: ReactNode }> {
  static contextType = SlotScope
  declare context: ContextType<typeof SlotScope>
  private slots = new Set<HTMLDivElement>()

  private register = (node: HTMLDivElement) => {
    this.slots.add(node)
    const release = this.context?.(node)
    return () => { this.slots.delete(node); release?.() }
  }

  getSnapshotBeforeUpdate(previous: Readonly<typeof this.props>): null {
    if (previous.generation !== this.props.generation) {
      for (const slot of this.slots) captureDepartingWorkbenchSlot(slot)
    }
    return null
  }

  componentDidUpdate(): void {}

  render(): ReactNode { return <SlotScope.Provider value={this.register}>{this.props.children}</SlotScope.Provider> }
}

/** The generation governs replacement. Address changes can rename the same live slot. */
export class WorkbenchSlot extends Component<SlotProps> {
  static contextType = SlotScope
  declare context: ContextType<typeof SlotScope>
  private slot: HTMLDivElement | null = null

  private bindSlot = (node: HTMLDivElement | null) => {
    this.slot = node
    if (!node) return
    const release = this.context?.(node)
    return () => {
      captureDepartingWorkbenchSlot(node)
      release?.()
      this.slot = null
    }
  }

  getSnapshotBeforeUpdate(previous: Readonly<SlotProps>): null {
    if (this.slot && (!this.props.id || previous.generation !== this.props.generation)) {
      captureDepartingWorkbenchSlot(this.slot)
    }
    return null
  }

  componentDidUpdate(): void {}

  render(): ReactNode {
    const { id, generation, unavailable, ...props } = this.props
    return id ? <div key={generation} ref={this.bindSlot} id={id} {...props} /> : unavailable
  }
}
