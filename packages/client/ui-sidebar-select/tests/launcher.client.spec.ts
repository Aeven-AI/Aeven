/** Launcher precedence: a composed pane outranks a launcher for its kind unless the launcher claims `overPane`. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { SidebarContentRegistry } from '../src/client/registry.ts'

const Pane = () => null

it('lets a composed pane answer its kind before a plain launcher', () => {
  const registry = new SidebarContentRegistry(new Context())
  registry.registerLauncher('meeting', vi.fn())
  registry.register('meeting', Pane)
  expect(registry.launcher('meeting')).toBeUndefined()
})

it('runs an overPane launcher even where a pane is composed', () => {
  const registry = new SidebarContentRegistry(new Context())
  const launch = vi.fn()
  registry.register('meeting', Pane)
  registry.registerLauncher('meeting', launch, { overPane: true })
  registry.launcher('meeting')?.('session')
  expect(launch).toHaveBeenCalledWith('session')
})

it('returns the kind to its pane once the overPane launcher is disposed', () => {
  const registry = new SidebarContentRegistry(new Context())
  registry.register('meeting', Pane)
  const dispose = registry.registerLauncher('meeting', vi.fn(), { overPane: true })
  dispose()
  expect(registry.launcher('meeting')).toBeUndefined()
  expect(registry.available().has('meeting')).toBe(true)
})
