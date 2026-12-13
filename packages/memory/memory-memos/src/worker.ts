/** Runs the deployment's fixed embedding model outside the Host event loop. */
import { parentPort } from 'node:worker_threads'
import { LocalEmbeddingProvider } from '@deepseek-ai/memos-local-plugin/core/embedding/providers/local.js'
import type { ProviderLogger } from '@deepseek-ai/memos-local-plugin/core/embedding/types.js'

const port = parentPort
if (port === null) throw new Error('Embedding worker requires a parent port')
const provider = new LocalEmbeddingProvider()
const log: ProviderLogger = { trace() {}, debug() {}, info() {}, warn() {}, error() {} }

const MAX_CACHE_ENTRIES = 256
const cache = new Map<string, number[]>()

function cacheKey(model: string, device: string, dtype: string, role: string, text: string): string {
  return `${model}\0${device}\0${dtype}\0${role}\0${text}`
}

function getCached(key: string): number[] | undefined {
  const hit = cache.get(key)
  if (hit === undefined) return undefined
  // Refresh LRU recency.
  cache.delete(key)
  cache.set(key, hit)
  return hit
}

function setCached(key: string, vector: number[]): void {
  cache.delete(key)
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, vector)
}

port.on('message', (message: unknown) => {
  if (typeof message !== 'object' || message === null) throw new Error('Invalid embedding request')
  const value = message as Record<string, unknown>
  const { id, texts, role, model, device, dtype } = value
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1
    || !Array.isArray(texts) || !texts.every((text: unknown) => typeof text === 'string')
    || (role !== 'query' && role !== 'document') || typeof model !== 'string'
    || typeof device !== 'string' || typeof dtype !== 'string') throw new Error('Invalid embedding request')

  const result = Array.from<number[] | undefined>({ length: texts.length })
  const missingTexts: string[] = []
  const missingIndices: number[] = []
  const missingKeys: string[] = []
  const pendingInBatch = new Map<string, number[]>()

  for (let i = 0; i < texts.length; i += 1) {
    const text = texts[i] as string
    const key = cacheKey(model, device, dtype, role, text)
    const hit = getCached(key)
    if (hit !== undefined) {
      result[i] = hit
      continue
    }
    const existing = pendingInBatch.get(key)
    if (existing !== undefined) {
      existing.push(i)
      continue
    }
    pendingInBatch.set(key, [i])
    missingTexts.push(text)
    missingIndices.push(i)
    missingKeys.push(key)
  }

  if (missingTexts.length === 0) {
    port.postMessage({ id, vectors: result })
    return
  }

  void provider.embed(missingTexts, role, {
    config: { provider: 'local', model, device, dtype, dimensions: 0, openRouter: false, cache: { enabled: false, maxItems: 0 } },
    log,
  }).then(
    (vectors) => {
      if (vectors.length !== missingTexts.length) {
        port.postMessage({ id, error: `Embedding provider returned ${String(vectors.length)} vectors for ${String(missingTexts.length)} inputs` })
        return
      }
      for (let m = 0; m < missingTexts.length; m += 1) {
        const key = missingKeys[m] as string
        const vector = vectors[m] as number[]
        setCached(key, vector)
        for (const index of pendingInBatch.get(key) ?? [missingIndices[m] as number]) {
          result[index] = vector
        }
      }
      port.postMessage({ id, vectors: result })
    },
    (error: unknown) => { port.postMessage({ id, error: error instanceof Error ? error.message : String(error) }) },
  )
})
