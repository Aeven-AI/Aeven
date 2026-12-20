import { defineConfig } from 'vitest/config'
import { standardDecoratorPlugin, vitestExecArgv, workspaceAliases } from './vitest.shared.ts'

/**
 * Several real Hosts of one account against stand-in servers (`apps/cli/tests/devices/`). Each file owns a group of
 * devices; `AVN_DEVICES_WORKERS` sets how many groups run at once.
 */
export default defineConfig({
  resolve: { alias: workspaceAliases() },
  plugins: [standardDecoratorPlugin()],
  test: {
    execArgv: vitestExecArgv,
    include: ['apps/cli/tests/devices/**/*.devices.ts'],
    maxWorkers: Number(process.env.AVN_DEVICES_WORKERS ?? 4),
    maxConcurrency: 12,
    reporters: ['verbose'],
  },
})
