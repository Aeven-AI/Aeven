import { describe, expect, it } from 'vitest'
import { isDesktopHostCommand } from '../src/host-commands.ts'

describe('Desktop Host commands', () => {
  it('accepts the sleep and wake commands beside the other named ones', () => {
    for (const type of ['shutdown', 'activity', 'suspend', 'resume']) expect(isDesktopHostCommand({ type })).toBe(true)
    for (const message of [{ type: 'hibernate' }, 'suspend', null, {}]) expect(isDesktopHostCommand(message)).toBe(false)
  })
})
