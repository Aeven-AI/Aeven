/** Host half: the diarizer's settings stated in every served page, and gone once the plugin unloads. */
import { Context } from '@deepseek-ai/cordis'
import type { IndexInjection } from '@aeven/host-webserver'
import { expect, it } from 'vitest'
import * as plugin from '../src/index.ts'
import { SETTINGS_GLOBAL } from '../src/page.ts'

it('states the validated settings in the page, with defaults for what the deployment omits', async () => {
  const ctx = new Context()
  const fiber = ctx.plugin(plugin, { segmentationBatch: 8 })
  await fiber.await()
  const rows: IndexInjection[] = []
  ctx.emit('webserver/index-inject', rows)
  expect(rows).toEqual([{
    kind: 'global',
    name: SETTINGS_GLOBAL,
    value: {
      clusteringThreshold: 0.3, minDurationOn: 0.3, minDurationOff: 0.5, minEmbeddingSeconds: 0.6,
      segmentationBatch: 8, progressIntervalMs: 250,
    },
  }])
  await fiber.dispose()
  const afterDispose: IndexInjection[] = []
  ctx.emit('webserver/index-inject', afterDispose)
  expect(afterDispose).toEqual([])
})

it('refuses a segmentation batch below one at load', async () => {
  const ctx = new Context()
  const fiber = ctx.plugin(plugin, { segmentationBatch: 0 })
  await expect(fiber.await()).rejects.toThrow()
})
