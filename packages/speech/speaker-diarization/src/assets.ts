/**
 * The diarization models, pinned by immutable address, size, and SHA-256. The Host diarizer
 * downloads them into its data directory; the browser diarizer (`@aeven/speaker-diarization-web`)
 * downloads the same files into the browser's cache. Both hosts answer cross-origin requests.
 */

/** One pinned model file. */
export interface DiarizationModel {
  /** File name in the Host's data directory. */
  readonly name: string
  /** Address of the file at a fixed revision. */
  readonly url: string
  /** Exact size in bytes. */
  readonly bytes: number
  /** Lowercase hex SHA-256. */
  readonly sha256: string
}

/** pyannote segmentation 3.0 as sherpa-onnx exports it. */
export const SEGMENTATION_MODEL: DiarizationModel = {
  name: 'pyannote-segmentation-3.0.onnx',
  url: 'https://huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0/resolve/9403a6902bb58e3d5ae8c7e77c3422de279db2e0/model.onnx',
  bytes: 5_992_913,
  sha256: '220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079',
}

/**
 * WeSpeaker ResNet34 (VoxCeleb, large-margin fine-tuned) as sherpa-onnx exports it. Pinned to a
 * repository revision: the sherpa-onnx GitHub release asset of the same name was replaced on
 * 2026-12-07 by a file that adds a `feature_normalize_type` metadata entry, which changes the
 * embeddings sherpa-onnx computes.
 */
export const EMBEDDING_MODEL: DiarizationModel = {
  name: 'wespeaker-en-voxceleb-resnet34-lm.onnx',
  url: 'https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/a8055d6daef723a6a4ecf4de233708575bf4994f/wespeaker_en_voxceleb_resnet34_LM.onnx',
  bytes: 26_530_550,
  sha256: 'e9848563da86f263117134dfd7ad63c92355b37de492b55e325400c9d9c39012',
}
