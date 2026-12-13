/**
 * Local MiniLM embeddings via `@huggingface/transformers`.
 *
 * Model: by default `Xenova/all-MiniLM-L6-v2` — 384-dim, ~23 MB on first run.
 * `device` and `dtype` come from config (default `cpu` + `q8`, int8 for CPU
 * friendliness). The model loads lazily on the first call and is shared
 * across all embedders in the process.
 *
 * Output: `pipeline("feature-extraction")` already supports mean-pooling and
 * L2-normalize via `{ pooling: "mean", normalize: true }`. We intentionally
 * don't normalize again on top of that.
 */

import type {
  EmbedRole,
  EmbeddingProvider,
  EmbeddingProviderName,
  ProviderCallCtx,
} from "../types.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Extractor = (text: string, options?: Record<string, unknown>) => Promise<any>;

let extractorPromise: Promise<Extractor> | null = null;
/** `model|device|dtype` of the shared extractor. */
let currentModel: string | null = null;

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}

/**
 * Stop awaiting native Transformers work when the caller's request expires.
 *
 * The pipeline API does not accept an AbortSignal, so the underlying model
 * load/inference may still finish in the background. Keeping that work alive
 * is intentional: a timed-out first request can still warm the shared model
 * cache for the next request. Attaching both promise handlers also prevents a
 * late native failure from becoming an unhandled rejection.
 */
function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortReason(signal));

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

async function ensureExtractor(
  model: string,
  device: string,
  dtype: string,
  log: ProviderCallCtx["log"],
): Promise<Extractor> {
  const key = `${model}|${device}|${dtype}`;
  if (extractorPromise && currentModel === key) return extractorPromise;
  if (extractorPromise && currentModel && currentModel !== key) {
    log.warn("model.swap", { from: currentModel, to: key });
    extractorPromise = null;
  }
  log.info("loading", { model, device, dtype });
  const t0 = Date.now();
  extractorPromise = (async () => {
    // Dynamic import keeps the heavy dep out of the hot path for tests that
    // don't need it.
    const { cpus } = await import("node:os");
    const intraOpNumThreads = Math.min(4, Math.max(1, Math.floor(cpus().length / 2)));
    const mod = await import("@huggingface/transformers");
    const pipeline = (mod as unknown as { pipeline: PipelineFn }).pipeline;
    const ext = (await pipeline("feature-extraction", model, {
      dtype,
      device,
      session_options: { intraOpNumThreads, interOpNumThreads: 1 },
    })) as unknown as Extractor;
    log.info("ready", { model, device, dtype, durationMs: Date.now() - t0 });
    return ext;
  })().catch((err) => {
    extractorPromise = null;
    log.error("load_failed", {
      model,
      err: { name: (err as Error).name, message: (err as Error).message },
    });
    throw err;
  });
  currentModel = key;
  return extractorPromise;
}

/**
 * Reference type for the dynamic `pipeline` import. We can't import the
 * real type at compile time without a static `import type`, which would pull
 * the library into test builds. This shape matches what we actually use.
 */
type PipelineFn = (
  task: string,
  model: string,
  options?: Record<string, unknown>,
) => Promise<unknown>;

export class LocalEmbeddingProvider implements EmbeddingProvider {
  readonly name: EmbeddingProviderName = "local";

  async embed(texts: string[], _role: EmbedRole, ctx: ProviderCallCtx): Promise<number[][]> {
    const { config, log } = ctx;
    // Avoid starting a costly lazy model load for an already-expired request.
    if (ctx.signal?.aborted) throw abortReason(ctx.signal);
    const ext = await awaitWithAbort(
      ensureExtractor(config.model, config.device ?? "cpu", config.dtype ?? "q8", log),
      ctx.signal,
    );
    const out: number[][] = [];
    const batchSize = 16;
    for (let i = 0; i < texts.length; i += batchSize) {
      if (ctx.signal?.aborted) throw abortReason(ctx.signal);
      const batch = texts.slice(i, i + batchSize);
      const input = batch.length === 1 ? batch[0]! : batch;
      const result = await awaitWithAbort(
        ext(input as unknown as string, { pooling: "mean", normalize: true }),
        ctx.signal,
      );
      const tensor = result as { data?: Float32Array; dims?: number[] };
      const arr = tensor.data;
      if (!arr) {
        throw new Error("[embedding.local] extractor returned no .data");
      }
      if (batch.length === 1) {
        out.push(Array.from(arr));
      } else {
        const dims = tensor.dims && tensor.dims.length >= 2
          ? tensor.dims[tensor.dims.length - 1]!
          : Math.floor(arr.length / batch.length);
        for (let row = 0; row < batch.length; row += 1) {
          const offset = row * dims;
          out.push(Array.from(arr.subarray(offset, offset + dims)));
        }
      }
    }
    return out;
  }

  async close(): Promise<void> {
    // The transformers pipeline doesn't expose a .close(); GC handles it.
    extractorPromise = null;
    currentModel = null;
  }
}

// Test hook — tests can reset the cached extractor without touching internals.
export function __resetLocalExtractorForTests(): void {
  extractorPromise = null;
  currentModel = null;
}
