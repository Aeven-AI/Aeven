/**
 * Browser speaker diarization, Host half: states the diarizer's settings in the served page. The
 * browser half (`./client`) runs the Host diarizer's pyannote and WeSpeaker pipeline in a Web
 * Worker the web build ships, so a Host without the native diarizer, such as the hosted app, still
 * labels the speakers of a meeting recording. The models download into the browser's cache when
 * the Recorder opens.
 * @module @aeven/speaker-diarization-web
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
// Empty type import carries the `webserver/index-inject` event merge.
import type {} from '@aeven/host-webserver'
import { SETTINGS_GLOBAL } from './page.ts'
import type { BrowserDiarizationSettings } from './types.ts'

export type * from './types.ts'

/** Stable Cordis plugin name. */
export const name = 'speaker-diarization-web'

/** Plugin config: the settings stated in the page. */
export type Config = BrowserDiarizationSettings

export const Config: z<Partial<Config>, Config> = z.object({
  clusteringThreshold: z.number().min(0).max(2).default(0.3),
  minDurationOn: z.number().min(0).default(0.3),
  minDurationOff: z.number().min(0).default(0.5),
  minEmbeddingSeconds: z.number().min(0.1).default(0.6),
  segmentationBatch: z.natural().min(1).default(32),
  progressIntervalMs: z.natural().default(250),
})

/**
 * State the diarizer's settings in every served page.
 * @param ctx - Host plugin context.
 * @param config - validated {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  const value: BrowserDiarizationSettings = { ...config }
  ctx.on('webserver/index-inject', (table) => {
    table.push({ kind: 'global', name: SETTINGS_GLOBAL, value })
  })
}
