import { useState, type ComponentProps } from 'react'
import { WorkbenchTabContextMenu } from '../../src/renderer/src/components/WorkbenchTabContextMenu'

export function TestWorkbenchTabMenu(props: Omit<ComponentProps<typeof WorkbenchTabContextMenu>, 'open' | 'onOpenChange'>) {
  const [open, setOpen] = useState(false)
  return <WorkbenchTabContextMenu {...props} open={open} onOpenChange={setOpen} />
}
