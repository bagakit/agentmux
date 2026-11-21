import { useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { RovingToolbar, RovingToolbarItem } from '@agentmux/client-ui/components/RovingToolbar'
import '@agentmux/client-ui/styles/buttons.css'

export default function Actions() {
  const [pinned, setPinned] = useState(false)
  const [saving, setSaving] = useState(false)
  return <fieldset>
    <legend>Review actions</legend>
    <RovingToolbar aria-label="Pin controls" className="example-action-group">
      <RovingToolbarItem asChild active={pinned}>
        <Button aria-pressed={pinned} onClick={() => setPinned(value => !value)}>Pin review</Button>
      </RovingToolbarItem>
      <RovingToolbarItem asChild focusable={pinned}>
        <IconButton aria-label="Remove pin" disabled={!pinned} onClick={() => setPinned(false)}>×</IconButton>
      </RovingToolbarItem>
    </RovingToolbar>
    <div className="example-action-group">
      <Button variant="primary" aria-busy={saving} onClick={() => setSaving(true)}>Save review</Button>
      <Button disabled={!saving} onClick={() => setSaving(false)}>Cancel</Button>
    </div>
  </fieldset>
}
