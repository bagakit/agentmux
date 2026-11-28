import { vi } from 'vitest'

// Resolve the Host's public SDK to the real Core used by this source fixture.
// Typed creation errors must have one owner. Separate CLI processes keep their own entry.
vi.mock('@agentmux/core', () => import('../../src/index.js'))

export const { createTakeoverOwnerFixture } = await import('./takeover-owner.js')
