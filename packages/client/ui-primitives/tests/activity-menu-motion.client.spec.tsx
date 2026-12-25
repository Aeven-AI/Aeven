// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ActivityMenu } from '../src/ActivityMenu.tsx'
import motion from '../src/PopupMotion.module.css'

afterEach(cleanup)

const menu = (open: boolean) => (
  <ActivityMenu open={open} onOpenChange={() => undefined} label="1 job active" busy={false} menuLabel="Background jobs">
    <li>job</li>
  </ActivityMenu>
)

describe('ActivityMenu', () => {
  it('opens its list with the shared popup motion and keeps it while it leaves', () => {
    const view = render(menu(true))
    const list = screen.getByRole('list', { name: 'Background jobs' })
    expect(list.classList.contains(motion.motion as string)).toBe(true)

    // A list that is animating stays, marked as leaving, until that animation ends.
    list.getAnimations = () => [{}] as Animation[]
    view.rerender(menu(false))
    expect(screen.getByRole('list', { name: 'Background jobs' }).hasAttribute('data-leaving')).toBe(true)
  })
})
