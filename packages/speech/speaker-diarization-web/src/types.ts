/** JSON-safe settings, assets, and worker messages of the browser speaker diarizer. */
import type { DiarizationState, SpeakerSegment } from '@aeven/speaker-diarization/types'

export type { DiarizationState, SpeakerSegment } from '@aeven/speaker-diarization/types'

/** Diarization settings the Host states in the served page; see the plugin `Config`. */
export interface BrowserDiarizationSettings {
  /** Cosine distance below which two voices inside one recording join one speaker. */
  readonly clusteringThreshold: number
  /** Shortest voiced stretch kept, in seconds. */
  readonly minDurationOn: number
  /** Shortest pause that separates two stretches of one speaker, in seconds. */
  readonly minDurationOff: number
  /** Shortest stretch given an embedding, in seconds; shorter ones join a neighbour. */
  readonly minEmbeddingSeconds: number
  /** Most segmentation windows run on the GPU at once. */
  readonly segmentationBatch: number
  /** Minimum interval between download progress states. */
  readonly progressIntervalMs: number
}

/** A pinned download the worker verifies by size and, for third-party files, SHA-256. */
export interface DiarizationAsset {
  /** Address of the file. */
  readonly url: string
  /** Exact size in bytes. */
  readonly bytes: number
  /** Lowercase hex SHA-256; absent for files the web build serves under a content-hashed name. */
  readonly sha256?: string
}

/** Messages the page sends the diarization worker. */
export type WorkerRequest =
  /** Configure the worker; sent once, first. The worker then reports its state. */
  | { readonly type: 'start'; readonly settings: BrowserDiarizationSettings }
  /** Download whatever is missing and load the models. */
  | { readonly type: 'prepare' }
  /** Split one recording (16 kHz mono samples in [-1, 1]) by voice. */
  | { readonly type: 'diarize'; readonly id: number; readonly samples: Float32Array }
  /** Stop a request; it answers `failed`. */
  | { readonly type: 'cancel'; readonly id: number }

/** Messages the diarization worker sends the page. */
export type WorkerEvent =
  /** The worker's complete state. */
  | { readonly type: 'state'; readonly state: DiarizationState }
  /** A request's stretches. */
  | { readonly type: 'segments'; readonly id: number; readonly segments: SpeakerSegment[] }
  /** A request failed or was cancelled. */
  | { readonly type: 'failed'; readonly id: number; readonly message: string }
