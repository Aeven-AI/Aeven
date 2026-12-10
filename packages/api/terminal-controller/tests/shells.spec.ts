import { describe, expect, it } from 'vitest'
import type { SubprocessRuntime } from '@aeven/subprocess'
import { discoverShells } from '../src/shells.ts'

/** A provider whose PATH lookup answers `/usr/bin` while the default shell is named under `/bin`, as on a merged-/usr Linux. */
function mergedUsr(installed: Record<string, string>): SubprocessRuntime {
  return {
    resolveExecutable: (command: string) => {
      const path = installed[command]
      return path === undefined ? Promise.reject(new Error(`${command} was not found`)) : Promise.resolve(path)
    },
  } as unknown as SubprocessRuntime
}

describe('the new-terminal shell list', () => {
  it('names each shell once when the default and a candidate reach it by different paths', async () => {
    const previous = process.env.SHELL
    process.env.SHELL = '/bin/bash'
    try {
      const shells = await discoverShells(
        mergedUsr({ '/bin/bash': '/bin/bash', bash: '/usr/bin/bash', zsh: '/usr/bin/zsh' }),
        undefined, ['zsh', 'bash'], new AbortController().signal,
      )
      expect(shells.map(shell => [shell.name, shell.path])).toEqual([['bash', '/bin/bash'], ['zsh', '/usr/bin/zsh']])
    } finally {
      if (previous === undefined) delete process.env.SHELL
      else process.env.SHELL = previous
    }
  })
})
